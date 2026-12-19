'use strict';
const assert = require('node:assert/strict');
const geo = require('../src/geo');
const RW = require('../src/runways');
const {ilsProfile} = require('../src/approach');
const {Controller} = require('../src/controller');
const {RunwayEvidence} = require('../src/live-runway-evidence');

function make(spec) {
  const {icao, heading, rwy, reciprocal, planned, reciprocalPlanned, startFt, lang, todNm} = spec;
  let now = 600000;
  const arr = {
    icao, name: spec.name, lat: spec.lat, lon: spec.lon, alt:spec.elevation,
    ilsRunways:[rwy], runways:[
      {lat:spec.lat, lon: spec.lon, hdg:heading,lengthM:3500,primary:rwy,secondary:reciprocal},
      {lat:spec.lat+.02, lon:spec.lon+.02, hdg:heading,lengthM:3000,primary:planned,secondary:reciprocalPlanned}
    ], freqs:[{type:'approach',mhz:120.1,name:spec.name+' Approche'},{type:'tower',mhz:119.2,name:spec.name+' Tour'}]
  };
  const end = RW.ends(arr.runways).find(e=>e.name===rwy);
  const position=(d,ft)=>({...geo.dest(end.threshold,(heading+180)%360,d),ialt:ft,alt:ft,
    agl:ft-arr.alt,onGround:false,gs: d>30 ? 380 : 200,hdg:heading,magHdg:heading});
  const fix=(d, ident,alt,extras={})=>({...position(d,alt),ident,alt,stage:'DES',...extras});
  const origin={...position(190,startFt),icao:'LFXX',name:'Origine',runway:'24'};
  const evidence=new RunwayEvidence();
  const follow=()=>evidence.ingest(icao,{arr:{[rwy]:['abc123','abc124']}},now,now);
  follow();
  const c=new Controller({delay:0,now:()=>now,liveRunwayEvidence:evidence,settings:{lang,closed:planned,hearOthers:false,followRealRunways:true}});
  const fixes=[
    ...(todNm==null?[]:[fix(todNm,'TOD',startFt)]),
    ...(spec.oldStar?[fix(48,'CNA',15000,{sidstar:true,via:spec.oldStar})]:[])
  ];
  c.setPlan({origin,dest:{...arr,runway:planned},callsign:'LAT7541',fixes,steps:[],initialFl:startFt/100,star:spec.oldStar});
  c.setAirports(origin,arr);
  c.setMetar(icao,{wind:{dir:heading,kt:10},qnh:1016});
  c.phase='cruise'; c.station='center'; c.clearedFt=startFt;c.clearedLevel=startFt/100;
  // Ces scénarios chronométrés portent sur le contrôle vertical, pas le découpage FIR.
  c.centerHandoff=()=>false;
  c.respond=fn=>fn();
  const lines=[], levels=[];
  c.on('tx',m=>{if(m.kind==='atc')lines.push(m.text);});
  c.on('descentDiagnostic',m=>{if(Number.isFinite(m.ft))levels.push(m.ft);});
  const tick=(d,ft)=>{now+=90000;follow();c.tick(position(d,ft),[]);};
  const use=(intent)=>{
    const sug=c.suggestions().find(x=>x.intent===intent);
    assert.ok(sug, 'bouton radio attendu : ' + intent);
    assert.equal(c.pilotSays(sug.text,sug.intent).intent,intent);
    return sug;
  };
  return {c,lines,levels,arr,tick,use,position};
}

