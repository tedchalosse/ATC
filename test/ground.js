'use strict';
const assert = require('node:assert/strict');
const geo = require('../src/geo');
const { Engine, groundConflict } = require('../src/engine');
const { Controller } = require('../src/controller');
const { parse } = require('../src/simbrief');
const now=100000;
const user={lat:51.47,lon:-0.46,onGround:true,hdg:0,gs:15};
const ai=(brg,m,hdg,gs)=>({...geo.dest(user,brg,m/1852),hdg,gs,onGround:true,at:now});
const crossing=ai(90,85,270,18);
assert(groundConflict({...user,gs:0},crossing,now));
assert(groundConflict(user,ai(45,99,270,15),now));
assert(groundConflict(user,ai(0,125,180,18),now));
assert(!groundConflict(user,ai(90,80,0,15),now));
assert(!groundConflict(user,ai(90,65,90,15),now));
assert(!groundConflict(user,ai(90,50,0,0),now));
assert(groundConflict(user,ai(0,15,0,0),now));
assert(!groundConflict(user,{...crossing,onGround:false},now));
assert(!groundConflict({...user,onGround:false},crossing,now));
assert(!groundConflict(user,crossing,now+6000));
const signals=[];
for(const lang of ['fr','en']){
 const c=new Controller({settings:{lang}});
 c.setPlan(parse({atc:{callsign:'LAT2009'},origin:{icao_code:'EGLL',plan_rwy:'27L'},destination:{icao_code:'LFPG'}}));
 c.on('map',line=>signals.push(line));
 c.giveTaxi();assert.equal(c.currentMap(),null);
 c.phase='cleared';c.givePushback();
 assert.equal(c.currentMap(),'[Instruction] LAT2009, pushback approved');
 c.dep={icao:'EGLL',freqs:[],name:'Heathrow'};c.lastUser=user;c.depRwy={name:'27L'};c.runways=()=>{};
 c.taxiNets.set('EGLL',{toRunway:()=>({points:[user],via:[{twy:'A'},{twy:'LINK 28'},{twy:'B2'},{rwy:'09R'}]})});
 c.giveTaxi();
 assert.equal(c.currentMap(),'[Instruction] LAT2009, taxi to holding point runway 27L, via A, LINK 28, B2, cross runway 09R');
 c.phase='takeoff';assert.equal(c.currentMap(),null);
 c.phase='landed';assert.equal(c.currentMap(),null);
 c.sendMap('taxi to stand B12',[{twy:'D'}]);
 assert.equal(c.currentMap(),'[Instruction] LAT2009, taxi to stand B12, via D');
 c.cancel();assert.equal(c.currentMap(),null);
}
if(process.env.TRACKER_READER){
 const {BeyondAtc}=require(process.env.TRACKER_READER);
 const fs=require('fs'),os=require('os'),path=require('path');
 const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'atc-map-')),'atc-instructions.log');
 const reader=new BeyondAtc(file), got=[];
 reader.on('push',p=>got.push(p.approved));reader.on('taxi',p=>got.push([p.kind,p.rwy,p.via,p.crossings,p.stand]));
 for(const s of signals){fs.appendFileSync(file,s+'\n');reader.poll();}
 const expected=[true,['dep','27L',['A','LINK 28','B2'],['09R'],''],['arr','',['D'],[],'B12']];
 assert.deepEqual(got,[...expected,...expected]);console.log('OK lecture croisée ATC et tracker');
}
(async()=>{
 const removed=[],assigned=[],live=new Map([[11,crossing],[12,crossing],[13,ai(90,75,0,0)]]);
 const e=new Engine({sim:{objects:()=>live,remove:async id=>removed.push(id),setPlan:async id=>assigned.push(id)}});
 const f={id:'one',callsign:'LAT1',lat:true,from:'EGLL'}, f2={...f,id:'two',callsign:'LAT2'};
 e.setFlights([f,f2]);e.state.set(f.id,{objectId:11,planned:true});e.state.set(f2.id,{objectId:13,planned:false});
 e.protectGround({...user,gs:0},now);e.protectGround({...user,gs:0},now);
 await Promise.resolve();assert.deepEqual(removed,[11]);assert.equal(e.state.get(f.id).objectId,null);
 e.where=()=>({ph:'embarquement',pos:user});e.plan=()=>({path:'test'});e.view=()=>[];
 await e.tick(now,user,now);assert.deepEqual(assigned,[]);
 live.set(13,ai(90,160,0,0));await e.tick(now,user,now+1000);assert.deepEqual(assigned,[13]);
 console.log('OK carte FR/EN, trajectoires, filtrage des IA et reprise des départs');
})().catch(err=>{console.error(err);process.exitCode=1;});

