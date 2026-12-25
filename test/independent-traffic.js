'use strict';
const assert=require('node:assert/strict'),geo=require('../src/geo'),RW=require('../src/runways');
const {HistoryTraffic}=require('../src/history-traffic');
const {playerAdmission}=require('../src/history-native');
const airport={icao:'LFQQ',lat:50.56,lon:3.1,alt:157,ilsRunways:['26'],runways:[{lat:50.56,lon:3.1,hdg:77,lengthM:2825,widthM:45,primary:'08',secondary:'26'}]};
const other={icao:'LFPG',lat:49.01,lon:2.55,alt:392};
const end=RW.ends(airport.runways).find(e=>e.name==='26');
const base=Date.parse('2026-12-21T18:00:00Z'),reference=Date.parse('2026-12-14T18:00:00Z');
const user={...geo.dest(airport,180,.7),onGround:true,gs:0,alt:157,at:base,simTime:base};
const stands=Array.from({length:8},(_,i)=>({...geo.dest(geo.dest(airport,0,.7),90,i*.14),name:'A'+(i+1),radius:23,hdg:90,commercial:true,linked:true}));
const row=(i,role,minute)=>({icao:(0x4d0000+i).toString(16),callsign:'AFR'+(200+i),t:'A320',from:{airport:role==='dep'?'LFQQ':'LFPG',time:(reference+(role==='dep'?minute:minute-60)*60000)/1000,seen:'low'},to:{airport:role==='dep'?'LFPG':'LFQQ',time:(reference+(role==='dep'?minute+60:minute)*60000)/1000,seen:'ground'}});
const dep=row(0,'dep',9),arr=row(1,'arr',6);
const parked=Array.from({length:6},(_,i)=>row(i+10,'arr',-10-i*3));
const model=f=>({title:'AFR',type:f.type,livery:true}), airports={LFQQ:airport,LFPG:other},ends={dep:end,arr:end};
async function scenario(cap,crowded=false){
 let clock=base,serial=0,deps=crowded?[]:[dep],arrs=crowded?parked:[],objects=new Map(),commands=[];
 const sim={objects:()=>objects,async createGroundObserved(_,f){const id=++serial;objects.set(id,{...f,at:clock,gs:0,onGround:true});commands.push(['static',id]);return id;},
 async createHistoryParkedNative(_,cs){const id=++serial;objects.set(id,{...stands.at(-1),at:clock,gs:0,onGround:true,alt:157});commands.push(['dep',cs,id]);return id;},
 async createTerminalNative(_,cs){const id=++serial;objects.set(id,{...geo.dest(end.threshold,end.hdg+180,18),at:clock,gs:155,onGround:false,alt:5917,hdg:end.hdg,track:end.hdg});commands.push(['arr',cs,id]);return id;},
 async setPlan(id){commands.push(['plan',id]);},async remove(id){commands.push(['remove',id]);objects.delete(id);}};
 const hist=new HistoryTraffic({sim,source:{revision:1,history:async()=>({status:'ok',flights:deps}),arrivals:async()=>({status:'ok',flights:arrs})},model,nativePlan:()=>({path:'test-plan',fraction:1.5}),clock:()=>clock});
 const tick=async(extra={})=>{clock+=2000;const own={...user,at:clock,simTime:clock};for(const p of objects.values())p.at=clock;return hist.tick({enabled:true,airport,user:own,geometry:()=>({stands}),maxAi:cap,mode:'real',nativeEnabled:true,airportDb:airports,nativeEnds:ends,now:clock,...extra});};
 return {hist,tick,objects,commands,setRows(d,a){deps=d;arrs=a;hist.next=0;}};
}
(async()=>{
 // Sparse apron: no static fill is needed for either observed flight.
 let x=await scenario(2);await x.tick();assert.equal(x.hist.native.unit.f.callsign,dep.callsign);
 const id=x.hist.native.unit.id;x.setRows([dep],[arr]);await x.tick();
 assert.equal(x.hist.native.queued.id,id);await x.tick();assert.equal(x.hist.native.unit.f.callsign,arr.callsign);
 assert.equal(x.hist.count(),2);assert.equal(x.hist.stats.nativeReserve,2);assert(!x.commands.some(c=>c[0]==='remove'));
 await x.tick({blockedHex:new Set([dep.icao])});assert(!x.hist.claimed().has(dep.callsign));assert(x.commands.some(c=>c[0]==='remove'&&c[1]===id));
 // With genuine single slot, keep the already admitted departure rather
 // than replacing its model to admit the arrival.
 x=await scenario(1);await x.tick();x.setRows([dep],[arr]);await x.tick();assert.equal(x.hist.native.unit.f.callsign,dep.callsign);assert.equal(x.hist.native.demand.policy,'preserve-departure');assert(x.commands.some(c=>c[0]==='plan'));assert(!x.commands.some(c=>c[0]==='remove'));
 // Static admissions leave two slots. Enabling native after a crowded
 // parking-only session does not despawn existing aircraft for the reserve.
 x=await scenario(4,true);for(let i=0;i<4;i++)await x.tick();assert.equal(x.hist.units.size,2);
 x.setRows([dep],[...parked,arr]);await x.tick();assert.equal(x.hist.native.unit.f.callsign,arr.callsign);assert(x.hist.count()<=4);
 x=await scenario(4,true);for(let i=0;i<4;i++)await x.tick({nativeEnabled:false});assert.equal(x.hist.units.size,4);
 x.setRows([dep],[...parked,arr]);await x.tick();assert.equal(x.hist.units.size,4);assert.equal(x.hist.stats.nativeStatus,'cap');assert.equal(x.hist.stats.nativeDemand.arrivals,1);assert(!x.commands.some(c=>c[0]==='remove'));
 // Two future exact historical departure identities are protected from
 // static non-ATS admission; native and global capacity remain unchanged.
 x=await scenario(4,true);const futureA=row(21,'dep',30),futureB=row(22,'dep',40);
 x.setRows([futureA,futureB],parked);
 await x.tick();assert.equal(x.hist.stats.nativeProtectedDepartures,2);
 assert.equal(x.hist.stats.nextNativeDeparture,futureA.callsign);
 assert(!x.hist.units.has(futureA.callsign)&&!x.hist.units.has(futureB.callsign));
 assert.equal(x.hist.stats.nativeReserve,2);assert(x.hist.count()<=4);assert(!x.commands.some(c=>c[0]==='remove'));
 assert.equal(x.hist.stats.staticAdmission.protected,2);
 // Only verified taxi geometry, fresh position and no pending clearance.
 const own={...user,gs:8},route={source:'msfs',holdingConfirmed:true,crossings:[]},net={ok:true,points:[{...geo.dest(airport,0,.2),type:2}],mapGeometry:()=>({paths:[{a:geo.dest(own,90,.03),b:geo.dest(own,270,.03),type:1}]})};
 const ctx={phase:'taxi',own,route,net,airport,now:base};
 assert(playerAdmission(ctx));assert(!playerAdmission({...ctx,own:{...own,at:base-5000}}));assert(!playerAdmission({...ctx,phase:'holding'}));assert(!playerAdmission({...ctx,phase:'takeoff'}));
 assert(!playerAdmission({...ctx,flags:{landingCleared:true}}));assert(!playerAdmission({...ctx,flags:{taxiHold:true}}));assert(!playerAdmission({...ctx,route:{...route,crossings:[{}]}}));assert(!playerAdmission({...ctx,route:{...route,holdingConfirmed:false}}));
 assert(!playerAdmission({...ctx,net:{...net,points:[{...own,type:2}]}}));assert(!playerAdmission({...ctx,own:{...own,...airport}}));assert(!playerAdmission({...ctx,net:{...net,mapGeometry:()=>({paths:[]})}}));
 // The actual native admission path, not merely the pure helper.
 x=await scenario(2);let moving={...own,at:base+2000};
 await x.tick({user:moving,currentUser:()=>moving,nativeAdmit:true,nativeAdmitNow:()=>true,nativeTaxiAdmit:()=>true});
 assert.equal(x.hist.native.unit.f.callsign,dep.callsign);
 x=await scenario(2);await x.tick({user:moving,currentUser:()=>moving,nativeAdmit:false,nativeAdmitNow:()=>false});
 assert.equal(x.hist.native.unit,null);assert.equal(x.hist.stats.nativeStatus,'player');assert.equal(x.hist.stats.nativeDemand.departures,1);
 console.log('LAT indépendant : réserves prospectives, parking préservé, départ et arrivée à deux places, règle une place, priorité live et admission taxi vérifiée.');
})().catch(e=>{console.error(e);process.exitCode=1;});
