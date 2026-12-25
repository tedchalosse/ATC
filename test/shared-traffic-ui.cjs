'use strict';
const {app,BrowserWindow,session}=require('electron'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{preload:path.join(__dirname,'nd-ui-preload.cjs'),contextIsolation:true,backgroundThrottling:false}});
 // UI fixture only. No ADS-B, provider key, simulator or production network.
 win.webContents.session.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},(_,cb)=>cb({cancel:true}));
 await win.loadFile(path.join(__dirname,'../renderer/index.html'));
 win.showInactive();
 const text=await win.webContents.executeJavaScript(`(() => {
  window.api.testConnection(true);
  S.traffic.diagnostics={enabled:true,connected:true,models:true,totals:{confirmed:2,pending:1,problem:0},rows:[]};
  S.traffic.ground={enabled:true,status:'ok',icao:'LFPG',confirmed:1,sample:{airport:'LFPG',provider:'adsb.lol',received:4,usable:3,eligible:1,capacity:4,parked:1,rejected:{scene:2}}};
  S.traffic.terminal={enabled:true,status:'ok',observed:2,confirmed:1};
  S.traffic.sourceSnapshot={sharedAirport:'LFPG',sharedRequests:3,sharedReuses:2,used:3,limit:400,limited:false,sharedPaused:false,lastSharedAt:Date.UTC(2026,11,25,14,30,0),departures:{airport:'LFPG',frameAt:Date.UTC(2026,11,25,14,30,0),transitions:1,active:1,coverageFresh:true,ground:4,lowAir:2,rows:[{callsign:'LAT3146',type:'B38M',runway:'09L',alt:1292,points:2,status:'observed',lastAt:Date.UTC(2026,11,25,14,29,59),msfsConfirmed:false}]}};
  document.querySelector('[data-tab="trafic"]').click();
  document.getElementById('openTrafficDiag').click();
  renderTrafficDiagnostic();
  return {open:document.getElementById('trafficDiag').open,detail:document.getElementById('trafficDiagMode').textContent};
 })()`);
 assert.equal(text.open,true);assert.match(text.detail,/Source publique ADS-B : 3\/400 requêtes \(budget local, session du jour UTC\)/);assert.match(text.detail,/lecture commune LFPG : 3 requêtes, 2 lectures réutilisées \(même horodatage\)/);assert.match(text.detail,/dernier relevé 14:30:00Z/);assert.match(text.detail,/hors poste\/voie/);assert.match(text.detail,/observations seules, aucun avion créé par ce suivi/);assert.match(text.detail,/1 transition\(s\) réelle\(s\) sol → montée/);assert.match(text.detail,/LAT3146 B38M · axe piste compatible 09L/);assert.match(text.detail,/ADS-B seulement, aucune position MSFS recoupée/);
 const paused=await win.webContents.executeJavaScript(`(() => {
  S.traffic.sourceSnapshot.sharedPaused=true;renderTrafficDiagnostic();const pause=document.getElementById('trafficDiagMode').textContent;
  window.__testDepartures=S.traffic.sourceSnapshot.departures;S.traffic.sourceSnapshot.sharedAirport=null;S.traffic.sourceSnapshot.sharedPaused=false;S.traffic.sourceSnapshot.departures=null;renderTrafficDiagnostic();const disabled=document.getElementById('trafficDiagMode').textContent;
  return {pause,disabled};
 })()`);
 assert.match(paused.pause,/retour temporaire aux lectures séparées/);assert.doesNotMatch(paused.disabled,/lecture commune|Départs ADS-B/);
 await win.webContents.executeJavaScript(`(() => {S.traffic.sourceSnapshot.sharedAirport='LFPG';S.traffic.sourceSnapshot.departures=window.__testDepartures;renderTrafficDiagnostic();const title=document.getElementById('trafficDiagSummary');title.textContent='FIXTURE DE TEST · données simulées pour validation UI · '+title.textContent;})()`);
 fs.mkdirSync('dist/preview-traffic-shared',{recursive:true});const shot=await win.webContents.capturePage();assert.ok(!shot.isEmpty());fs.writeFileSync('dist/preview-traffic-shared/diagnostic-releves-partages.png',shot.toPNG());
 console.log('Electron : diagnostic réel de lecture commune et quota, retour aux lectures séparées, aucune requête réseau.');win.destroy();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
