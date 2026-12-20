'use strict';
const assert=require('node:assert/strict');
const {Liaison}=require('../src/liaison');
const a={lat:49.01,lon:2.55},b={lat:49.011,lon:2.551},c={lat:49.012,lon:2.552};
const ctl={plan:{callsign:'LAT5403',origin:{icao:'LFPG'},dest:{icao:'EDDB'},generatedAt:123},
  dep:{icao:'LFPG',runways:[]},phase:'taxi',taxiRunway:'26R',depRwy:{name:'26R',threshold:c},
  lastUser:{...a,at:Date.now(),onGround:true},taxiRoute:{source:'msfs',holdingConfirmed:true,
  scenePoints:[a,b,c],sceneNames:['G4','G'],via:[{twy:'G4'},{twy:'G'}]},
  taxiNet:()=>({mapGeometry:()=>({paths:[{a,b,name:'G4'},{a:b,b:c,name:'G'}]})})};
const l=new Liaison({ctl});
const packet=l.trackerTaxiDeparture();assert.equal(packet.rwy,'26R');assert.deepEqual(packet.points,[a,b,c]);
assert.equal(packet.ways.length,2);assert.equal(packet.generatedAt,123);
ctl.taxiRoute.holdingConfirmed=false;const indicative=l.trackerTaxiDeparture();assert.equal(indicative.holdingConfirmed,false);assert.deepEqual(indicative.points,[a,b,c]);
ctl.taxiRoute.holdingConfirmed=undefined;assert.equal(l.trackerTaxiDeparture(),null);
ctl.taxiRoute.holdingConfirmed=true;ctl.phase='parking';assert.equal(l.trackerTaxiDeparture(),null);
ctl.phase='taxi';ctl.lastUser.at-=5000;assert.equal(l.trackerTaxiDeparture(),null);
ctl.lastUser.at=Date.now();ctl.depRwy.name='27R';assert.equal(l.trackerTaxiDeparture(),null);
console.log('Route départ de scène MSFS, OFP, piste en service et fraîcheur vérifiés.');
