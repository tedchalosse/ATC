'use strict';
const {app,BrowserWindow}=require('electron'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{preload:path.join(__dirname,'nd-ui-preload.cjs'),contextIsolation:true,backgroundThrottling:false}});
 win.webContents.session.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},(_,cb)=>cb({cancel:true}));
 await win.loadFile(path.join(__dirname,'../renderer/index.html'));win.showInactive();
 const initial=await win.webContents.executeJavaScript(`(() => {
  window.api.testBurstSetup();
  document.querySelector('[data-tab="trafic"]').click();
  const b=document.getElementById('terminalBurstToggle');b.click();
  return {text:b.textContent,hidden:b.hidden,disabled:b.disabled,calls:window.api.testBurstCalls(),status:document.getElementById('terminalBurstStatus').textContent};
 })()`);
 assert.equal(initial.hidden,false);assert.equal(initial.disabled,false);assert.deepEqual(initial.calls,[],'untrusted click never starts network');
 assert.match(initial.text,/20 min/);assert.match(initial.status,/1 lecture\/15 s/);assert.match(initial.status,/100 requêtes/);
 const click=async()=>{
  const r=await win.webContents.executeJavaScript(`(() => {const e=document.getElementById('terminalBurstToggle');e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
  win.webContents.sendInputEvent({type:'mouseDown',x:r.x,y:r.y,button:'left',clickCount:1});
  win.webContents.sendInputEvent({type:'mouseUp',x:r.x,y:r.y,button:'left',clickCount:1});
 };
 await click();
 const active=await win.webContents.executeJavaScript(`(async()=>{for(let i=0;i<30&&window.api.testBurstCalls().length<1;i++)await new Promise(r=>setTimeout(r,20));return {calls:window.api.testBurstCalls(),status:document.getElementById('terminalBurstStatus').textContent,button:document.getElementById('terminalBurstToggle').textContent,local:S.aircraft.length,table:document.getElementById('tTraffic').textContent}})()`);
 assert.deepEqual(active.calls,[true]);assert.match(active.status,/ENGM.*2\/80.*1 mouvement\(s\) 3D confirmé/);assert.match(active.button,/Arrêter/);assert.equal(active.local,1);
 assert.match(active.table,/déplacement MSFS confirmé/);
 await win.webContents.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,200))))');
 const visible=await win.webContents.executeJavaScript("(()=>{const b=document.getElementById('terminalBurstToggle'),r=b.getBoundingClientRect();return b.textContent.includes('Arrêter')&&r.width>0&&r.height>0&&document.getElementById('tTraffic').textContent.includes('SAS201');})()");assert(visible,'active 3D UI visible after paint');
 const shot=await win.webContents.capturePage();assert(!shot.isEmpty());fs.mkdirSync('dist/preview-vector',{recursive:true});fs.writeFileSync('dist/preview-vector/terminal-3d.png',shot.toPNG());
 console.log('terminal-3d.png',crypto.createHash('sha256').update(shot.toPNG()).digest('hex'));
 await click();
 const stopped=await win.webContents.executeJavaScript(`(async()=>{for(let i=0;i<30&&window.api.testBurstCalls().length<2;i++)await new Promise(r=>setTimeout(r,20));return {calls:window.api.testBurstCalls(),status:document.getElementById('terminalBurstStatus').textContent,local:S.aircraft.length}})()`);
 assert.deepEqual(stopped.calls,[true,false]);assert.equal(stopped.local,0);assert.match(stopped.status,/arrêté/);
 console.log('Electron: actual trusted start and stop of bounded 3D terminal mode, explicit quota and confirmed movement, no live provider or MSFS.');
 win.destroy();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
