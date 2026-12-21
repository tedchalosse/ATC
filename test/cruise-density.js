'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const {CruiseTraffic}=require('../src/cruise-traffic');
async function rig({density=100,maxAi=30,scheduled=0,invalid=false}={}){
 let now=Date.now(),id=0,samples=0;
 const base={lat:48.31,lon:4.88,alt:33000,gs:450,track:100,onGround:false};
 const live=new Map(),created=[];
 const source={sampleCruise:async()=>{samples++;return {status:'ok',observedAt:now,aircraft:Array.from({length:12},(_,i)=>({
   ...geo.dest(base,i*27,22+i*2),flight:'AFR'+(100+i),gs:450,track:100,alt_baro:35000,
   seen_pos:invalid?25:1,baro_rate:0,t:'A320'
 }))};}};
 const sim={objects:()=>live,createGuidedCruise:async(_,c)=>{created.push(c);return ++id;},
   setCruiseWaypoints:async()=>{},remove:async id=>live.delete(id)};
 const c=new CruiseTraffic({sim,source,model:()=>({title:'airliner'})});
 for(let k=0;k<4;k++){
   for(const u of c.units.values())live.set(u.id,{...u.c,alt:u.c.alt,onGround:false,at:now,pressureAlt:u.c.alt});
   const before=c.count();
   await c.tick({user:{...base,t:now,at:now,simTime:now},now,maxAi,scheduled,density,radiusNm:120,enabled:true,allowRadio:false});
   assert(c.count()-before<=3,'création progressive : pas plus de trois nouveaux objets par relevé');
   now+=120000;
 }
 assert.equal(new Set(created.map(x=>x.callsign)).size,created.length,'aucun doublon');
 return{c,samples,created};
}
(async()=>{
  const full=await rig();
  assert.equal(full.c.count(),12);assert.equal(full.created.length,12);assert.equal(full.samples,4);
  assert.equal((await rig({density:50})).c.count(),6);
  assert.equal((await rig({maxAi:6,scheduled:3})).c.count(),3);
  assert.equal((await rig({density:0})).c.count(),0);
  assert.equal((await rig({invalid:true})).c.count(),0);
  console.log('Croisière ADS-B : 12 contacts, densité, plafond partagé, cadence et filtres vérifiés.');
})().catch(e=>{console.error(e);process.exitCode=1;});
