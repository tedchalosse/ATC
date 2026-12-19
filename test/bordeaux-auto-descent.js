'use strict';
const assert = require('node:assert/strict');
const geo = require('../src/geo');
const descent = require('../src/descent');
const RW = require('../src/runways');
const { parse: parsePilot } = require('../src/pilot');
const { Controller } = require('../src/controller');
const origin = {icao:'LFPG',lat:49.01,lon:-0.71};
const arr = {icao:'LFBD',name:'Bordeaux Mérignac',lat:44.829,lon:-0.714,alt:166,
  ilsRunways:['23'], runways:[
    {lat:44.828,lon:-0.723,hdg:225,lengthM:3100,primary:'23',secondary:'05'},
    {lat:44.82,lon:-0.70,hdg:290,lengthM:2400,primary:'29',secondary:'11'}], freqs:[]};
const point=(nm,ialt=30000)=>({...geo.dest(arr,0,nm),ialt,agl:ialt-166,onGround:false,gs:420,hdg:180,magHdg:180});
function fixture(tod) {
  let now=200000;
  const c=new Controller({delay:0,now:()=>now,settings:{lang:'fr',closed:'29'}});
  const fix=(ident,dist,alt)=>({...point(dist),ident,alt,stage:'DES',sidstar:true,via:'CNA2K'});
  c.setPlan({callsign:'LAT5799',origin,dest:{...arr,runway:'29'},star:'CNA2K',
    fixes:[...(tod?[{...point(92),ident:'TOD',alt:30000,stage:'DES'}]:[]),fix('CNA',54,18000)],steps:[],initialFl:300});
  c.setAirports(origin,arr);
  c.phase='cruise'; c.station='center'; c.clearedFt=30000; c.clearedLevel=300;
  c.centerHandoff=()=>false; // isolate vertical clearance from the independent FIR handoff
  assert(c.setRunwayChoice('arr',c.runwayChoiceFlight(),'23').ok);
  const out=[]; c.on('tx',m=>{if(m.kind==='atc')out.push(m.text);});
  return {c,out,advance:()=>{now+=90000;}};
}
for(const tod of [false,true]) {
  const {c}=fixture(tod);
  c.tick(point(91),[]);
  assert.equal(c.arrRwy.name,'23');
  assert.equal(c.descentProfile.restrictions.length,1,'la STAR d’origine est connue mais ne correspond plus à la piste');
  assert(descent.descentDue(c.descentProfile,point(91),null,91,arr.alt),'la descente est déjà due dans le moteur');
  assert(c.clearedFt<30000,'descente en route requise avant la remise à l’approche (TOD='+tod+')');
  assert.doesNotMatch(c.lastToUser?.text||'',/franchissez CNA|CNA2K/,'pas de clairance fondée sur la procédure 29');
  c.phase='approach'; c.station='approach'; c.stationAptKey='arr'; c.expect=null;
  assert(c.suggestions().some(x=>x.intent==='descent'),'demande de descente disponible à l’approche');
}
{
  const {c,out,advance}=fixture(false);
  c.tick(point(91),[]);
  assert.equal(c.clearedFt,26000);
  assert.match(out.at(-1),/descendez/);
  c.expect=null; advance();
  c.tick(point(70,26000),[]);
  assert.equal(c.clearedFt,22000,'progression en route sans demande du pilote');
  c.expect=null; advance();
  c.tick(point(40,22000),[]);
  assert.equal(c.station,'approach','transfert depuis le centre');
  c.expect=null; c.onCheckin(); c.expect=null; advance();
  const end=RW.ends(arr.runways).find(r=>r.name==='23');
  const final=(d,ialt)=>({...geo.dest(end.threshold,45,d),ialt,agl:ialt-arr.alt,onGround:false,gs:200,hdg:225,magHdg:225});
  c.tick(point(35,22000),[]);
  assert.equal(c.clearedFt,18000,'poursuite avant la finale sans attendre une demande');
  c.expect=null; advance();
  c.tick(point(32,18000),[]);
  assert.equal(c.clearedFt,14000);
  c.expect=null; advance();
  c.tick(point(30,14000),[]);
  assert.equal(c.clearedFt,10000);
  c.expect=null; advance();
  c.tick(final(29,10000),[]);
  assert.equal(c.clearedFt,5000,'palier d’approche connu');
  c.expect=null; advance();
  c.tick(final(22,5000),[]);
  assert.equal(c.clearedFt,3000,'altitude publiée pour la finale ILS 23');
  assert.match(out.at(-1),/descendez à/);
}
{
  const {c,out}=fixture(false);
  c.plan.dest.icao='LZZZ'; // simulateur : aucun profil d’approche connu
  c.tick({...point(42), ...geo.dest(arr,90,42)},[]);
  assert.equal(c.clearedFt,30000);
  assert.equal(c.station,'approach');
  assert.equal(c.phase,'approach');
  assert.equal(c.flags.descentGiven,undefined,'le transfert n’invente pas une clairance');
  assert.match(out.at(-1),/maintenez votre niveau.*contactez/);
}
assert.equal(parsePilot('Aquitaine Approche, Tricolore 5799, demandons la poursuite de la descente').intent,'descent');
assert.equal(parsePilot('Aquitaine Approach, Tricolore 5799, request further descent').intent,'descent');
console.log('Bordeaux : descente automatique avant l’approche, TOD facultatif, ancienne STAR non réutilisée');