const cases = [
  {icao:'LFBO',name:'Toulouse',lat:43.63,lon:1.37,elevation:499,heading:321,rwy:'32R',reciprocal:'14L',planned:'32L',reciprocalPlanned:'14R',startFt:19000,lang:'fr',todNm:null},
  {icao:'LFPG',name:'De Gaulle',lat:49.01,lon:2.55,elevation:392,heading:267,rwy:'27R',reciprocal:'09L',planned:'27L',reciprocalPlanned:'09R',startFt:29000,lang:'en',todNm:91},
  {icao:'LFBD',name:'Mérignac',lat:44.829,lon:-0.714,elevation:166,heading:225,rwy:'23',reciprocal:'05',planned:'29',reciprocalPlanned:'11',startFt:30000,lang:'fr',todNm:null,oldStar:'CNA2K'}
];
for (const spec of cases) {
  const {c,lines,levels,tick,use}=make(spec);
  const profile=ilsProfile(spec.icao,spec.rwy);
  tick(125,spec.startFt);
  assert.equal(c.arrRwy.name,spec.rwy);
  assert.equal(c.clearedFt,spec.startFt,'pas de clairance de descente prématurée');
  let wrongSideChecked=false;
  for(const d of [94,90,81,73,65,58,51,46,43,40,37,34,32,30,28,26,24,22,20,18,16,14,12,10,8,6]){
    const ft=c.clearedFt;
    tick(d,ft);
    if(c.flags.needCheckin)use('checkin');
    if(!wrongSideChecked && c.flags.ilsPending && /[LR]$/.test(spec.rwy)) {
      wrongSideChecked=true;
      const wrong=spec.rwy.slice(0,2)+(spec.rwy.endsWith('R')?'L':'R');
      const text=c.suggestions().find(x=>x.intent==='readback').text.replace(spec.rwy,wrong);
      assert.match(text,new RegExp(wrong));
      c.pilotSays(text,'readback');
      assert.ok(c.expect && c.flags.ilsPending && !c.flags.ilsReady,'mauvais côté : pas de transfert Tour');
    }
    if(c.expect)use('readback');
    if(c.phase==='final'&&c.flags.landingCleared)break;
  }
  assert.ok(levels.length>=2,'plusieurs paliers en route');
  assert.ok(levels.every((ft,i)=>i===0?ft<spec.startFt:ft<levels[i-1]),'paliers strictement décroissants');
  assert.equal(c.clearedFt,profile.ft,'palier d’interception du profil documenté');
  const approach=lines.findIndex(x=>/autoris[ée]+ approche ILS|cleared ILS approach/i.test(x));
  const contactTower=lines.findIndex(x=>/contactez la Tour|contact Tower/i.test(x));
  assert.ok(approach>=0 && contactTower>approach,'l’approche précède le transfert Tour');
  assert.ok(lines.some(x=>/autorisé atterrissage|cleared to land/i.test(x)),'chaîne atteint la clairance Tour');
  assert.match(lines[approach],new RegExp(spec.rwy));
  assert.ok(!lines.some(x=>new RegExp('(?:runway|piste) '+spec.planned+'(?:\\b|$)').test(x)),'ancienne piste jamais autorisée');
  if(spec.oldStar)assert.ok(!lines.some(x=>x.includes(spec.oldStar)||x.includes('franchissez CNA')),'ancienne STAR exclue');
  assert.equal(c.flags.trackerArrival.rwy,spec.rwy);
  c.reset();
  console.log(spec.icao+' : '+levels.join(' → ')+' → '+profile.ft+' ft, ILS '+spec.rwy+', Tour puis atterrissage');
}

{
  const {c,lines,levels,tick,use}=make({...cases[0],icao:'LZZZ',elevation:8000,startFt:23000});
  for (const d of [65,58,51,45,43,39,34,29,25,22,18,15,12,8]) {
    const ft=c.clearedFt;
    tick(d,ft);
    if(c.flags.needCheckin)use('checkin');
    if(c.expect)use('readback');
  }
  assert.ok(levels.length>0);
  assert.ok(levels.every(ft=>ft>=16000),'garde-fou haut, pas une altitude finale');
  assert.ok(!lines.some(x=>/autorisé approche ILS|contactez la Tour|autorisé atterrissage/i.test(x)));
  assert.equal(c.phase,'approach');
  c.reset();
}

{
  // Changement de piste APRÈS la première clairance de descente, mais avant la finale.
  const spec=cases[0];
  const {c,lines,tick,use}=make(spec);
  c.setSettings({closed:''});
  assert.equal(c.setRunwayChoice('arr',c.runwayChoiceFlight(),spec.planned).ok,true);
  tick(62,spec.startFt);
  assert.equal(c.phase,'descent');
  assert.equal(c.flags.trackerArrival.rwy,'32L');
  use('readback');
  c.setSettings({closed:'32L'});
  tick(57,c.clearedFt);
  assert.equal(c.flags.trackerArrival.rwy,'32R');
  assert.match(lines.at(-1),/changement de piste prévue.*32R/i);
  for(const d of [51,46,43,40,37,34,32,30,28,26,24,22,20,18,16,14,12,10,8,6]){
    tick(d,c.clearedFt);
    if(c.flags.needCheckin)use('checkin');
    if(c.expect)use('readback');
    if(c.flags.landingCleared)break;
  }
  assert.equal(c.clearedFt,3000);
  assert.equal(c.flags.trackerArrival.rwy,'32R');
  assert.equal(c.flags.landingCleared,true);
  assert.ok(!lines.some(l=>/autorisé approche ILS.*32L/.test(l)));
  console.log('LFBO : fermeture de la piste annoncée avant le transfert, nouvelle ILS 32R et atterrissage');
  c.reset();
}
