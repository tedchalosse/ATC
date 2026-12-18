'use strict';
const assert = require('node:assert/strict');
const geo = require('../src/geo');
const RW = require('../src/runways');
const { Controller } = require('../src/controller');
const { ilsProfile } = require('../src/approach');
const lfbo = {icao:'LFBO',name:'Toulouse',lat:43.63,lon:1.37,alt:499,ilsRunways:['32R'],
  runways:[{lat:43.64,lon:1.365,hdg:321,lengthM:3500,primary:'32R',secondary:'14L'}],freqs:[]};
function fixture({icao='LFBO', elevation=499, todNm=null, track=315, arrivalRunway='32R', plannedRunway='32R'}={}) {
  const arr = {...lfbo,icao,alt:elevation};
  const pos=(nm,alt=19000)=>( {...geo.dest(arr,track,nm),ialt:alt,agl:alt-elevation,onGround:false,gs:420,hdg:(track+180)%360});
  const origin={...pos(115),icao:'LFBD',name:'Bordeaux'};
  const fixes=todNm==null?[]:[{...pos(todNm),ident:'TOD',alt:19000,stage:'DES'}];
  let now=240000;
  const c=new Controller({delay:0,now:()=>now,settings:{lang:'fr'}});
  c.setPlan({origin,dest:{...arr,runway:plannedRunway},callsign:'LAT5345',fixes,steps:[],initialFl:190});
  c.setAirports(origin,arr);
  c.phase='cruise'; c.station='center'; c.clearedFt=19000; c.clearedLevel=190;
  c.centerHandoff=()=>false;
  c.runways=()=>{};
  c.arrRwy=RW.ends(arr.runways).find(r=>r.name===arrivalRunway);
  const out=[]; c.on('tx',m=>{if(m.kind==='atc')out.push(m.text);});
  return {c,arr,out,pos,advance:()=>{now+=90000;c.expect=null;}};
}
{
  const {c,out,pos,advance}=fixture({plannedRunway:'32L'});
  c.tick(pos(88),[]);
  assert.equal(c.clearedFt,19000,'reste en croisière avant la fenêtre');
  c.tick(pos(56),[]);
  assert.equal(c.clearedFt,15000,'premier niveau automatique sans T/D ni données de STAR');
  assert.match(out.at(-1),/descendez.*niveau 150/);
  advance(); c.tick(pos(40,15000),[]);
  assert.equal(c.station,'approach');
  advance(); c.onCheckin(); advance();
  c.tick(pos(35,15000),[]);
  assert.equal(c.clearedFt,11000);
  advance(); c.tick(pos(31,11000),[]);
  assert.equal(c.clearedFt,10000);
  const final=(d,a)=>({...pos(d,a),...geo.dest(c.arrRwy.threshold,141,d),hdg:321});
  advance(); c.tick(final(33,10000),[]);
  assert.equal(c.clearedFt,3000,'transition vers la finale seulement dans le bon couloir');
  assert.match(out.at(-1),/descendez à 3000/);
  assert.deepEqual(ilsProfile('LFBO','32R'),{ft:3000,ifNm:11.3,variant:'Z'});
  assert.equal(ilsProfile('LFBO','32L'),null);
}
for (const opts of [{icao:'LZZZ'},{icao:'KZZZ',elevation:8200}]) {
  const {c,pos,out,advance}=fixture(opts);
  c.tick(pos(48),[]);
  const initial=opts.elevation?17000:15000;
  assert.equal(c.clearedFt,initial,'descente en route indépendante de la base ILS');
  advance(); c.tick(pos(42,initial),[]);
  assert.equal(c.station,'approach');
  advance(); c.onCheckin(); advance();
  c.tick(pos(36,initial),[]);
  assert.equal(c.clearedFt,opts.elevation?17000:12000,'ne descend pas sous le seuil générique');
  assert(!out.some(x=>/autorisé approche ILS/.test(x)));
}
{
  const {c,pos}=fixture({icao:'LZZZ',todNm:36});
  c.tick(pos(60),[]);
  assert.equal(c.clearedFt,19000,'le T/D explicite n’est pas anticipé de manière arbitraire');
  c.tick(pos(35),[]);
  assert.equal(c.clearedFt,15000,'le T/D fonctionne aussi à moins de 45 NM sans ILS connu');
}
{
  const {c,arr,pos}=fixture({icao:'LZZZ'});
  c.tick({...pos(40),...geo.dest(arr,90,40)},[]);
  assert.equal(c.clearedFt,19000,'hors trajectoire connue : pas de descente estimée');
}
console.log('Descente multi-aéroports : Toulouse, profils inconnus, terrain élevé, T/D court, hors route');
