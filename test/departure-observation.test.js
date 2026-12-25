'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),geo=require('../src/geo'),RW=require('../src/runways');
const {DepartureObservation}=require('../src/departure-observation');
const {LiveRunwaySource}=require('../src/live-runway-source');
const base=1_800_000_000_000;
const airport={icao:'LFPG',lat:49.01,lon:2.55,alt:392,runways:[{lat:49.01,lon:2.55,hdg:90,lengthM:3500,widthM:45,primary:'09L',secondary:'27R'}]};
const end=RW.ends(airport.runways)[0];
const ground={...geo.dest(end.threshold,end.hdg,.6),hex:'a10001',flight:'LAT3146',t:'B38M',alt_baro:'ground',gs:70,track:end.hdg,seen_pos:1,rc:50};
const air={...ground,...geo.dest(ground,end.hdg,1.8),alt_baro:1200,alt_geom:1292,gs:160,geom_rate:1000,seen_pos:1};
const climb={...air,...geo.dest(air,end.hdg,2.1),alt_baro:2600,alt_geom:2692,gs:185,geom_rate:1800};
function ingest(x,rows,t,apt=airport){x.ingest(apt,rows,t,t);}
test('literal consecutive ground → airborne climb and continuing points, unique runway corroboration, no predicted position',()=>{
 const x=new DepartureObservation();
 ingest(x,[ground],base);assert.equal(x.view(base).transitions,0);
 ingest(x,[air],base+45000);
 let v=x.view(base+45000);assert.equal(v.transitions,1);assert.equal(v.active,1);assert.equal(v.rows[0].runway,'09L');assert.equal(v.rows[0].points,2);assert.equal(v.rows[0].groundAt,base-1000);assert.equal(v.rows[0].lastAt,base+44000);assert.equal(v.rows[0].alt,Math.round(air.alt_geom));assert.equal(v.rows[0].msfsConfirmed,false);
 ingest(x,[climb],base+90000);v=x.view(base+90000);assert.equal(v.transitions,1);assert.equal(v.rows[0].points,3);assert.equal(v.rows[0].alt,climb.alt_geom);assert.equal(v.rows[0].lastAt,base+89000);
 assert.equal(x.view(base+200000).active,0);assert.equal(x.view(base+200000).rows[0].status,'interrupted');assert.equal(x.view(base+290000).rows.length,0);
});
test('ground→air observation without ground runway alignment stays unknown; ambiguous runway stays unknown',()=>{
 const x=new DepartureObservation(),apron={...ground,...geo.dest(ground,0,.12),gs:0};
 ingest(x,[apron],base);ingest(x,[air],base+45000);assert.equal(x.view(base+45000).transitions,1);assert.equal(x.view(base+45000).rows[0].runway,null);
 const ambiguous={...airport,runways:[airport.runways[0],{...airport.runways[0],primary:'09R',secondary:'27L'}]};
 x.reset();ingest(x,[ground],base,ambiguous);ingest(x,[air],base+45000,ambiguous);assert.equal(x.view(base+45000).rows[0].runway,null);
});
test('reject altered identity, nonclimb/implausible movement, duplicate conflicting echo, missing or old frame, different airport',()=>{
 for(const a of [{...air,hex:'a10002'},{...air,flight:'LAT3147'},{...air,t:'A320'},{...air,geom_rate:-100},{...air,...geo.dest(ground,90,10)},{...air,alt_geom:undefined},{...air,seen_pos:30}]){
  const x=new DepartureObservation();ingest(x,[ground],base);ingest(x,[a],base+45000);assert.equal(x.view(base+45000).transitions,0,JSON.stringify(a));
 }
 const x=new DepartureObservation();ingest(x,[ground],base);ingest(x,[air,{...air,flight:'LAT3147'}],base+45000);assert.equal(x.view(base+45000).transitions,0);
 x.reset();ingest(x,[ground],base);ingest(x,[],base+45000);ingest(x,[air],base+90000);assert.equal(x.view(base+90000).transitions,0);
 x.reset();ingest(x,[ground],base);ingest(x,[air],base+101000);assert.equal(x.view(base+101000).transitions,0);
 x.reset();ingest(x,[ground],base);ingest(x,[air],base);assert.equal(x.view(base).transitions,0);
 x.reset();ingest(x,[ground],base);ingest(x,[air],base+45000,{...airport,icao:'LFPO'});assert.equal(x.view(base+45000).transitions,0);
});
test('interruption never extrapolates, historical or stale SimConnect tracks are never marked live',()=>{
 const x=new DepartureObservation();ingest(x,[ground],base);ingest(x,[air],base+45000);
 const p={...air,type:'B38M',callsign:'LAT3146',onGround:false,alt:air.alt_geom,at:base+45000,source:'adsb'};
 assert.equal(x.view(base+45000,[p]).rows[0].msfsConfirmed,true);
 for(const wrong of [{...p,source:'adsb-history',historical:true},{...p,type:'A320'},{...p,onGround:true},{...p,at:base},{...p,lat:50},{...p,alt:9000}])assert.equal(x.view(base+45000,[wrong]).rows[0].msfsConfirmed,false);
 ingest(x,[],base+90000);const v=x.view(base+90000,[p]);assert.equal(v.active,0);assert.equal(v.rows[0].status,'interrupted');assert.equal(v.rows[0].lastAt,base+44000);assert.equal(v.rows[0].msfsConfirmed,false);
});
test('actual shared-source path consumes one snapshot per cycle, observation survives complementary view without extra HTTP',async()=>{
 let t=base,calls=0;
 const source=new LiveRunwaySource({now:()=>t,fetcher:async()=>{calls++;return new Response(JSON.stringify({now:t,ac:[t===base?ground:air]}),{headers:{'content-type':'application/json'}})}});
 source.setSharedAirport(airport.icao);
 const g=await source.sampleGround(airport);assert.equal(g.aircraft.length,1);await source.sampleTerminal(airport);assert.equal(calls,1);assert.equal(source.diagnostics().departures.transitions,0);
 t+=45000;const next=await source.sampleGround(airport);assert.equal(next.aircraft.length,0);const term=await source.sampleTerminal(airport);assert.equal(term.aircraft.length,0,'low climb not inserted into arrival view');
 const v=source.diagnostics().departures;assert.equal(v.transitions,1);assert.equal(v.rows[0].points,2);assert.equal(calls,2);assert.equal(source.diagnostics().sharedReuses,2);
 source.setSharedAirport(null);assert.equal(source.diagnostics().departures,null);assert.equal(calls,2);
});
