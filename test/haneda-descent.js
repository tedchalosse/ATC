'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const RW=require('../src/runways');
const descent=require('../src/descent');
const h=require('../src/haneda');
const {parse}=require('../src/simbrief');
const {Controller}=require('../src/controller');
const bearing=geo.bearing(h.points.ARLON,h.points.APOLO);
const threshold=geo.dest(h.points.ARLON,bearing,19.4);
const center=geo.dest(threshold,bearing,3000/geo.M_PER_NM/2);
const apt={icao:'RJTT',name:'Tokyo Haneda',lat:threshold.lat,lon:threshold.lon,alt:21,ilsRunways:['34L'],
  runways:[{...center,hdg:bearing,lengthM:3000,widthM:60,primary:'34L',secondary:'16R'}],freqs:[]};
const nav=(p,ident,altitude_feet=5000)=>({ident,pos_lat:p.lat,pos_long:p.lon,altitude_feet,stage:'DES',via_airway:'XAC1A',is_sid_star:'1'});
function fixture({rwy='34L',proc='',replace={}}={}) {
  const origin=geo.dest(h.points.XAC,240,450);
  const c=new Controller({delay:0,now:()=>now,settings:{lang:'en'}});
  const fixes=h.sequence.map(k=>nav(replace[k]||h.points[k],k));
  const tod=nav(geo.dest(h.points.XAC,240,20),'TOD',35000);
  const plan=parse({origin:{icao_code:'RJBB',pos_lat:origin.lat,pos_long:origin.lon,plan_rwy:'24L'},
    destination:{icao_code:'RJTT',pos_lat:apt.lat,pos_long:apt.lon,plan_rwy:rwy,plan_approach:proc},
    general:{icao_airline:'LFV',flight_number:'1812',initial_altitude:35000},navlog:{fix:[tod,...fixes]}});
  c.setPlan(plan);
  c.setAirports(null,apt);
  c.phase='cruise'; c.station='center'; c.centerHandoff=()=>false;
  c.clearedFt=35000; c.clearedLevel=350;
  c.runways();
  c.respond=fn=>fn();
  return c;
}
let now=500000;
const airborne=(p,ft,hdg=bearing)=>({...p,alt:ft,ialt:ft,agl:ft-21,onGround:false,gs:200,hdg,magHdg:hdg});
const between=(a,b,f)=>geo.along(h.points[a],h.points[b],f);
let c=fixture();
assert.equal(c.plan.star,'XAC1A');
assert.deepEqual(c.descentProfile.restrictions.map(r=>[r.ident,r.min,r.max,r.unit]),[
  ['ANZAC',130,130,'alt'],['WANDA',130,130,'alt'],['WEDGE',80,80,'alt']
]);
function tick(p,ft,hdg){ now+=60000;c.tick(airborne(p,ft,hdg),[]); }
function accept(){
  const q=c.suggestions().find(x=>x.intent==='readback');
  assert(q,JSON.stringify(c.expect));
  c.pilotSays(q.text,'readback');assert.equal(c.expect,null);
}
tick(between('XAC','ANZAC',.1),35000);
assert.equal(c.clearedFt,13000); assert.equal(c.clearedLevel,null);
assert.match(c.lastToUser.text,/cross ANZAC at 13000 ft/i);
assert.doesNotMatch(c.lastToUser.text,/at or below|level 130/i);
accept();
c.phase='approach'; c.station='approach'; c.stationAptKey='arr';
tick(between('TT453','WANDA',.9),13000);
assert.equal(c.clearedFt,13000,'ne pas quitter 13000 avant WANDA');
tick(between('WANDA','WEDGE',.12),13000);
assert.equal(c.clearedFt,8000); assert.match(c.lastToUser.text,/cross WEDGE at 8000 ft/i);
accept();
tick(between('WANDA','WEDGE',.97),8000);
assert.equal(c.clearedFt,8000,'ne pas passer sous 8000 avant WEDGE');
tick(between('WEDGE','ARLON',.10),8000,geo.bearing(h.points.WEDGE,h.points.ARLON));
assert.equal(c.clearedFt,5000);
assert.match(c.lastToUser.text,/descend to 5000 ft, via ARLON, expect ILS Z/i);
assert.equal(c.flags.ilsPending,undefined);
accept();
tick(between('ARLON','APOLO',.25),5000);
assert.match(c.lastToUser.text,/cleared ILS Z approach runway 34L/i);
assert.equal(c.flags.ilsPending,true);
accept(); assert.equal(c.flags.ilsReady,true);
tick(geo.dest(threshold,(bearing+180)%360,10),3300);
assert.equal(c.station,'tower');
const incompatible=fixture({proc:'ILS Y RWY34L'});
assert.equal(h.matchingIls(incompatible.plan,'34L',incompatible.descentProfile),false);
const corrupt=fixture({replace:{WANDA:geo.dest(h.points.WANDA,120,1.5)}});
assert.equal(corrupt.descentProfile.haneda,undefined);
assert.equal(corrupt.descentProfile.restrictions.length,0);
const other=fixture({rwy:'34R'});
assert.equal(other.matchesArrivalProcedure('34R'),false);
assert.equal(other.matchesArrivalProcedure('34L'),true,'OSHIMA 1A est commune aux 34L/34R');
assert.equal(h.matchingIls(other.plan,'34R',other.descentProfile),false);
assert.equal(h.matchingIls(other.plan,'34L',other.descentProfile),true);
assert.equal(descent.directCandidate(c.descentProfile,c.plan,'34L',c.lastUser,13000,[]).reason,'procedure');
assert.equal(h.afterWedge(airborne(between('WEDGE','ARLON',.1),8000,180)),null);
const tooLate=fixture();
tooLate.phase='approach';tooLate.station='approach';tooLate.stationAptKey='arr';tooLate.clearedFt=8000;
tooLate.tick(airborne(between('WEDGE','ARLON',.85),8000,geo.bearing(h.points.WEDGE,h.points.ARLON)),[]);
assert.equal(tooLate.clearedFt,8000,'pas de clairance improvisée trop tard');
assert.notEqual(tooLate.flags.ilsPending,true);
console.log('Haneda : contraintes exactes en ft, 13 000 → 8 000 → 5 000, ILS Z uniquement dans le bon couloir');

{
  const c = fixture();
  c.phase='approach'; c.station='approach'; c.stationAptKey='arr';
  c.flags.missed = {stage:'rejoin', left:true, started:now-60000, startAlt:200, sampleAt:now-2000};
  c.flags.goAroundAt=now-60000;
  c.clearedFt = null;
  let p = between('ARLON','APOLO',.25);
  c.tick({...airborne(p,8000),at:now+=2000},[]);
  assert.equal(c.clearedFt,null,'en remise de gaz, ne réutilise pas l’ancienne descente');
  assert.equal(c.flags.missed.stage,'rejoin');
  c.tick({...airborne(p,5000),at:now+=2000},[]);
  assert.equal(c.flags.missed,undefined,'une nouvelle approche devient possible seulement sur l’axe à 5000');
  c.tick({...airborne(p,5000),at:now+=2000},[]);
  assert.match(c.lastToUser.text,/cleared ILS Z approach runway 34L/i);
}