const { groundTrack } = require('../src/ground-track');
const behind = ai(180, 77, 0, 30);
assert(groundConflict(user, behind, now), 'rattrapage');
assert(groundConflict(user, ai(0, 78, 0, 0), now), 'avion immobile devant');
assert(!groundConflict(user, ai(90, 75, 0, 15), now), 'roulage parallèle');
assert(!groundConflict(user, ai(180, 90, 180, 10), now), 'trafic divergent');
const back = {...ai(0, 65, 0, 7)};
back.track = groundTrack({...ai(0, 69, 0, 7),at:now-1000}, back);
assert(Math.abs(back.track - 180) < 1);
assert(groundConflict({...user,gs:0}, back, now), 'repoussage vers le pilote');
assert(!groundConflict(user, ai(0, 210, 180, 15), now));
assert(groundConflict(user, ai(0, 210, 180, 15), now, 14));
for (const arrival of [false,true]) {
  let clock=now;
  const c=new Controller({now:()=>clock, settings:{lang:arrival?'fr':'en'}});
  c.setPlan(parse({atc:{callsign:'LAT2009'},origin:{icao_code:'EGLL'},destination:{icao_code:'LFPG'}}));
  c.dep={icao:'EGLL',freqs:[],...user}; c.arr={icao:'LFPG',freqs:[],...user};
  c.station='ground';c.stationAptKey=arrival?'arr':'dep';c.phase=arrival?'parking':'taxi';
  c.runways=()=>{};
  const object={...ai(0, 175, 180, 15),callsign:'AFR100'};
  c.tick(user,[object]);
  assert.match(c.log[0].text,arrival?/maintenez position/:/hold position/);
  assert(c.flags.taxiHold);
  c.onReady();assert.equal(c.station,'ground');
  const stopped={...user,gs:0,parkingBrake:true};
  clock+=2000;c.tick(stopped,[{...object,at:clock}]);
  assert.equal(c.log.length,1);
  clock+=2000;c.tick(stopped,[]);
  clock+=3000;c.tick(stopped,[{...ai(0,80,0,0),callsign:'AFR100',at:clock}]);
  clock+=4000;c.tick(stopped,[]);assert.equal(c.log.length,1);
  clock+=6000;c.tick(stopped,[]);
  assert.equal(c.log.length,2);
  assert.match(c.log[1].text,arrival?/reprenez le roulage/:/continue taxi/);
  assert(!c.flags.taxiHold);
  c.station='tower';c.tick(user,[{...object,at:clock}]);assert(!c.flags.taxiHold);
}
(async()=>{
  let attempts=0;
  const e=new Engine({sim:{objects:()=>new Map([[10,behind]]),remove:async()=>{if(++attempts===1)throw Error('refus');}}});
  e.state.set('test',{objectId:10});
  e.protectGround(user,now);await Promise.resolve();
  assert.equal(e.state.get('test').objectId,10);
  e.protectGround(user,now+1000);await Promise.resolve();
  assert.equal(e.state.get('test').objectId,null);
  console.log('OK rattrapage, repoussage, véhicule arrêté, maintien et reprise FR/EN, nouvelle tentative de retrait');
})().catch(err=>{console.error(err);process.exitCode=1;});
