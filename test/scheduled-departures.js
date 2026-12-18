'use strict';
const assert=require('node:assert/strict');
const {Engine}=require('../src/engine');
const {Models}=require('../src/fsltl');
const {importCsv,flightsForSim}=require('../src/real-schedule');
const {flightKey,claimForms}=require('../src/flight-identity');
const M=60000, t=Date.parse('2026-12-18T21:40:00Z');
const cdg={icao:'LFPG',lat:49.01,lon:2.55,alt:392};
const apt={icao:'LFLL',lat:45.73,lon:5.09,alt:821};
const user={...cdg,lat:49.06,onGround:true};
const flight={id:'real1',source:'schedule',callsign:'AFR1534',airline:'AFR',from:'LFPG',to:'LFLL',dep:t+14*M,arr:t+80*M,type:'A320'};
const models=new Models([{prefix:'AFR',type:'A320',models:['AIRFRANCE']},{prefix:'BAW',type:'A20N',models:['BRITISH']},{prefix:'',type:'A320',models:['GENERIC']}]);
const ops=[], positions=new Map(), extra=new Set();
let next=1;
const sim={objects:()=>positions,
  createParked:async (title,cs,icao)=>{ const id=next++;positions.set(id,{...cdg,onGround:true,gs:0,at:t});ops.push(['park',cs,icao,title,id]);return id; },
  createEnroute:async (title,cs)=>{const id=next++;ops.push(['air',cs,id]);return id;},
  setPlan:async (id,plan)=>ops.push(['plan',id,plan]),
  remove:async id=>{positions.delete(id);ops.push(['remove',id]);}};
const eng=new Engine({sim,models,airports:{LFPG:cdg,LFLL:apt},settings:{density:100,maxAi:1},plans:()=>({path:'test-plan'}),extraClaimed:()=>extra});

(async()=>{
  assert.equal(flightKey(' AF1534 '),'AFR1534');
  assert.deepEqual(claimForms('AF1534'),['AFR1534','AF1534']);
  assert.notEqual(flightKey('AF1534G'),flightKey('AF1534'));
  const scheduled=importCsv('callsign,origin,destination,departure_utc,arrival_utc,aircraft_type\nAFR1534,LFPG,LFLL,2026-12-18T21:54:00Z,2026-12-18T23:00:00Z,A320');
  assert.equal(scheduled[0].source,'schedule');
  assert.deepEqual(flightsForSim([],scheduled,t,' AF1534 '),[]);
  const oldImport={...scheduled[0],source:undefined};
  assert.equal(flightsForSim([],[oldImport],t,'')[0].source,'schedule','horaires déjà importés compatibles');
  const early={...flight,id:'early',dep:t-50*M,arr:t-1};
  assert.equal(flightsForSim([],[early,flight],t,'')[0].id,'real1');
  assert.equal(flightsForSim([],[early,flight],t,'',new Set(['early']))[0].id,'early');

  const foreignOnly=new Models([{prefix:'BAW',type:'A320',models:['BRITISH']}]);
  assert.equal(foreignOnly.pick('AFR','A320','AFR1534',null,{allowForeign:false}),null);
  assert.equal(foreignOnly.pick('AFR','A320','AFR1534',null).title,'BRITISH','fallback historique hors horaire réel');
  assert.equal(models.pick('ZZZ','A320','ZZZ1',null,{allowForeign:false}).title,'GENERIC');

  eng.setFlights([flight]);
  extra.add('AF1534');
  await eng.tick(t,user,t);
  assert.equal(ops.length,0,'jamais un second avion sous alias horaire');
  extra.clear();
  const synthetic={...flight,id:'fiction',source:'airport-sim',airportRole:'stand',callsign:'AFR9090',expires:t+40*M};
  eng.setSettings({airportTraffic:true});
  eng.setFlights([synthetic, flight]);
  await eng.tick(t,user,t);
  const objectId=ops[0][4];
  assert.deepEqual(ops[0].slice(0,4),['park','AFR1534','LFPG','AIRFRANCE']);
  assert.deepEqual([...eng.liveClaims()],['AFR1534','AF1534']);
  await eng.tick(t+8*M,user,t+8000);
  assert.deepEqual(ops[1],['plan',objectId,'test-plan']);

  const at=t+16000, airborne={...cdg,lon:2.9,onGround:false,gs:220,alt:5300,at};
  positions.set(objectId,airborne);
  const obs={status:'ok',observedAt:at,aircraft:[{flight:'AFR1534',lat:airborne.lat,lon:airborne.lon,alt_geom:5400,seen_pos:1}]};
  eng.reconcileLive({...obs,aircraft:[obs.aircraft[0],{...obs.aircraft[0],flight:'AF1534'}]},at);
  assert.equal(eng.view(t+14*M,user,at).find(r=>r.id===flight.id).matchedLive,false);
  eng.reconcileLive(obs,at+50000);
  assert.equal(eng.view(t+14*M,user,at).find(r=>r.id===flight.id).matchedLive,false);
  eng.reconcileLive(obs,at);
  let rows=eng.view(t+14*M,user,at);
  assert.equal(rows.find(r=>r.id===flight.id).matchedLive,true);
  assert.match(rows.find(r=>r.id===flight.id).status,/ADS-B concordant/);
  assert.equal(eng.aircraft()[0].objectId,objectId,'conserve le même avion parti du poste');
  assert.equal(ops.length,2,'pas de téléportation ni de deuxième avion');
  assert.equal(eng.view(t+16*M,user,at+120001).find(r=>r.id===flight.id).matchedLive,false);

  for(let i=0;i<6;i++) eng.observeWorkload(4500);
  assert.equal(eng.workload.level,0,'la réduction est opt-in');
  eng.setSettings({lowMemory:true});
  for(let i=0;i<6;i++) eng.observeWorkload(4500);
  assert.equal(eng.workload.level,2);
  for(let i=0;i<12;i++) eng.observeWorkload(500);
  assert.equal(eng.workload.level,0);
  // En charge soutenue, retire au plus un objet lointain, sans toucher un avion local.
  const adaptOps=[], adaptPositions=new Map();
  const adaptiveSim={objects:()=>adaptPositions,remove:async id=>{adaptOps.push(id);adaptPositions.delete(id);}};
  const limited=new Engine({sim:adaptiveSim,models,airports:{LFPG:cdg,LFLL:apt},
    settings:{density:100,maxAi:2,lowMemory:true}});
  const far={...flight,id:'far',callsign:'AFR1535'};
  limited.setFlights([flight,far]);
  for(let i=0;i<6;i++) limited.observeWorkload(4500);
  limited.state.set(flight.id,{objectId:200,flight,planned:true});
  limited.state.set(far.id,{objectId:201,flight:far,planned:true});
  adaptPositions.set(200,{...cdg,alt:395,gs:0,onGround:true});
  adaptPositions.set(201,{...user,lat:48.2,alt:24000,gs:420,onGround:false});
  await limited.tick(t,user,t);
  assert.deepEqual(adaptOps,[201]);
  assert.equal(limited.state.get(far.id).noRetryUntil,t+120000);
  assert.equal(limited.aircraft()[0].objectId,200);
  console.log('Horaires CDG : priorité porte/départ, alias, ADS-B corrélé, livrée stricte et charge mesurée OK');
})().catch(err=>{console.error(err);process.exitCode=1;});
