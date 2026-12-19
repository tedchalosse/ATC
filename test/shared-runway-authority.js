'use strict';
const assert = require('node:assert/strict');
const { Controller } = require('../src/controller');
const { RunwayEvidence } = require('../src/live-runway-evidence');
const { Liaison } = require('../src/liaison');
const { parse } = require('../src/simbrief');

let now = Date.UTC(2026, 11, 19, 9, 30);
const hnd = { icao:'RJTT', lat:35.55, lon:139.78, alt:21, ilsRunways:['34L','34R'], runways:[
  {lat:35.545,lon:139.762,hdg:157,lengthM:3000,widthM:60,primary:'16R',secondary:'34L'},
  {lat:35.553,lon:139.795,hdg:157,lengthM:3360,widthM:60,primary:'16L',secondary:'34R'},
  {lat:35.523,lon:139.790,hdg:49,lengthM:2500,widthM:60,primary:'05',secondary:'23'}
] };
const plan = parse({general:{icao_airline:'LFV',flight_number:'1812',initial_altitude:'30000'},
  params:{time_generated:String(now/1000)}, origin:{icao_code:'RJTT',plan_rwy:'05'},
  destination:{icao_code:'RJTT',plan_rwy:'34R'},navlog:{fix:[]}});
const evidence=new RunwayEvidence();
const c = new Controller({delay:0,now:()=>now,settings:{lang:'fr',followRealRunways:true},liveRunwayEvidence:evidence});
const l = new Liaison({ctl:c,version:'test'});
c.setPlan(plan);
c.setAirports(hnd,hnd);
c.setMetar('RJTT',{wind:{dir:340,kt:6},qnh:1012});
c.runways();
assert.equal(c.runwayAssignment('arr').source,'simbrief');
assert.equal(l.trackerDeparture().arrival,null,'Tracker ne reçoit pas une piste uniquement prévue');
assert.equal(l.etat().arrAtis.rwy,null,'Copilote ne prend pas une piste simplement calculée');
c.giveClearance();
assert.equal(c.departureRunway(),'05');
assert.equal(l.etat().depRwy,'05');
assert.equal(l.trackerDeparture().departure.source,'simbrief');
c.expect=null;
c.phase='cruise'; c.station='center';
assert(c.announceArrival({gs:400,ialt:12000},40));
assert.equal(l.trackerDeparture().arrival.rwy,'34R');
assert.equal(l.etat().arrRwy,'34R');
assert.equal(l.etat().arrAtis.rwy,'34R','le cache ne garde pas une ancienne sélection');
assert.equal(c.runwayAssignment('arr').status,'expected');

c.setSettings({closed:'34R'});
c.runways();
assert.equal(l.trackerDeparture().arrival,null,'une piste fermée ne reste pas offerte au Tracker');
assert.equal(l.etat().arrAtis.rwy,null,'la référence Copilote est retirée immédiatement');
evidence.ingest(hnd.icao,{arr:{'34L':['aaab21','aaab22']}},now,now);
c.runways();
assert.equal(c.arrivalRunway(),'34L');
assert.equal(l.trackerDeparture().arrival,null,'la piste de substitution n’est pas encore annoncée');
assert(c.announceArrival({gs:400,ialt:12000},40));
assert.match(c.lastToUser.text,/34R indisponible.*34L/);
const arr=l.trackerDeparture().arrival;
assert.equal(arr.rwy,'34L'); assert.equal(arr.previous,'34R');
assert.equal(arr.source,'observed'); assert.equal(arr.reason,'runway_unavailable');
assert.equal(l.etat().arrAtis.rwy,'34L');
assert.deepEqual(l.etat().runwayAssignment.arr,arr);
assert.equal(c.runwayAssignment('arr').runway,'34L');

c.setPlan({...plan, generatedAt: plan.generatedAt+60000});
c.setAirports(hnd,hnd);
assert.equal(l.trackerDeparture().arrival,null,'un autre OFP invalide les deux références');
assert.equal(l.etat().arrAtis.rwy,null);
assert.equal(l.etat().depRwy,null);
console.log('Pistes partagées : prévue ≠ annoncée, synchronisation Tracker/Copilote, fermeture et bascule ADS-B sans ancien cache');

{
  const c = new Controller({delay:0,now:()=>now,settings:{lang:'fr'}});
  c.setPlan(plan);
  c.setAirports(hnd,hnd);
  c.runways();
  c.phase='approach'; c.station='approach'; c.stationAptKey='arr';
  c.recordTrackerArrival('34R','approach');
  c.flags.ilsPending=true;
  c.setSettings({closed:'34R'});
  c.tick({lat:35.54,lon:139.79,agl:2400,ialt:2500,onGround:false,gs:150,hdg:340},[]);
  assert.equal(c.flags.ilsPending,false);
  assert.match(c.lastToUser.text,/34R.*indisponible/);
  assert.equal(c.phase,'approach');
  assert.equal(c.arrivalRunway(),'');
}
