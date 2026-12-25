'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const RW=require('../src/runways');
const {GroundTraffic,groundCandidate}=require('../src/ground-traffic');
const {LiveRunwaySource}=require('../src/live-runway-source');
const {observedTraffic}=require('../src/observed-traffic');
const {nearby}=require('../src/traffic-radio');
const apt={icao:'LFPG',lat:49.01,lon:2.55,alt:392,runways:[
  {lat:49.0255,lon:2.557,hdg:86,lengthM:4200,widthM:45,primary:'09L',secondary:'27R'}
]};
const p=geo.dest(apt,180,0.6), moved=geo.dest(p,90,0.13);
const geom={paths:[{a:p,b:moved}],stands:[{...p,radius:36}]};
let now=Date.now();
const contact={...p,flight:'AFR123',hex:'abcdef',t:'A320',alt_baro:'ground',gs:0,track:90,seen_pos:1,rc:186};
const invalids=[
  {...contact,alt_baro:400}, {...contact,flight:''}, {...contact,t:undefined}, {...contact,gs:80},
  {...contact,seen_pos:30}, {...contact,rc:500}, {...contact,...apt.runways[0]}, {...contact,...geo.dest(apt,180,2)}
];
assert.ok(groundCandidate(contact,now,now,apt,geom),'NIC8 rc 186 m accepté');
let rejection; assert.equal(groundCandidate({...contact,rc:500},now,now,apt,geom,why=>rejection=why),null);assert.equal(rejection,'precision');
assert.ok(groundCandidate({...contact,track:undefined,true_heading:92},now,now,apt,geom));
for(const a of invalids)assert.equal(groundCandidate(a,now,now,apt,geom),null,JSON.stringify(a));
assert.equal(groundCandidate(contact,now-30000,now,apt,geom),null);
assert.equal(groundCandidate(contact,now,now,apt,null),null);
assert.equal(groundCandidate(contact,now,now,{...apt,icao:'LFBO'},geom).airport,'LFBO');
assert.equal(groundCandidate(contact,now,now,{...apt,icao:'SPZO',alt:10860},geom).alt,10860);
assert.equal(groundCandidate(contact,now,now,{...apt,icao:'XX',runways:[]},geom),null);
async function run(){
  const raw={now:now/1000,ac:[contact,{...contact,hex:'aabbcc',alt_baro:5200},{...contact,hex:'aaabbb',dbFlags:1},{...contact,hex:'aaaccc',true_heading:100}]};
  const source=new LiveRunwaySource({now:()=>now,fetcher:async(url)=>{assert.match(url,/\/5$/);return new Response(JSON.stringify({...raw,now:now/1000}),{headers:{'content-type':'application/json'}});}});
  const sample=await source.sampleGround(apt);
  assert.equal(sample.status,'ok');assert.equal(sample.aircraft.length,2);assert.equal(sample.groundReceived,3);
  assert.equal(sample.aircraft[1].true_heading,100);
  assert.equal((await source.sampleGround(apt)).status,'cooldown');
  const obj=new Map(),creates=[],removed=[];
  const sim={objects:()=>obj,async createGroundObserved(title,c){creates.push(c);return creates.length;},
    async remove(id){removed.push(id);obj.delete(id);}};
  let rows=[contact,contact,{...contact,flight:'LAT999',hex:'aaabbb'},{...contact,flight:'AFR555',hex:'aaaabc',t:'B777'}];
  let isCurrent=true;
  const engine=new GroundTraffic({sim,source:{sampleGround:async()=>({status:'ok',aircraft:rows,observedAt:now})},
    model:c=>c.type==='A320'?{title:'A320 AFR',type:'A320'}:null,clock:()=>now});
  const tick=()=>engine.tick({user:{...apt,onGround:true,at:now,simTime:now},airport:apt,
    enabled:true,now,geometry:()=>geom,maxAi:10,blocked:new Set(['LAT999']),isCurrent:()=>isCurrent});
  await tick();
  assert.equal(creates.length,1);assert.equal(engine.aircraft().length,0);assert.equal(engine.sampleStats.received,4);assert.equal(engine.sampleStats.admission.created,1);assert.equal(engine.sampleStats.admission.identity,1);assert.equal(engine.sampleStats.admission.traffic,1);assert.equal(engine.sampleStats.units,1);assert.equal(engine.sampleStats.confirmed,0);assert.equal(engine.sampleStats.sceneStands,1);
  const closeUser=geo.dest(p,180,0.12);
  await engine.tick({user:{...closeUser,onGround:true,at:now,simTime:now},airport:apt,enabled:true,now,geometry:()=>geom,maxAi:10});
  assert.equal(creates.length,1);assert.equal(engine.aircraft().length,0);assert.deepEqual(removed,[1]);
  // Rejoue l’observation à distance avant le scénario de déplacement.
  await tick();assert.equal(creates.length,1,'no immediate re-spawn after removal');
  now+=120001;await tick();assert.equal(creates.length,2);
  removed.length=0;
  assert.equal(engine.diagnostics(apt,now).find(x=>x.callsign==='AFR123').status,'awaiting_telemetry');
  obj.set(2,{...p,at:now,onGround:true,gs:0,alt:392});
  assert.equal(engine.aircraft().length,1);assert.equal(engine.rows()[0].source,'adsb-ground');
  assert.equal(observedTraffic(true,engine.aircraft()).length,1);
  assert.equal(nearby({station:'ground',aircraft:engine.aircraft(),aptFor:()=>apt},apt,now).length,0,'pas d’échange radio inventé');
  now+=46000;
  rows=[{...contact,...moved,gs:18}];
  await tick();
  assert.deepEqual(removed,[2]);assert.equal(creates.length,2,'no immediate teleport to moved observation');
  now+=120001;await tick();assert.equal(creates.length,3);
  assert.equal(geo.nm(creates[2],moved),0);
  assert.equal(engine.aircraft().length,0,'nouvelle position non confirmée');
  obj.set(3,{...moved,at:now,onGround:true,gs:0,alt:392});
  assert.match(engine.rows()[0].status,/roulage observé/);
  now+=66000;rows=[];
  await tick();
  assert.deepEqual(removed,[2,3]);assert.equal(engine.aircraft().length,0);
  now+=46000; rows=[contact];isCurrent=false;
  await tick();assert.equal(creates.length,3);
  isCurrent=true;now+=120001;
  rows=[contact];await tick();assert.equal(engine.airportIcao,'LFPG');
  const formerId=creates.length;obj.set(formerId,{...p,at:now,onGround:true,gs:0,alt:392});
  assert.equal(engine.aircraft()[0].airport,'LFPG');
  const b={...apt,icao:'LFBO'};
  // Simule un changement d’aéroport et vérifie que l’ancien objet et ses données disparaissent.
  await engine.tick({user:{...b,onGround:true,at:now,simTime:now},airport:b,
    enabled:true,now,geometry:()=>geom,maxAi:10,isCurrent:()=>true});
  assert.equal(engine.airportIcao,'LFBO');assert.ok(removed.includes(formerId));
  assert.equal(engine.aircraft().length,0);
  const nextId=creates.length;assert.equal(creates.at(-1).airport,'LFBO');
  obj.set(nextId,{...p,at:now,onGround:true,gs:0,alt:392});
  assert.equal(engine.aircraft()[0].airport,'LFBO');assert.equal(engine.rows()[0].to,'LFBO');
  assert.equal(engine.sampleStats.airport,'LFBO');
  assert.equal((await source.sampleGround({...apt,icao:'RJTT'})).status,'ok');
  console.log('Sol ADS-B multi-aéroports : source, positions, télémétrie, déplacement observé, expiration et exclusion du trafic fictif OK');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
