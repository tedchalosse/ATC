'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const RW=require('../src/runways');
const {Engine}=require('../src/engine');
const {TerminalTraffic}=require('../src/terminal-traffic');
const {Diagnostics}=require('../src/traffic-diagnostics');
const t=Date.parse('2026-12-18T21:40:00Z');
const cdg={icao:'LFPG',lat:49.01,lon:2.55,alt:392,runways:[
  {lat:49.0255,lon:2.5570,hdg:86,lengthM:4200,widthM:45,primary:'08L',secondary:'26R'}]};
const apt={icao:'LFLL',lat:45.73,lon:5.09,alt:821};
const user={...cdg,lat:49.06,onGround:true};
const flight={id:'a',source:'schedule',callsign:'AFR1534',airline:'AFR',from:'LFPG',to:'LFLL',
  dep:t+14*60000,arr:t+80*60000,type:'A320'};
const main=async()=>{
  for(const kind of ['detected','missing_model','refused','no_telemetry','active']){
    const objects=new Map();
    const sim={objects:()=>objects,createParked:async()=>{
      if(kind==='refused')throw Error('CREATE_OBJECT_FAILED');
      if(kind==='no_telemetry')throw Error('pas de réponse à la création');
      return 1;
    },remove:async id=>objects.delete(id)};
    const eng=new Engine({sim,models:{pick:()=>kind==='missing_model'?null:{title:'MODEL',type:'A320'}},
      airports:{LFPG:cdg,LFLL:apt},settings:{density:100,maxAi:kind==='detected'?0:2}});
    eng.setFlights([flight]);
    await eng.tick(t,user,t);
    const read=now=>eng.diagnostics(user,now)[0];
    assert.equal(read(t).status,kind==='active'?'awaiting_telemetry':kind);
    assert.equal(read(t).distanceNm,null);
    if(kind!=='active')continue;
    assert.equal(read(t+16000).status,'no_telemetry');
    objects.set(1,{...cdg,onGround:true,gs:0,at:t+17000});
    assert.equal(read(t+17000).status,'confirmed');
    assert.match(read(t+17000).reason,/rendu non vérifié/);
    assert.equal(read(t+17000).distanceNm,3);
    await eng.tick(t,user,t+17000);
    objects.delete(1);
    assert.equal(read(t+28000).status,'stale');
    assert.equal(read(t+28000).distanceNm,null);
    eng.setFlights([]);
    await eng.tick(t,user,t+30000);
    assert.equal(read(t+30000).status,'removed');
    assert.equal(read(t+330001),undefined);
  }

  const end=RW.ends(cdg.runways).find(r=>r.name==='26R');
  const contact={...geo.dest(end.threshold,(end.hdg+180)%360,17),hex:'393abc',flight:'AFR124',t:'A320',
    alt_geom:cdg.alt+17*320,alt_baro:6000,gs:190,track:end.hdg,seen_pos:1,geom_rate:-1000};
  for(const kind of ['detected','missing_model','refused','no_telemetry','active']){
    let now=t;
    const objects=new Map();
    const terminal=new TerminalTraffic({sim:{objects:()=>objects,createGuidedTerminal:async()=>{
      if(kind==='refused')throw Error('Création refusée');
      if(kind==='no_telemetry')throw Error('pas de réponse');
      return 5;
    },setTerminalWaypoints:async()=>{},remove:async n=>objects.delete(n)},source:{sampleTerminal:async()=>({
      status:'ok',aircraft:[contact],observedAt:now})},model:()=>kind==='missing_model'?null:{title:'MODEL'},clock:()=>now});
    const input=()=>({user:{...cdg,onGround:true,gs:0,simTime:now,at:now},airport:cdg,end,
      now,enabled:true,maxAi:10,density:100,blocked:kind==='detected'?new Set([contact.flight]):new Set()});
    const read=()=>terminal.diagnostics(user,now)[0];
    await terminal.tick(input());
    assert.equal(read().status,kind==='active'?'awaiting_telemetry':kind);
    assert.equal(read().distanceNm,null);
    if(kind!=='active')continue;
    objects.set(5,{...contact,alt:contact.alt_geom,hdg:end.hdg,onGround:false,at:now});
    assert.equal(read().status,'confirmed');
    assert.ok(read().distanceNm>15);
    await terminal.tick(input());
    now+=9000;
    assert.equal(read().status,'stale');
    objects.delete(5);
    now+=15000;
    await terminal.tick(input());
    assert.equal(read().status,'removed');
  }

  const history=new Diagnostics();
  for(let i=0;i<55;i++)history.record({id:String(i),callsign:'AFR'+i,source:'schedule',status:'refused',at:t+i});
  assert.equal(history.view([],t+60).length,40);
  assert.equal(history.view([],t+60).at(-1).callsign,'AFR15');
  assert.equal(history.view([],t+300060).length,0);
  console.log('Diagnostics trafic : horaire et ADS-B, modèle, refus, absence de télémétrie, position et distance, péremption');
};
main().catch(e=>{console.error(e);process.exitCode=1;});