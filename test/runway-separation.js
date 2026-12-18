'use strict';
const assert = require('node:assert/strict');
const geo = require('../src/geo');
const RW = require('../src/runways');
const {Controller} = require('../src/controller');
const {Engine} = require('../src/engine');
const simbrief = require('../src/simbrief');

const CDG = {icao:'LFPG',name:'Paris Charles de Gaulle',lat:49.01,lon:2.55,alt:392,
  runways:[
    {lat:49.0255,lon:2.5570,hdg:86,lengthM:4200,widthM:45,primary:'08L',secondary:'26R'},
    {lat:48.9960,lon:2.5610,hdg:86,lengthM:4200,widthM:45,primary:'09R',secondary:'27L'}
  ],freqs:[{type:'tower',mhz:119.25,name:'DE GAULLE TOUR'}]};
const LYS = {icao:'LFLL',name:'Lyon',lat:45.73,lon:5.09,alt:821,runways:[]};
const plan = simbrief.parse({
  general:{icao_airline:'LAT',flight_number:'026',initial_altitude:'35000'},
  atc:{callsign:'LAT026'},
  origin:{icao_code:'LFPG',plan_rwy:'26R',pos_lat:'49.01',pos_long:'2.55'},
  destination:{icao_code:'LFLL',pos_lat:'45.73',pos_long:'5.09'}, navlog:{fix:[]}
});

function rig(lang='fr') {
  let now=Date.UTC(2026,11,18,22,50);
  const c=new Controller({delay:0,now:()=>now,settings:{lang,hearOthers:false}});
  const tx=[], holds=[];
  c.on('tx',m=>{ if (m.kind==='atc') tx.push(m.text); });
  c.on('hold',m=>holds.push(m));
  c.setPlan(plan);
  c.setAirports(CDG,LYS);
  c.phase='holding'; c.station='tower'; c.stationAptKey='dep';
  const [e,sibling]=['26R','27L'].map(n=>RW.ends(CDG.runways).find(r=>r.name===n));
  const user={...geo.dest(e.threshold,(e.hdg+90)%360,0.07),wind:{dir:260,kt:10},onGround:true,ialt:392,alt:392,agl:0,gs:0};
  const link=new Map();
  const engine=new Engine({sim:{objects:()=>link},airports:{LFPG:CDG,LFLL:LYS}});
  // Utilise le même passage état SimConnect -> Engine.aircraft() -> Controller.tick() qu'en production.
  engine.setFlights([{id:'test-inbound',callsign:'AFR1534',from:'LFLL',to:'LFPG'}]);
  engine.state.set('test-inbound',{objectId:33});
  const contact=(axis,along,alt,onGround,cross=0,offset=0)=>{
    let p=geo.dest(axis.threshold,along<0 ? (axis.hdg+180)%360 : axis.hdg,Math.abs(along));
    p=geo.dest(p,(axis.hdg+90)%360,cross);
    return {...p,onGround,alt,hdg:axis.hdg,gs:onGround?45:140,at:now+offset};
  };
  const tick=(advance,obj)=>{
    now+=advance;
    if (obj) link.set(33,obj); else link.delete(33);
    c.tick(user,engine.aircraft());
  };
  const radio=async (intent,text)=>{
    c.pilotSays(text,intent);
    await new Promise(resolve=>setTimeout(resolve,10));
  };
  const ready=()=>radio('ready',lang==='fr'?'De Gaulle Tour, Tricolore 026, prêt au départ piste 26 droite':'De Gaulle Tower, Tricolore 026, ready for departure runway 26 right');
  const read=()=>radio('readback',c.readbackText());
  return {c,e,sibling,contact,tick,tx,holds,ready,read};
}

async function run(){
  const {c,e,sibling,contact,tick,tx,holds,ready,read}=rig();
  tick(0,contact(e,-2.5,CDG.alt+700,false));
  await ready();
  assert.match(tx.at(-1),/maintenez avant piste 26R, trafic en finale/i);
  await read();
  tick(2000,contact(e,0.01,CDG.alt+27,false));
  assert.equal(c.phase,'holding','arrondi au-delà du seuil');
  tick(2000);
  assert.equal(c.phase,'holding','un échantillon perdu ne libère pas');
  tick(1000,contact(e,0.20,CDG.alt,true,0.15,-10000));
  assert.equal(c.phase,'holding','une ancienne position ne confirme pas le dégagement');
  tick(1000,contact(e,0.30,CDG.alt,true));
  assert.equal(c.phase,'holding','roulage d’atterrissage encore sur la piste');
  tick(1000,contact(e,0.32,CDG.alt,true,0.08));
  assert.equal(c.phase,'takeoff');
  assert.match(tx.at(-1),/26R, autorisé décollage/);
  assert.equal(tx.filter(m=>m.includes('autorisé décollage')).length,1);
  assert.deepEqual(holds,[{icao:'LFPG',ms:180000}]);

  const parallel=rig();
  parallel.tick(0,parallel.contact(sibling,-1.7,CDG.alt+500,false));
  await parallel.ready();
  assert.equal(parallel.c.phase,'takeoff','une finale vers la piste parallèle ne bloque pas la 26R');

  const lost=rig('en');
  lost.tick(0,lost.contact(lost.e,-2.5,CDG.alt+700,false));
  await lost.ready(); await lost.read();
  lost.tick(21000);
  assert.equal(lost.c.phase,'holding');
  assert.equal(lost.c.flags.waitTakeoff,false);
  assert.match(lost.tx.at(-1),/traffic contact lost, report ready for departure again/);
  await lost.read();
  lost.tick(2000);
  assert.equal(lost.c.phase,'holding','pas d’autorisation automatique après perte durable du contact');
  await lost.ready();
  assert.equal(lost.c.phase,'takeoff');
  assert.match(lost.tx.at(-1),/runway 26R, cleared for takeoff/);
  console.log('LFPG : contrôle Tour, trafic injecté, arrondi, perte de contact, dégagement, piste parallèle et nouveau prêt à la radio (FR/EN) OK');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
