'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo'), RW=require('../src/runways');
const {TerminalTraffic,scheduledOrigin}=require('../src/terminal-traffic');
const {buildTerminal}=require('../src/plan');
const airport={icao:'LFPG',lat:49.01,lon:2.55,alt:392,ilsRunways:['27R'],runways:[
  {lat:49.0250,lon:2.5600,hdg:88,lengthM:4200,widthM:45,primary:'09L',secondary:'27R'},
  {lat:49.0070,lon:2.5600,hdg:88,lengthM:4200,widthM:45,primary:'09R',secondary:'27L'}
]};
const end=RW.ends(airport.runways).find(r=>r.name==='27R');
const par=RW.ends(airport.runways).find(r=>r.name==='27L');
const at=(r,n)=>geo.dest(r.threshold,(r.hdg+180)%360,n);
const orig={icao:'EGLL',lat:51.47,lon:-0.46,alt:83};
const another={icao:'EHAM',lat:52.3,lon:4.7,alt:0};
const base=Date.UTC(2026,11,18,22,57,30);
const contact={...at(end,19),hex:'393abc',flight:'AFR124',callsign:'AFR124',to:'LFPG',t:'A320',alt_geom:airport.alt+19*320,
  alt_baro:6475,alt:airport.alt+19*320,gs:190,track:end.hdg,seen_pos:1,geom_rate:-1000,n:19};
const known=[{callsign:'AFR124',from:'EGLL',to:'LFPG',arr:base+200000}];
const airportDb={EGLL:orig,EHAM:another};
const p=buildTerminal(orig,airport,end,contact);
assert.equal(p.fraction,1.5);
assert.match(p.xml,/<RunwayNumberFP>27<\/RunwayNumberFP>/);
assert.match(p.xml,/<RunwayDesignatorFP>RIGHT<\/RunwayDesignatorFP>/);
assert.match(p.xml,/<ApproachTypeFP>ILS<\/ApproachTypeFP>/);
assert.equal(buildTerminal(orig,airport,par,contact),null);
assert.equal(buildTerminal(orig,{...airport,ilsRunways:[]},end,contact),null);
assert.deepEqual(scheduledOrigin(contact,airport,end,known,airportDb,base),orig);
assert.equal(scheduledOrigin(contact,airport,end,known.concat({...known[0],from:'EHAM'}),airportDb,base),null);

function rig(){
  let now=base, phase=null;
  const objects=new Map(), actions=[], logs=[];
  const sim={objects:()=>objects,terminalNativeState:()=>phase,
    createTerminalNative:async (title,cs,num,path,fraction)=>{
      assert.deepEqual([title,cs,num,path,fraction],['FSLTL','AFR124',124,'plan',1.5]);
      actions.push('native');return 5;
    },
    createGuidedTerminal:async()=>{actions.push('outer');return 5;},
    setTerminalWaypoints:async()=>actions.push('outer-route'),
    remove:async id=>{actions.push('remove');objects.delete(id);}
  };
  const t=new TerminalTraffic({sim,source:{sampleTerminal:async()=>({status:'ok',aircraft:[contact],observedAt:now})},
    model:()=>({title:'FSLTL'}),nativePlan:()=>({path:'plan',fraction:1.5}),clock:()=>now,log:m=>logs.push(m)});
  const input=(extras={})=>({user:{...geo.dest(end.threshold,180,1.1),at:now,simTime:now,onGround:true,gs:0},airport,end,
    enabled:true,nativeEnabled:true,scheduledFlights:known,airportDb,now,maxAi:20,density:100,contacts:[],...extras});
  const sample=(n,state,ground=false,location=null,gs=ground?110:172,stale=false,runway='27R')=>{
    now+=1000;
    const pos=location||at(end,n);
    objects.set(5,{...pos,alt:ground?airport.alt:airport.alt+Math.max(30,n*320),hdg:end.hdg,onGround:ground,at:now,gs});
    phase=state?{value:state,runway,at:stale?now-15000:now}:null;
    return t.aircraft(now)[0];
  };
  return {sample,actions,logs,tick:e=>t.tick(input(e)),rows:()=>t.rows(now)};
}
(async()=>{
  const sim=rig();
  await sim.tick();
  assert.deepEqual(sim.actions,['native']);
  assert.equal(sim.rows().length,0);
  assert.equal(sim.sample(19,'enroute').nativeStage,'native');
  assert.equal(sim.sample(10,'pattern').nativeStage,'native');
  assert.equal(sim.sample(7.1,'landing').nativeStage,'native');
  assert.equal(sim.sample(6.9,'landing').nativeStage,'final');
  await sim.tick(); // le pilote au parking ne fait pas disparaître l’IA à cinq nautiques
  assert.deepEqual(sim.actions,['native']);
  sim.sample(0.06,'landing');
  assert.equal(sim.sample(-0.15,'rollout',true).nativeStage,'rollout');
  assert.match(sim.rows()[0].status,/Toucher/);
  const exit=geo.dest(at(end,-0.23),(end.hdg+90)%360,0.12);
  assert.equal(sim.sample(-0.23,'taxi in',true,exit,24).nativeStage,'rollout');
  assert.equal(sim.sample(-0.24,'taxi in',true,exit,24).nativeStage,'vacated');
  assert.equal(sim.logs.filter(m=>m.includes('toucher')).length,1);
  assert.equal(sim.logs.filter(m=>m.includes('dégagée')).length,1);

  const stale=rig();await stale.tick();stale.sample(19,'enroute');
  stale.sample(10,'pattern',false,null,170,true);
  assert.equal(stale.sample(6.9,'landing',false,null,168,true),undefined);
  await stale.tick();assert.deepEqual(stale.actions,['native','remove']);
  assert(stale.logs.every(m=>!m.includes('toucher')));

  const wrong=rig();await wrong.tick();wrong.sample(19,'enroute');
  wrong.sample(11,'pattern',false,at(par,11));wrong.sample(7.1,'pattern',false,at(par,7.1));
  assert.equal(wrong.sample(6.9,'landing',false,at(par,6.9)),undefined);
  await wrong.tick();assert.deepEqual(wrong.actions,['native','remove']);
  assert(wrong.logs.every(m=>!m.includes('toucher')));

  const alternate=rig();await alternate.tick();alternate.sample(19,'enroute');
  assert.equal(alternate.sample(11,'pattern',false,null,170,false,'27L'),undefined);
  await alternate.tick();assert.deepEqual(alternate.actions,['native','remove']);
  assert(alternate.logs.some(m=>m.includes('autre piste')));
  const off=rig();await off.tick({nativeEnabled:false});assert.deepEqual(off.actions,['outer','outer-route']);
  const noOrigin=rig();await noOrigin.tick({scheduledFlights:[]});assert.deepEqual(noOrigin.actions,['outer','outer-route']);
  console.log('ATS CDG 27R : PLN natif, télémétrie finale/toucher/sortie, état ancien, piste parallèle et retour mode extérieur OK');
})().catch(e=>{console.error(e);process.exitCode=1;});
