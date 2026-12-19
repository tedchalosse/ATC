'use strict';
const assert=require('node:assert/strict');
const {summary}=require('../src/traffic-overview');
const now=Date.UTC(2026,11,19,10);
const data=[
  {callsign:'CCA161',source:'adsb-cruise',status:'confirmed',reason:'Position SimConnect',at:now,distanceNm:17.46,targetFl:320,verticalReason:'Descente observée',verticalStatus:'tracking'},
  {callsign:'CCA161',source:'adsb-cruise',status:'refused',reason:'ancienne tentative',at:now-5000},
  {callsign:'AFR126',source:'adsb-terminal',status:'missing_model',at:now-9000,distanceNm:null},
  {callsign:'AFR128',source:'schedule',status:'awaiting_telemetry',at:now-6000},
  {callsign:'LAT444',source:'programme',status:'no_telemetry',at:now-18000},
  {callsign:'LAT555',source:'programme',status:'detected',at:now-1800001},
  {callsign:'N999',source:'plan',status:'visible',at:now}];
const d=summary([data,undefined],{enabled:true,connected:true,models:false,now});
assert.deepEqual(d.totals,{confirmed:1,problem:2,pending:1});
assert.equal(d.nearestNm,17.5);
assert.equal(d.rows.find(x=>x.callsign==='CCA161')?.targetFl,320);
assert(!d.rows.some(x=>x.callsign==='LAT555'||x.callsign==='N999'||x.reason==='ancienne tentative'));
assert.equal(summary([],{now}).nearestNm,null);
console.log('Diagnostic trafic : source, création, télémétrie, niveau, événements anciens et doublons');
