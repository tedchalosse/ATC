'use strict';
const assert=require('node:assert/strict');
const {Controller}=require('../src/controller');
const {RunwayEvidence}=require('../src/live-runway-evidence');
const {parse}=require('../src/simbrief');
const now=Date.UTC(2026,11,19,9,30);
const hnd={icao:'RJTT',lat:35.55,lon:139.78,alt:21,runways:[
  {lat:35.545,lon:139.762,hdg:157,lengthM:3000,widthM:60,primary:'16R',secondary:'34L'},
  {lat:35.553,lon:139.795,hdg:157,lengthM:3360,widthM:60,primary:'16L',secondary:'34R'},
  {lat:35.523,lon:139.790,hdg:49,lengthM:2500,widthM:60,primary:'05',secondary:'23'}
]};
function run({enabled=true,evidence=null,closed='',planDep='05',planArr='34R',wind={dir:40,kt:10},dep=hnd,arr=hnd}={}){
  const c=new Controller({now:()=>now,settings:{followRealRunways:enabled,closed,lang:'fr'},liveRunwayEvidence:evidence});
  c.setPlan(parse({general:{icao_airline:'LFV',flight_number:'1812',initial_altitude:'30000'},
    origin:{icao_code:dep.icao,plan_rwy:planDep,pos_lat:String(dep.lat),pos_long:String(dep.lon)},
    destination:{icao_code:arr.icao,plan_rwy:planArr,pos_lat:String(arr.lat),pos_long:String(arr.lon)},navlog:{fix:[]}}));
  c.setAirports(dep,arr);c.weather=()=>({wind});c.runways();return c;
}
let c=run();
assert.equal(c.depRwy.name,'05');assert.equal(c.arrRwy.name,'34R');
assert.equal(c.explainObservedRunways().arr.source,'simbrief');
assert.equal(c.explainObservedRunways().dep.source,'simbrief');
c=run({enabled:false,wind:{dir:336,kt:14}});
assert.equal(c.depRwy.name,'05');assert.equal(c.arrRwy.name,'34R');
assert.equal(c.explainObservedRunways().arr.source,'simbrief');
c=run({planDep:'5'});assert.equal(c.depRwy.name,'05');
c=run({closed:'34R'});assert.equal(c.arrRwy,null); assert.equal(c.arrivalRunway(),'');
c=run({planArr:'30'});assert.equal(c.arrRwy,null); assert.equal(c.arrivalRunway(),'');
c=run({planDep:'',planArr:''});
assert.equal(c.depRwy,null); assert.equal(c.arrRwy,null);
assert.equal(c.explainObservedRunways().arr.source,'unavailable');
c.giveClearance(); assert.equal(c.clearanceDeparture,null);
assert(c.setRunwayChoice('dep',c.runwayChoiceFlight(),'05').ok);
c.giveClearance(); assert.equal(c.clearanceDeparture.rwy,'05');
c=run({dep:{...hnd,runways:[]},arr:{...hnd,runways:[]}});
assert.equal(c.departureRunway(),'05'); assert.equal(c.arrivalRunway(),'34R');
const evidence=new RunwayEvidence();
evidence.ingest('RJTT',{dep:{'34L':['aaab11','aaab12']},arr:{'34L':['aaab21','aaab22']}},now,now);
c=run({evidence});
assert.equal(c.arrRwy.name,'34L');assert.equal(c.depRwy.name,'34L');
assert.equal(c.explainObservedRunways().arr.source,'observed');
const ambiguous=new RunwayEvidence();
ambiguous.ingest('RJTT',{dep:{'34L':['aaab11']},arr:{'34L':['aaab21','aaab22'],'34R':['aaab31','aaab32']}},now,now);
c=run({evidence:ambiguous});
assert.equal(c.arrRwy.name,'34R');assert.equal(c.depRwy.name,'05');
assert.equal(c.setRunwayChoice('arr',c.runwayChoices().arr.flight,'34L').ok,true);
assert.equal(c.arrRwy.name,'34L');
assert.equal(c.explainObservedRunways().arr.source,'manual');
c=run({evidence});
c.clearanceDeparture={rwy:'34L'};c.flags.arrivalBriefRunway='34L';
evidence.reset();c.runways();
assert.equal(c.depRwy.name,'34L','pas de réassignation après clairance');
assert.equal(c.arrRwy.name,'34L','pas de changement pour une piste parallèle déjà annoncée');
const testOther={...hnd,icao:'TEST',lat:20,lon:4};
c=run({dep:testOther,arr:hnd});assert.equal(c.arrRwy.name,'34R');
console.log('Pistes SimBrief : Haneda 05/34R, données insuffisantes ou ambiguës, choix réel prioritaire, fermeture et verrouillage');
