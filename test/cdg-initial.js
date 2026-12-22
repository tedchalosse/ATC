'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo'),cdg=require('../src/cdg-initial'),approach=require('../src/approach');
const {Controller}=require('../src/controller');
const pts=cdg.points,end={name:'26L',hdg:265.4,threshold:{lat:48+59/60+41.56/3600,lon:2+36/60+8.77/3600}};
const arr={icao:'LFPG',name:'De Gaulle',lat:49.01,lon:2.55,alt:392,ilsRunways:['26L'],freqs:[{type:'approach',mhz:119.85,name:'De Gaulle Approche'}]};
const plan={callsign:'LAT5486',origin:{icao:'LFQQ',lat:50.56,lon:3.1,runway:'26'},dest:{...arr,runway:'26L',approach:'ILS26L'},star:'MATIX9W',initialFl:160,steps:[],fixes:[{...pts[0],stage:'ARR',alt:10000}]};
const night={...plan,dest:{...plan.dest,via:'LOR3Y'}},day={...plan,dest:{...plan.dest,via:'LOR1W'}};
const base=Date.parse('2026-12-22T18:00:00Z'),nightBase=Date.parse('2026-12-22T02:00:00Z');
const pos=(i,f,ft,at=base,sim=base)=>({...geo.along(pts[i],pts[i+1],f),ialt:ft,alt:ft,hdg:geo.bearing(pts[i],pts[i+1]),track:geo.bearing(pts[i],pts[i+1]),onGround:false,gs:280,at,simTime:sim,simTimeValid:true});
const first=pos(0,.6,10000),second=pos(1,.4,10000),at70=pos(1,.5,7000);
assert.equal(cdg.intent(plan),'unknown');assert.equal(cdg.intent(day),'day');assert.equal(cdg.intent(night),'night');
assert.equal(cdg.nightTime(first),false);assert.equal(cdg.nightTime({...first,simTime:nightBase}),true);assert.equal(cdg.nightTime({...first,simTimeValid:false}),null);assert.equal(cdg.nightTime({...first,simTime:Date.parse('2026-12-22T04:00:00Z')}),false);
assert.equal(cdg.target(plan,end,first,10000,null,base).fl,70);
assert.equal(cdg.target(plan,end,second,10000,null,base),null,'unknown post-PG520 radar leg cannot authorize FL70');
assert.equal(cdg.floor(plan,end,at70,null,base),7000);
assert.deepEqual(cdg.hold(plan,end,at70,7000,null,base),{code:'via-unconfirmed'});
assert.equal(cdg.target(plan,end,at70,7000,null,base),null);
// Screenshot: 12.1 NM to IG26L can still be genuinely BEFORE PG562.
let lo=0,hi=1;for(let i=0;i<50;i++){const f=(lo+hi)/2;if(geo.nm(pos(1,f,7000),pts[3])>12.1)lo=f;else hi=f;}
const screenshot=pos(1,(lo+hi)/2,7000);assert(Math.abs(geo.nm(screenshot,pts[3])-12.1)<.01);assert.equal(cdg.corridor(plan,end,screenshot).leg,1);
for(const p of [plan,day,night]){
 const st=cdg.observe(null,p,end,screenshot,base);assert.equal(cdg.floor(p,end,screenshot,st,base),7000);assert.equal(cdg.target(p,end,screenshot,7000,st,base),null);
 assert.deepEqual(cdg.hold(p,end,screenshot,7000,st,base),{code:'via-extension',ident:'24'});
}
// Not a blind waypoint crossing: progression must use fresh samples and
// stay on the distinct segment beyond PG562.
const final1=pos(2,.035,7000,base+1000),final2=pos(2,.043,7000,base+2000);
let st=cdg.observe(null,plan,end,final1,final1.at);
assert.equal(cdg.target(plan,end,final1,7000,st,final1.at),null);assert.equal(cdg.floor(plan,end,final1,st,final1.at),7000);
st=cdg.observe(st,plan,end,final2,final2.at);const lower=cdg.target(plan,end,final2,7000,st,final2.at);
assert.equal(lower.fl,40);assert.equal(lower.ident,'IG26L');assert.equal(lower.unit,'alt');assert.equal(cdg.floor(plan,end,final2,st,final2.at),null);
assert.equal(cdg.target(plan,end,final2,7000,st,final2.at+5000),null);
assert.equal(cdg.target(day,end,final2,7000,st,final2.at),null,'changed VIA invalidates prior proof');
assert.equal(cdg.floor(day,end,final2,st,final2.at),7000);
const jumped=pos(2,.8,10000,base+3000);assert.equal(cdg.target(plan,end,jumped,10000,cdg.observe(st,plan,end,jumped,jumped.at),jumped.at),null);
const reversing=pos(2,.037,7000,base+3000);const differentSameTime={...final2,...geo.dest(final2,90,1)};assert.equal(cdg.target(plan,end,differentSameTime,7000,st,final2.at),null);
const reversed=cdg.observe(st,plan,end,reversing,reversing.at);assert.equal(cdg.target(plan,end,reversing,7000,reversed,reversing.at),null);assert.equal(cdg.floor(plan,end,reversing,reversed,reversing.at),7000);
const wrong={...end,name:'26R'};assert.equal(cdg.target(plan,wrong,final2,7000,st,final2.at),null);
for(const [p,e,u] of [[{...plan,dest:{...plan.dest,runway:'27R'}},end,first],[plan,{...end,hdg:90},first],[plan,{...end,hdg:undefined},first],[{...plan,star:'OTHER',fixes:[]},end,first],[{...plan,dest:{...plan.dest,approach:'RNP26L'}},end,first],[plan,end,{...first,track:20}],[plan,end,{...geo.dest(first,90,4),ialt:10000,hdg:first.hdg,onGround:false}],[plan,end,{...first,onGround:true}]])assert.equal(cdg.target(p,e,u,10000,null,base),null);
// A genuine, explicitly planned night route requires fresh sim time near IAF;
// advance physically through the common legs at 280 kt, not teleport samples.
let proof=null,elapsed=0;
for(let leg=0;leg<2;leg++){
 const len=geo.nm(pts[leg],pts[leg+1]);
 for(let dist=0;dist<len;dist+=280*3/3600){
  elapsed+=3000;const u=pos(leg,dist/len,7000,base+elapsed,nightBase+elapsed);
  proof=cdg.observe(proof,night,end,u,u.at);
  if(leg===1&&dist>3&&dist<3.25){
   assert.equal(proof.nightAtIaf,true);
   assert.deepEqual(cdg.hold(night,end,u,7000,proof,u.at),{code:'night-plan',ident:'PG562'});
   assert.equal(cdg.target(night,end,u,7000,proof,u.at),null);
   assert.equal(cdg.target(night,end,{...u,ialt:10000,alt:10000},10000,proof,u.at).ident,'PG562');
  }
 }
}
// Day route direct to IG26L (bypassing PG562) from PG520 is not proof
// of passing PG562. Track continuous position through the geometry; the
// guard remains until verified route progression or extended-axis recovery.
let bypass=null;
for(let d=0;d<geo.nm(pts[1],pts[3])-11;d+=280*3/3600){
 const u={...geo.along(pts[1],pts[3],d/geo.nm(pts[1],pts[3])),ialt:7000,alt:7000,gs:280,onGround:false,hdg:geo.bearing(pts[1],pts[3]),track:geo.bearing(pts[1],pts[3]),at:base+d/(280/3600)*1000};
 bypass=cdg.observe(bypass,day,end,u,u.at);
 assert.equal(cdg.target(day,end,u,7000,bypass,u.at),null,'direct-to-IG is not the published PG562 passage');
 assert.notEqual(cdg.hold(day,end,u,7000,bypass,u.at)?.code,'night-plan');
}
// Once a rejoin distance was communicated and the player really returns
// on the extended axis at/above that distance, the NIGHT reference does
// not keep an impossible hold forever. Fresh two samples; no priority over
// published restrictions outside this exact profile.
const axis=(d,at)=>({...geo.dest(end.threshold,end.hdg+180,d),ialt:7000,alt:7000,gs:280,hdg:end.hdg,track:end.hdg,onGround:false,at});
const ax1=axis(25.1,base+1000),ax2=axis(25.02,base+2000);
let rejoin=cdg.observe(null,night,end,ax1,ax1.at);assert.equal(cdg.floor(night,end,ax1,rejoin,ax1.at),7000);rejoin.extensionMin=24;
rejoin=cdg.observe(rejoin,night,end,ax2,ax2.at);assert(rejoin.vectorAxis);assert.equal(cdg.floor(night,end,ax2,rejoin,ax2.at),null);
assert.equal(approach.interceptAltitude(approach.ilsProfile('LFPG','26L'),approach.finalGeometry(end,ax2),ax2),4000);
assert.equal(cdg.floor(night,end,ax2,rejoin,ax2.at+5000),7000);
// Actual controller tick: at FL070, screenshot geometry and unknown/daily VIA
// must warn early, not announce a fictitious night restriction or clear 4000.
let clock=base;const c=new Controller({now:()=>clock,delay:0,settings:{lang:'fr',hearOthers:false}});
c.setPlan(plan);c.arr=arr;c.arrRwy=end;c.lastUser=screenshot;c.station='approach';c.stationAptKey='arr';c.phase='approach';c.clearedFt=7000;c.clearedLevel=70;
c.runways=()=>{};c.holdUnavailableArrival=()=>false;c.detectGoAround=()=>false;c.respond=f=>f();
const lines=[],diag=[];c.on('tx',m=>{if(m.kind==='atc')lines.push(m.text)});c.on('descentDiagnostic',d=>diag.push(d));
c.tick(screenshot,[]);
assert.equal(c.clearedFt,7000);assert(!c.flags.ilsPending);assert(lines.some(l=>/VIA non confirmée.*24.*nautiques/.test(l)),lines);
assert(!lines.some(l=>/jusqu’au point PG562/.test(l)));assert(diag.some(d=>d.source.includes('via-extension 24')));
// User remains high late near IF; no steep intercept or clearance.
clock+=90000;const late={...geo.dest(end.threshold,end.hdg+180,13),ialt:7000,alt:7000,gs:250,hdg:end.hdg,track:end.hdg,onGround:false,at:clock,simTime:clock,simTimeValid:true};
c.expect=null;c.tick(late,[]);assert.equal(c.clearedFt,7000);assert(!c.flags.ilsPending);assert(lines.some(l=>/trop haut pour l.interception/.test(l)),lines);
assert(!lines.some(l=>/autorisé approche ILS/.test(l)));c.reset();
// Controller must not miss the brief lower-clearance window just because
// a verified FL070 readback was recent. Once the clearance was transmitted,
// a lost sample must not reinstate the old PG562 floor on the same plan.
clock=final2.at;const recent=new Controller({now:()=>clock,delay:0,settings:{lang:'fr',hearOthers:false}});
recent.setPlan(plan);recent.arr=arr;recent.arrRwy=end;recent.lastUser=final2;recent.station='approach';recent.stationAptKey='arr';recent.phase='approach';recent.clearedFt=7000;recent.clearedLevel=70;
recent.cdgArrival=st;recent.flags.descentAt=clock-5000;recent.respond=f=>f();
assert(recent.continueDescent(final2));assert.equal(recent.clearedFt,4000);assert(recent.cdgFinalClearance);
recent.cdgArrival=null;assert.equal(recent.cdgFloor(final2,end),null);
recent.plan=day;assert.equal(recent.cdgFloor(final2,end),7000);
recent.reset();
assert.equal(approach.extensionOffer('LFPG','26L',{ft:4000,ifNm:14},{ahead:19,cross:.3,heading:10},{ialt:10000})?.minRejoin,33);
assert.equal(approach.extensionOffer('LFPG','26L',{ft:4000,ifNm:14},{ahead:19,cross:6,heading:10},{ialt:10000}),null);
console.log('CDG LORNI 1W/3Y : VIA non attestée, anticipation 24 NM, véritables minima PG562 préservés, progression fraîche vers IG26L, interception raide refusée.');
