'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const {GroundTraffic,groundCandidate}=require('../src/ground-traffic');
const {observedMove}=require('../src/ground-motion');
const apt={icao:'EDDB',lat:52.3800,lon:13.5007,alt:157,runways:[{lat:52.401,lon:13.50,hdg:80,lengthM:3500,widthM:45,primary:'08L',secondary:'26R'}]};
const now0=Date.now(),p=geo.dest(apt,180,250/1852);
const row={...p,flight:'DLH123',hex:'abcdef',t:'A320',alt_baro:'ground',gs:0,seen_pos:0,rc:186};
const stand={...p,name:'A19',radius:25,hdg:90},geom={stands:[stand],paths:[]};
const parked=groundCandidate(row,now0,now0,apt,geom);
assert.equal(parked.headingSource,'scene');assert.equal(parked.track,90);assert.equal(parked.parked,true);assert.equal(parked.trueHeading,null);
assert.equal(groundCandidate({...row,gs:3},now0,now0,apt,geom),null,'never infer heading while moving');
assert.equal(groundCandidate(row,now0,now0,apt,{stands:[stand,{...stand,name:'A20'}]}),null,'ambiguous stand does not infer a heading');
assert.equal(groundCandidate({...row,seen_pos:18},now0,now0,apt,geom).parked,true);
assert.equal(groundCandidate({...row,seen_pos:18,gs:3,track:90},now0,now0,apt,geom),null);
const prev={...parked,seenAt:now0-45000,...geo.dest(p,270,50/1852),gs:3};
assert.equal(observedMove(prev,parked,{paths:[{a:prev,b:parked}]},apt),null,'scene heading cannot prove movement');
async function engineCase(rows,geometry,limit,ticks){
 let now=now0; const obj=new Map(),creates=[];
 const sim={objects:()=>obj,async createGroundObserved(title,c){creates.push(c);const id=creates.length;obj.set(id,{...c,onGround:true,gs:0,at:now});return id;},async remove(id){obj.delete(id);}};
 const engine=new GroundTraffic({sim,source:{sampleGround:async()=>({status:'ok',aircraft:rows,observedAt:now})},model:()=>({title:'A320',type:'A320'}),clock:()=>now});
 for(let k=0;k<ticks;k++){
   for(const a of obj.values())a.at=now;
   await engine.tick({user:{...apt,onGround:true,simTime:now,at:now},airport:apt,enabled:true,now,maxAi:limit,geometry:()=>geometry});
   if(k===0)assert(creates.length<=3,'bounded admission per tick');
   now+=4000;
 }
 return {engine,creates};
}
(async()=>{
 const x=await engineCase([row],geom,30,1);
 assert.equal(x.creates.length,1,'confirmed parked aircraft at 250m can be represented');
 const y=await engineCase([{...row,gs:5,track:90}],geom,30,1);
 assert.equal(y.creates.length,0,'moving aircraft retains larger exclusion margin');
 const rows=[],stands=[];
 for(let k=0;k<25;k++){
   const pt=geo.dest(geo.dest(apt,180,(700+Math.floor(k/5)*160)/1852),90,(k%5)*160/1852);
   rows.push({...row,...pt,hex:(0x123400+k).toString(16),flight:'DLH'+(100+k)});
   stands.push({...pt,name:'G'+k,radius:25,hdg:90});
 }
 const z=await engineCase(rows,{stands,paths:[]},30,8);
 assert.equal(z.creates.length,20,'20 is the new hard ground cap');
 assert.equal(z.engine.sampleStats.headingScene,25);
 const low=await engineCase(rows,{stands,paths:[]},10,6);
 assert.equal(low.creates.length,10,'global aircraft budget respected');
 console.log('Densité sol : 20 contacts, 3 par cycle, cap scène immobile, budget global et marge roulage préservés.');
})().catch(err=>{console.error(err);process.exitCode=1;});
