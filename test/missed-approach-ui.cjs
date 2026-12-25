'use strict';
const {app,BrowserWindow,ipcMain}=require('electron'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {make}=require('./missed-approach-navdata');
app.whenReady().then(async()=>{
 const a=make();a.tick(0,3,2000);const calls=[];
 const win=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{preload:path.join(__dirname,'nd-ui-preload.cjs'),contextIsolation:true,backgroundThrottling:false}});
 ipcMain.handle('test-missed-say',(_e,text,intent,voice)=>{
  calls.push(intent);return {result:a.c.pilotSays(text,intent,!!voice),atc:a.c.view()};
 });
 win.webContents.session.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},(_,cb)=>cb({cancel:true}));
 await win.loadFile(path.join(__dirname,'../renderer/index.html'));win.showInactive();
 const refresh=async()=>win.webContents.executeJavaScript(`window.api.testMissedSetup(${JSON.stringify({atc:a.c.view(),user:a.c.lastUser,arr:a.arr,origin:a.c.plan.origin})});document.querySelector('[data-tab="radio"]').click();`);
 await refresh();
 const click=async needle=>{
  const r=await win.webContents.executeJavaScript(`(()=>{const e=[...document.querySelectorAll('#sugg button')].find(x=>x.textContent.includes(${JSON.stringify(needle)}));if(!e)throw Error('missing '+${JSON.stringify(needle)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
  win.webContents.sendInputEvent({type:'mouseDown',x:r.x,y:r.y,button:'left',clickCount:1});
  win.webContents.sendInputEvent({type:'mouseUp',x:r.x,y:r.y,button:'left',clickCount:1});
 };
 const wait=async n=>{for(let i=0;i<60&&calls.length<n;i++)await new Promise(r=>setTimeout(r,25));assert.equal(calls.length,n);};
 await click('I confirm FMC ILS Y 19R');await wait(1);assert.equal(calls[0],'missedfmc');assert.equal(a.c.missedConfirmed().label,'ILS Y 19R');await refresh();
 await click('going around');await wait(2);assert.equal(calls[1],'goaround');assert.equal(a.c.flags.missed.procedure.label,'ILS Y 19R');
 await refresh();
 const phase=await win.webContents.executeJavaScript("document.getElementById('fPhase').textContent");assert.match(phase,/Remise de gaz.*ILS Y 19R/);
 await win.webContents.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,200))))');
 const phaseVisible=await win.webContents.executeJavaScript("(()=>{const e=document.getElementById('fPhase'),r=e.getBoundingClientRect();return e.textContent.includes('ILS Y 19R')&&r.width>0&&r.height>0;})()");assert(phaseVisible,'missed phase visible after paint');
 const shot=await win.webContents.capturePage();assert(!shot.isEmpty());fs.mkdirSync('dist/preview-missed',{recursive:true});fs.writeFileSync('dist/preview-missed/engm-missed.png',shot.toPNG());
 console.log('engm-missed.png',crypto.createHash('sha256').update(shot.toPNG()).digest('hex'));
 assert.match(a.tx.at(-1),/climb to/i);
 console.log('Actual Electron renderer: trusted exact FMC choice and go-around reach real controller; phase label reflects verified procedure. Synthetic data, no MSFS or network.');
 win.destroy();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
