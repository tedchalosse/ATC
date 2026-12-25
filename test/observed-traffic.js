'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { supportsTerminalTraffic } = require('../src/terminal-traffic');
const RW = require('../src/runways');
const { observedTraffic } = require('../src/observed-traffic');
const contacts = [
  {callsign:'ZQA1001',source:'airport-sim'},
  {callsign:'AFR001',source:'schedule'},
  {callsign:'LAT001',source:'programme'},
  {callsign:'UNK001'},
  {callsign:'AFR002',source:'adsb'},
  {callsign:'EZY555',source:'adsb-terminal'},
  {callsign:'AFR777',source:'adsb-ground'}
];
assert.deepEqual(observedTraffic(true,contacts,undefined),contacts.slice(-3));
assert.deepEqual(observedTraffic(false,contacts),[]);
const root = path.join(__dirname,'..');
const main = fs.readFileSync(path.join(root,'src/main.js'),'utf8');
assert.doesNotMatch(main,/require\('\.\/(?:engine|airport-traffic|company)'\)|engine\.tick|setFlights\(/);
assert.match(main,/sourceSnapshot:liveRunwaySource\.diagnostics\(visible\)/,'diagnostic partagé diffusé par le véritable état du renderer');
const helpers=main.slice(main.indexOf('function terminalBurstContext('),main.indexOf('// ---------- boucles ----------'));
const loop = helpers+main.slice(main.indexOf('async function trafficLoop()'),main.indexOf('async function refreshLiveRunways()'));
const settings = {traffic:true, airportTraffic:true, others:true, liveCruiseTraffic:true, liveTerminalTraffic:true, liveTerminalNative:true, density:100, radiusNm:100, maxAi:20};
const seen = {};let burstState={active:false,id:null,icao:null};
const flight = {callsign:'LAT123'};
const fixture = icao=>({icao,lat:49,lon:2.55,alt:400,runways:[{lat:49,lon:2.55,hdg:90,lengthM:3500,widthM:45,primary:'09L',secondary:'27R'}]});
const airport = fixture('LFPG');
const end = RW.ends(airport.runways).find(e=>e.name==='27R');
const ctx = {
  ticking:false, quitting:false, settings, sim:{user:{onGround:false},connected:true}, ctl:{plan:flight,arr:airport,arrRwy:end},
  liveRunwaySource:{setSharedAirport(icao){seen.shared=icao;},syncTerminalBurst(icao,key){seen.sync={icao,key};if(burstState.active&&(icao!==burstState.icao||key!==flight))burstState={active:false,id:null,icao:null};},terminalBurstStatus(){return {...burstState};}},
  airports:{LFPG:airport}, geo:{nm:()=>3}, initialSchedules:[contacts[1]], importedSchedules:[contacts[2]],
  RW, playerAdmission:require("../src/history-native").playerAdmission, mergeFlights:(a,b)=>a.concat(b), observedTraffic, supportsTerminalTraffic, supportsGroundAirport:a=>!!a?.icao, canUseCruiseRadio:()=>false,
  cruise:{async tick(x){seen.cruise=x;},count:()=>0,claimed:()=>new Set(),aircraft:()=>contacts},
  terminal:{async tick(x){seen.terminal=x;},count:()=>0,claimed:()=>new Set(),aircraft:()=>[]},
  ground:{async tick(x){seen.ground=x;},count:()=>0,claimed:()=>new Set(),aircraft:()=>[],contacts:new Map()},
  history:{async tick(x){seen.history=x;},count:()=>0,claimed:()=>new Set(),aircraft:()=>[]},
  log(e){throw Error(e);}
};
async function run(){
  await vm.runInNewContext(loop+'; trafficLoop()',ctx);
  assert.equal(seen.cruise.enabled,true);assert.equal(seen.shared,null);
  assert.equal(seen.terminal.enabled,true);
  assert.equal(seen.cruise.scheduled,0);
  assert.equal(seen.terminal.scheduled,0);
  assert.deepEqual(seen.terminal.contacts,contacts.slice(-3),'only observed positions may inform separation');
  assert.equal(seen.terminal.scheduledFlights.length,2,'schedules are passed as origin metadata only');
  ctx.ctl.arr=fixture('LFBO');
  await vm.runInNewContext(loop+'; trafficLoop()',ctx);
  assert.equal(seen.terminal.airport.icao,'LFBO','Toulouse uses observed approach traffic');
  ctx.ctl.arr=fixture('EDDB');
  await vm.runInNewContext(loop+'; trafficLoop()',ctx);
  assert.equal(seen.terminal.airport.icao,'EDDB','approches génériques au départ et à destination');
  assert.equal(seen.terminal.ends.length,2);
  assert.equal(seen.terminal.nativeEnabled,false,'pas d’atterrissage natif hors cas vérifiés');
  ctx.ctl.arr={icao:'LFBD'};
  await vm.runInNewContext(loop+'; trafficLoop()',ctx);
  assert.equal(seen.terminal.airport,null,'scène non confirmée : aucun trafic de remplacement');
  ctx.ctl.arr=airport;
  ctx.sim.user.onGround=true; settings.liveGroundTraffic=true;
  ctx.ground.count=()=>3; ctx.ground.claimed=()=>new Set(['AFR777']);
  ctx.ground.aircraft=()=>[contacts.at(-1)];
  await vm.runInNewContext(loop+'; trafficLoop()',ctx);
  assert.equal(seen.ground.enabled,true); assert.equal(seen.ground.airport.icao,'LFPG');assert.equal(seen.shared,'LFPG');
  ctx.ctl.arr={icao:'LFBD'};
  await vm.runInNewContext(loop+'; trafficLoop()',ctx);
  assert.equal(seen.ground.airport.icao,'LFBD'); assert.equal(seen.terminal.airport,null);assert.equal(seen.shared,null);
  assert.equal(seen.cruise.scheduled,3); assert.ok(seen.terminal.blocked.has('AFR777'));
  // User is in real-time outer approach, above the ground gate and outside 8 NM.
  // Only an explicitly active burst prepares the SAME airport packet; no early ground injection.
  ctx.ctl.arr=airport;ctx.sim.user={lat:49.1,lon:2.55,alt:4544,onGround:false,at:Date.now(),simTime:Date.now()};ctx.geo.nm=()=>13;
  burstState={active:true,id:77,icao:'LFPG'};
  await vm.runInNewContext(loop+'; trafficLoop()',ctx);
  assert.equal(seen.ground.airport,null);assert.equal(seen.shared,'LFPG');assert.equal(seen.terminal.burstSession,77);assert(seen.terminal.burstCurrent());
  ctx.ctl.plan={callsign:'LAT999'};assert(!seen.terminal.burstCurrent());assert.equal(burstState.active,false);
  settings.traffic=false;
  ctx.ctl.arr=airport;
  await vm.runInNewContext(loop+'; trafficLoop()',ctx);
  assert.equal(seen.cruise.enabled,false);assert.equal(seen.shared,null);
  assert.equal(seen.terminal.enabled,false);
  assert.equal(seen.terminal.contacts.length,0);
  console.log('Trafic ADS-B uniquement : circuit principal sans injection fictive, même avec anciens réglages.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
