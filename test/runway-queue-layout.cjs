'use strict';
const {app,BrowserWindow,ipcMain}=require('electron');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const before=process.env.LAT_QUEUE_BASELINE==='1';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
app.whenReady().then(async()=>{
 ipcMain.handle('test-airport-photo',()=>({ok:true,icao:'LFPG',bounds:{south:48.985,west:2.485,north:49.045,east:2.635},credit:'© IGN BD ORTHO · Licence Ouverte 2.0 · données de vol test',image:'data:image/jpeg;base64,'+fs.readFileSync(path.join(__dirname,'fixtures/ign-lfpg.jpg')).toString('base64')}));
 const win=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{preload:path.join(__dirname,'nd-ui-preload.cjs'),contextIsolation:true,backgroundThrottling:false,additionalArguments:['--lat-test-photo='+require('./fond-radio-fixture.cjs').replace(/=+$/,'')]}});
 await win.loadFile(path.join(__dirname,'../renderer/index.html'));
 const dt=win.webContents.debugger;dt.attach('1.3');win.showInactive();
 const viewport=(w,h)=>dt.sendCommand('Emulation.setDeviceMetricsOverride',{width:w,height:h,screenWidth:w,screenHeight:h,deviceScaleFactor:1,mobile:false});
 const run=js=>win.webContents.executeJavaScript(js);
 fs.mkdirSync('dist/preview-queue',{recursive:true});
 const capture=async (w,h,label)=>{
   const x=await dt.sendCommand('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,fromSurface:true,clip:{x:0,y:0,width:w,height:h,scale:1}});
   fs.writeFileSync('dist/preview-queue/'+label+'-'+w+'x'+h+'.png',Buffer.from(x.data,'base64'));
 };
 const fixture=async n=>{
   await run(`(()=>{window.api.testCentrePreview(0,${n});document.getElementById('radioBackdrop').hidden=true;let badge=document.getElementById('latQueueTestBadge');if(!badge){badge=document.createElement('span');badge.className='pill strong';badge.id='latQueueTestBadge';document.querySelector('.top .pills').append(badge);}badge.textContent='DONNÉES DE TEST';})()`);
   await sleep(220);
 };
 for(const [w,h] of (before?[[1278,833]]:[[1278,833],[1672,941],[1920,1080],[1280,720],[1150,700],[920,590],[768,550]])){
   await viewport(w,h);await sleep(130);await fixture(24);
   const wide=w>=1150&&h>=700;
   if(!wide)await run(`(()=>{const d=document.getElementById('queue').closest('details');if(!d.open)d.querySelector('summary').click();})()`);
   const result=await run(`(()=>{
     const q=document.getElementById('queue'),title=document.getElementById('qTitle'),details=q.closest('details'),panel=q.parentElement,side=document.querySelector('#radio .side'),summary=details.querySelector('summary');
     const wide=document.body.classList.contains('lat-wide'),scroller=wide?q:panel;
     const b=e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height}};
     const panelBox=b(panel),sideBox=b(side),outer=side.scrollHeight-side.clientHeight;
     const controls=['loadPlan','atisDep','kLvl','ptt','miniTaxiStatus'].map(id=>document.getElementById(id));
     const otherVisible=controls.filter(e=>wide||!['loadPlan','atisDep'].includes(e.id)).every(e=>e.checkVisibility()&&b(e).height>0&&b(e).top>=0&&b(e).bottom<=innerHeight+1);
     if(wide&&outer>3)side.scrollTop=side.scrollHeight;
     const titleBefore=b(title),sumBefore=b(summary);
     scroller.scrollTop=scroller.scrollHeight;
     const titleAfter=b(title),sumAfter=b(summary),last=b(q.lastElementChild),sc=b(scroller);
     const reached=scroller.scrollTop>0&&last.bottom<=sc.bottom+2&&last.top>=sc.top-2&&(!wide||last.bottom<=sideBox.bottom+2);
     const titleFixed=Math.abs(titleBefore.top-titleAfter.top)<=2&&Math.abs(sumBefore.top-sumAfter.top)<=2;
     const gap=sideBox.bottom-panelBox.bottom;
     const out={wide,viewport:[innerWidth,innerHeight],panelHeight:panelBox.height,listHeight:b(q).height,gap,
       queueCount:q.children.length,outerScroll:side.scrollHeight-side.clientHeight,scrolls:scroller.scrollHeight>scroller.clientHeight,reached,titleFixed,otherVisible,
       panelBounds:panelBox,sideBounds:sideBox,titleBefore,titleAfter,fit:document.scrollingElement.scrollHeight<=innerHeight&&document.scrollingElement.scrollWidth<=innerWidth};
     scroller.scrollTop=0;side.scrollTop=0;return out;
   })()`);
   console.log('File piste '+w+'x'+h+' '+JSON.stringify(result));
   assert.deepEqual(result.viewport,[w,h]);assert.equal(result.queueCount,24);
   if(before){
     assert(result.panelHeight<=77&&result.gap>=30,'Ancienne limite et espace vide non reproduits: '+JSON.stringify(result));
   }else if(wide){
     assert(result.wide&&result.fit&&result.scrolls&&result.reached&&result.titleFixed&&result.otherVisible,JSON.stringify(result));
     assert(result.listHeight>=35&&result.panelHeight>75,JSON.stringify(result));
     if(w===1278&&h===833){assert(result.gap<=3&&result.gap>=-3&&result.outerScroll<=3,JSON.stringify(result));assert(result.panelHeight>=110,JSON.stringify(result));}
     else if(result.outerScroll<=3)assert(Math.abs(result.gap)<=3,JSON.stringify(result));
   }else{
     assert(!result.wide&&result.fit&&result.scrolls&&result.reached&&result.otherVisible,JSON.stringify(result));
     assert(result.panelBounds.bottom<=h+1,JSON.stringify(result));
   }
   if(w===1278&&h===833||w===1672&&h===941||w===920&&h===590)await capture(w,h,before?'file-avant-test100':'file-test101');
   if(!before&&wide){
     // Reducing the number of rows must not reintroduce the empty exterior.
     await fixture(1);
     const small=await run(`(()=>{const q=document.getElementById('queue'),p=q.parentElement.getBoundingClientRect(),s=document.querySelector('#radio .side').getBoundingClientRect();return {gap:s.bottom-p.bottom,height:p.height,count:q.children.length}})()`);
     assert.equal(small.count,1);if(result.outerScroll<=3)assert(Math.abs(small.gap)<=3,JSON.stringify(small));
     if(w===1278&&h===833)await capture(w,h,'file-test101-courte');
   }
 }
 console.log(before?'Limite fixe et espace inutilisé Test100 reproduits.':'File d’attente flexible, titre stable et accès au dernier trafic vérifiés aux dimensions de Ted, larges et compactes.');
 dt.detach();win.destroy();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
