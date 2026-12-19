'use strict';

const assert=require('node:assert/strict');
const {Controller}=require('../src/controller');
const {parse}=require('../src/pilot');
const {observe}=require('../src/go-around');
const geo=require('../src/geo');
const RW=require('../src/runways');

function make(icao,primary,secondary,heading,lang='en',geometry=true){
  let now=Date.UTC(2026,11,19,10,35);
  const c=new Controller({delay:0,now:()=>now,settings:{lang,hearOthers:false}});
  const loc={lat:35.55,lon:139.78};
  const origin={icao:'LFPG',lat:49.01,lon:2.55,alt:390,runway:'27R'};
  const arr={...loc,icao,alt:40,runway:primary,runways:geometry?
    [{...loc,hdg:heading,lengthM:3500,widthM:45,primary,secondary}]:[],
    ilsRunways:[primary],freqs:[{type:'tower',mhz:118.1,name:'Tour'},{type:'approach',mhz:124.3,name:'Approche'}]};
  const end=RW.ends(arr.runways).find(r=>r.name===primary);
  c.setPlan({callsign:'LAT1812',origin,dest:arr,fixes:[],steps:[],initialFl:350,flightRules:'I'});
  c.setAirports(origin,arr);
  c.runways();
  c.phase='final';c.station='tower';c.stationAptKey='arr';
  const lines=[],diag=[];
  c.on('tx',m=>{ if(m.kind==='atc')lines.push(m.text); });
  c.on('arrivalDiagnostic',d=>diag.push(d.reason));
  const tick=(dt,n,agl,vs,more={})=>{
    now+=dt;
    const pos=end ? geo.dest(end.threshold,n>=0?(heading+180)%360:heading,Math.abs(n)) : loc;
    c.tick({...pos,at:now,ialt:agl+40,alt:agl+40,agl,vs,hdg:heading,gs:150,onGround:false,...more},[]);
  };
  return {c,tick,lines,diag};
}

for(const voice of ['Going around, Tricolore 1812','We’re going around','go-around','exécute une remise de gaz',
  'On remet les gaz','nous remettons les gaz','j’ai remis les gaz','executing the missed approach']) {
  assert.equal(parse(voice).intent,'goaround',voice);
}
for(const t of ['not going around','pas de remise de gaz','ready for descent'])
  assert.notEqual(parse(t).intent,'goaround',t);

function automatic({c,tick,lines,diag}){
  tick(0,2.4,1100,-850);
  tick(2500,2.3,1050,-1000);
  tick(2500,2.2,1000,-1000);
  tick(2500,2.1,940,-1000);
  c.flags.landingCleared=true;
  c.flags.ilsReady=true;
  c.clearedFt=3000;
  c.expect={required:['35']};
  tick(2500,2,1005,1500);
  tick(2500,1.9,1080,1800);
  tick(2500,1.8,1170,2100);
  assert(c.flags.missed,'confirmation sans annonce radio');
  assert.match(lines.at(-1),/remise de gaz détectée|go-around detected/);
  assert.equal(c.clearedFt,null);
  assert.equal(c.expect,null);
  assert(!c.flags.ilsReady && !c.flags.ilsPending && !c.flags.landingCleared);
  assert.equal(diag.at(-1),'missed-climb-detected');
  assert.equal(c.station,'tower','attend la montée suffisante avant transfert');
  tick(3000,1.7,1300,2100);
  tick(3000,1.55,1480,2200);
  assert.equal(c.station,'approach');
  assert.equal(c.flags.missed.stage,'contact');
  assert.equal(c.flags.needCheckin,true);
  c.onCheckin();
  assert.equal(c.flags.missed.stage,'rejoin');
}

const haneda=make('RJTT','34L','16R',337);
automatic(haneda);
// Sans correspondance Test.51 de la procédure OSHIMA 1A du plan, le simple
// marquage ILS du simulateur ne suffit pas à réautoriser une telle approche.
for(const n of [20,19,18]) haneda.tick(2000,n,4960,0);
assert.equal(haneda.c.flags.missed.stage,'rejoin');
assert(!haneda.c.flags.ilsPending);
assert.match(haneda.lines.at(-1),/advise intentions/);
assert(!haneda.lines.some(t=>/fly heading|climb to|cleared to land/.test(t)));

const bordeaux=make('LFBD','23','05',225,'fr');
automatic(bordeaux);
bordeaux.tick(2000,11,2960,0);
bordeaux.tick(2000,10.9,2960,0);
assert.match(bordeaux.lines.at(-1),/autorisé approche ILS piste 23/);
assert(bordeaux.c.flags.ilsPending,'profil et position documentés après la remise de gaz');
assert(!bordeaux.lines.some(t=>/montez à|prenez le cap/.test(t)));

const unknown=make('LZZZ','28','10',279,'en');
automatic(unknown);
for(const n of [15,14,13]) unknown.tick(2000,n,2960,0);
assert.equal(unknown.c.flags.missed.stage,'rejoin');
assert.match(unknown.lines.at(-1),/no approach clearance/);
assert(!unknown.lines.some(t=>/fly heading|climb to|cleared ILS/.test(t)));

const noGeometry=make('LZZZ','28','10',279,'en',false);
automatic(noGeometry); // Aucune exigence de carte ni de profil pour détecter.

const manual=make('RJTT','34L','16R',337);
manual.c.phase='approach';manual.c.station='approach';
manual.tick(0,10,3200,0);
assert(manual.c.suggestions().some(x=>x.intent==='goaround'));
manual.c.flags.ilsPending=false;
manual.c.flags.ilsReady=false;
manual.c.pilotSays('Tokyo Approach, Tricolore 1812, going around');
assert.equal(manual.diag.at(-1),'missed-pilot-reported');
assert.match(manual.lines.at(-1),/going around acknowledged/);
assert.match(manual.lines.at(-1),/published missed approach if available/);
assert.equal(manual.c.clearedFt,null);
manual.c.pilotSays('going around');
assert.equal(manual.lines.filter(x=>/going around acknowledged/.test(x)).length,1);

function check(samples){
  let state={}, now=100000;
  return samples.reduce((detected,[agl,vs,onGround,replaceAt,established,dt])=>{
    now+=dt??2500;
    const result=observe(state,{at:replaceAt??now,ialt:agl+35,agl,gs:150,onGround:onGround??false,vs},now,established??true);
    state=result.state;
    return detected+!!result.detected;
  },0);
}
const descent=[[1100,-1000],[1050,-1000],[1000,-1000],[940,-1400]];
assert.equal(check([...descent,[962,400],[970,400],[940,-400],[980,700]]),0,'petite fluctuation');
assert.equal(check([...descent,[1005,1600],[1080,1800,false,109999],[1170,2100,false,109999]]),0,'trame ancienne/répétée');
assert.equal(check([...descent,[6,-2000,true],[60,1600],[110,1600],[260,2200],[500,2200]]),0,'rebond, contact sol');
assert.equal(check([...descent,[1005,1600],[1100,1800,false,null,true,10000],[1200,1800],[1290,1800]]),0,'pas de confirmation après interruption télémétrique');
assert.equal(check(descent.map(([a,v])=>[a,v,false,null,false]).concat([[1020,1500],[1100,1800],[1170,2100]])),0,'pas de finale établie');
console.log('Remise de gaz universelle MSFS : Haneda, Bordeaux et aéroport sans profil, radio FR/EN, trajectoire et faux positifs.');
