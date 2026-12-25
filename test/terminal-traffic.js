'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const RW=require('../src/runways');
const {LiveRunwaySource}=require('../src/live-runway-source');
const {TerminalTraffic,candidate}=require('../src/terminal-traffic');
const airport={icao:'LFPG',lat:49.01,lon:2.55,alt:392,runways:[
  {lat:49.0255,lon:2.5570,hdg:86,lengthM:4200,widthM:45,primary:'08L',secondary:'26R'},
  {lat:48.9960,lon:2.5610,hdg:86,lengthM:4200,widthM:45,primary:'09R',secondary:'27L'}
]};
const get=name=>RW.ends(airport.runways).find(r=>r.name===name);
const end=get('26R'), parallel=get('27L');
const at=(r,n)=>geo.dest(r.threshold,(r.hdg+180)%360,n);
let now=Date.UTC(2026,11,18,22,57,30);
const contact={...at(end,17),hex:'393abc',flight:'AFR124',t:'A320',alt_geom:airport.alt+17*320,alt_baro:6000,gs:190,
  track:end.hdg,seen_pos:1,geom_rate:-1000};
assert(candidate(contact,now,now,airport,end));
assert(!candidate({...contact,...at(parallel,17)},now,now,airport,end));
assert(!candidate({...contact,...at(end,4)},now,now,airport,end));
assert(candidate({...contact,...at(end,11.4),alt_geom:airport.alt+11.4*320,alt_baro:airport.alt+11.4*320},now,now,airport,end),'approche encore récupérable après 13 NM');
assert(!candidate({...contact,alt_geom:undefined},now,now,airport,end));
assert(!candidate(contact,now-30000,now,airport,end));
assert(!candidate({...contact,geom_rate:300},now,now,airport,end));
(async()=>{
  const urls=[];
  const data=[contact,{...contact,hex:'393def',flight:'AFR2',dbFlags:8}];
  const source=new LiveRunwaySource({now:()=>now,fetcher:async url=>{
    urls.push(url);return new Response(JSON.stringify({ac:data,now}),{headers:{'content-type':'application/json'}});
  }});
  const initialized=await source.sampleTerminal(airport);
  assert(initialized.status==='ok'&&initialized.aircraft.length===1&&initialized.aircraft[0].flight==='AFR124');
  assert.match(urls[0],/29$/);
  assert.equal((await source.sample(airport)).status,'cooldown');
  now+=2000;
  assert.equal((await source.sample(airport)).status,'ok');
  assert.equal(source.count,2,'les deux usages partagent le quota');
  assert.equal((await source.sampleTerminal(airport)).status,'cooldown');
  let sampleCount=0, spawnCount=0;
  const objects=new Map(), events=[];
  const sim={objects:()=>objects,createGuidedTerminal:async(_,c)=>{
    spawnCount++; events.push('create');return 5;
  },setTerminalWaypoints:async(id,r)=>{
    assert.equal(id,5);assert(r.every(p=>p.alt>=2300&&p.kt>=150));
    assert(r.every(p=>geo.nm(p,end.threshold)>=4.99));events.push('route');
  },remove:async id=>{events.push('remove');objects.delete(id);}};
  const terminal=new TerminalTraffic({sim,source:{sampleTerminal:async()=>{sampleCount++;return {status:'ok',aircraft:[contact],observedAt:now};}},
    model:()=>({title:'FSLTL'}),clock:()=>now});
  const input=(extra={})=>({user:{...airport,at:now,simTime:now,onGround:true,gs:0},airport,end,enabled:true,
    now,maxAi:20,density:100,contacts:[],...extra});
  await terminal.tick(input({enabled:false}));assert.equal(sampleCount,0);
  await terminal.tick(input({blocked:new Set([contact.flight])}));assert.equal(spawnCount,0);assert.equal(terminal.sampleStats.received,1);assert.equal(terminal.sampleStats.eligible,1);assert.equal(terminal.sampleStats.admission.identity,1);assert.equal(terminal.sampleStats.capacity,2);
  now+=90001;
  await terminal.tick(input({scheduled:20}));assert.equal(spawnCount,0);
  await terminal.tick(input());assert.deepEqual(events,['create','route']);
  assert.equal(terminal.observed,1);assert.equal(terminal.aircraft(now).length,0,'pas de trafic affirmé avant télémétrie');
  objects.set(5,{...contact,alt:contact.alt_geom,hdg:end.hdg,onGround:false,at:now});
  assert.equal(terminal.aircraft(now)[0]?.source,'adsb-terminal');
  assert.equal(terminal.rows(now)[0]?.to,'LFPG');
  objects.set(5,{...objects.get(5),...at(end,6)});
  await terminal.tick(input());assert.equal(terminal.aircraft(now).length,1,'suivi extérieur conservé à 6 NM');
  objects.set(5,{...objects.get(5),...at(end,5.4)});
  await terminal.tick(input());assert.deepEqual(events,['create','route','remove']);
  assert.equal(terminal.aircraft(now).length,0);
  // Arrivée extérieure Toulouse : même validation ADS-B, jamais de plan natif CDG.
  const lfbo={icao:'LFBO',lat:43.63,lon:1.36,alt:499,runways:[
    {lat:43.634,lon:1.363,hdg:145,lengthM:3500,widthM:45,primary:'14L',secondary:'32R'}
  ]};
  const e=RW.ends(lfbo.runways).find(r=>r.name==='32R');
  const actual={...contact,...at(e,17),flight:'AFR726',track:e.hdg,alt_geom:lfbo.alt+17*320};
  let lfboCreates=0, raw=[];
  const tls=new TerminalTraffic({
    sim:{objects:()=>new Map(),createGuidedTerminal:async(_,c)=>{assert.equal(c.to,'LFBO');lfboCreates++;return 6;},
      setTerminalWaypoints:async()=>{},remove:async()=>{}},
    source:{sampleTerminal:async a=>{assert.equal(a.icao,'LFBO');return {status:'ok',aircraft:raw,observedAt:now};}},
    clock:()=>now,model:()=>({title:'FSLTL'}),nativePlan:()=>{throw new Error('CDG only');}
  });
  const tlsInput=()=>input({airport:lfbo,end:e,user:{...lfbo,at:now,simTime:now,onGround:true,gs:0},nativeEnabled:true});
  await tls.tick(tlsInput());assert.equal(lfboCreates,0,'no observation, no injection');
  now+=90001;raw=[actual];
  await tls.tick(tlsInput());assert.equal(lfboCreates,1);
  console.log('Trafic ADS-B CDG : filtrage piste, limite courte finale, budget partagé, dédoublonnage et télémétrie SimConnect simulée OK');
})().catch(e=>{console.error(e);process.exitCode=1;});
