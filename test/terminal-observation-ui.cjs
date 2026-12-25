'use strict';
const {app,BrowserWindow}=require('electron'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{preload:path.join(__dirname,'nd-ui-preload.cjs'),contextIsolation:true,backgroundThrottling:false}});
 win.webContents.session.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},(_,cb)=>cb({cancel:true}));
 await win.loadFile(path.join(__dirname,'../renderer/index.html'));
 win.showInactive();
 // Actual UI engine, synthetic demonstration observations. No production network, simulator or live provider.
 const state=await win.webContents.executeJavaScript(`(() => {
  window.api.testConnection(true);
  const at=Date.now()-4000;
  Object.assign(S.sim.user,{lat:60.411,lon:11.18949,alt:4544,ialt:4544,hdg:153,magHdg:153,gs:190,onGround:false});
  S.airports={arr:{icao:'ENGM',lat:60.1939,lon:11.1004,runways:[]}};
  S.atc.plan={callsign:'LAT3146',origin:{icao:'LFPG'},dest:{icao:'ENGM'},steps:[]};
  S.aircraft=[{lat:60.34,lon:11.20,alt:4000,hdg:160,seenAt:at,callsign:'SAS201',source:'adsb-terminal'}];
  const a={lat:60.31,lon:11.29,alt:5900,hdg:110,gs:220,at,source:'adsb-terminal-radar',radarOnly:true,onGround:false,callsign:'NOZ202'};
  const b={...a,lat:60.29,lon:11.31,callsign:'SAS203'};
  const stale={...a,callsign:'SAS204',at:at-30000};
  const duplicate={...a,callsign:'SAS201'};
  S.traffic.terminal={enabled:true,status:'ok',observed:1,confirmed:1,radarObservations:[a,b,stale,duplicate],sample:{received:3,eligible:1,observedAt:at,radarReceived:3,capacity:2,rejected:{termAxis:1,termVertical:1},admission:{created:1}}};
  document.querySelector('[data-tab="radar"]').click();
  document.getElementById('fullRadarMode').value='TRAFFIC';document.getElementById('ndRange').value='20';
  renderND();
  return {status:document.getElementById('ndFullStatus').textContent,local:S.aircraft.length};
 })()`);
 assert.equal(state.local,1);
 assert.match(state.status,/^1 appareil affiché/);
 assert.match(state.status,/2 radar ADS-B seul \(non injecté\)/);
 const radarShot=await win.webContents.capturePage();assert(!radarShot.isEmpty());
 fs.mkdirSync('dist/preview-terminal',{recursive:true});fs.writeFileSync('dist/preview-terminal/radar-obs.png',radarShot.toPNG());
 const mapState=await win.webContents.executeJavaScript(`(() => {
  document.querySelector('[data-tab="trafic"]').click();
  mapView.mode='follow';mapView.auto=false;mapView.zoom=10;
  drawGround();
  const actual=trafficHits.map(h=>h.key);
  const hit=trafficHits.find(h=>h.key==='NOZ202:adsb-terminal-radar');
  if(!hit)throw Error('fresh observation missing');
  selectedTraffic=hit.key;drawGround();
  return {actual,description:document.getElementById('gTrafficSelectionText').textContent};
 })()`);
 assert(mapState.actual.includes('NOZ202:adsb-terminal-radar'));
 assert(mapState.actual.includes('SAS203:adsb-terminal-radar'));
 assert(!mapState.actual.includes('SAS204:adsb-terminal-radar'));
 assert(!mapState.actual.includes('SAS201:adsb-terminal-radar'));
 assert.match(mapState.description,/Observé sur radar, non injecté/);
 const expired=await win.webContents.executeJavaScript(`(() => {
  S.traffic.terminal.radarObservations=S.traffic.terminal.radarObservations.map(a=>({...a,at:Date.now()-19000}));
  drawGround();const hidden=document.getElementById('gTrafficSelection').hidden;
  document.querySelector('[data-tab="radar"]').click();renderND();
  const status=document.getElementById('ndFullStatus').textContent;
  return {hidden,status};
 })()`);
 assert(expired.hidden);assert.doesNotMatch(expired.status,/radar ADS-B seul/);
 const diag=await win.webContents.executeJavaScript(`(() => {
  S.traffic.terminal.radarObservations=[];
  S.traffic.diagnostics={enabled:true,connected:true,models:true,totals:{confirmed:1,pending:0,problem:0},rows:[]};
  document.querySelector('[data-tab="trafic"]').click();
  document.getElementById('openTrafficDiag').click();renderTrafficDiagnostic();
  return {text:document.getElementById('trafficDiagMode').textContent,summary:document.getElementById('trafficDiagSummary').textContent};
 })()`);
 assert.match(diag.text,/0 observé\(s\) sur radar, non injecté\(s\)/);
 assert.match(diag.text,/retrait après 18 s/);assert.match(diag.text,/hors axe final/);assert.match(diag.text,/descente finale non établie/);
 assert.match(diag.summary,/1 position\(s\) confirmée/);
 const shot=await win.webContents.capturePage();assert(!shot.isEmpty());fs.writeFileSync('dist/preview-terminal/diagnostic-obs.png',shot.toPNG());
 for(const f of ['radar-obs.png','diagnostic-obs.png'])console.log(f,crypto.createHash('sha256').update(fs.readFileSync('dist/preview-terminal/'+f)).digest('hex'));
 console.log('Electron terminal: same radar/canvas/map and diagnostic, separate measured observations, expiry, no duplicate, no local traffic inflation.');
 win.destroy();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
