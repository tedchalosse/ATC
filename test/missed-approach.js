'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const RW=require('../src/runways');
const {Controller}=require('../src/controller');
const {extensionOffer,ilsProfile}=require('../src/approach');
const {parse}=require('../src/simbrief');
const cdg={icao:'LFPG',name:'Paris Charles de Gaulle',lat:49.01,lon:2.55,alt:392,runways:[
  {lat:49.02,lon:2.57,hdg:90,lengthM:4200,widthM:45,primary:'09L',secondary:'27R'}],ilsRunways:['27R'],
  freqs:[{type:'tower',mhz:119.25,name:'DE GAULLE TOUR'},{type:'approach',mhz:124.35,name:'DE GAULLE APPROCHE'}]};
const LYS={icao:'LFLL',name:'Lyon',lat:45.73,lon:5.09,alt:821,runways:[]};
const end=RW.ends(cdg.runways).find(r=>r.name==='27R');
const pos=(n)=>geo.dest(end.threshold,n>=0?(end.hdg+180)%360:end.hdg,Math.abs(n));
const ghost={...pos(-.04),objectId:11,callsign:'AFR1534',to:'LFPG',onGround:true,alt:392,gs:30};
const lead={...pos(14),objectId:12,callsign:'AFR2468',to:'LFPG',onGround:false,alt:4450,gs:150,track:end.hdg};
const supported=ilsProfile('LFPG','27R');
assert.deepEqual(extensionOffer('LFPG','27R',supported,{ahead:18,cross:0,heading:0},{ialt:6400}),{minRejoin:22});
assert.equal(extensionOffer('LFPG','27R',supported,{ahead:18,cross:0,heading:0},{ialt:9900}),null);
assert.equal(extensionOffer('LFPG','27L',supported,{ahead:18,cross:0,heading:0},{ialt:6400}),null);
const delay=()=>new Promise(r=>setTimeout(r,12));

function rig(lang) {
  let now=Date.UTC(2026,11,18,22,10);
  const c=new Controller({delay:0,now:()=>now,settings:{lang,hearOthers:false}});
  const plan=parse({general:{icao_airline:'LAT',flight_number:'046',initial_altitude:'35000'},
    origin:{icao_code:'LFLL',pos_lat:'45.73',pos_long:'5.09'},
    destination:{icao_code:'LFPG',plan_rwy:'27R',pos_lat:'49.01',pos_long:'2.55'},navlog:{fix:[]}});
  c.setPlan(plan);
  c.setAirports(LYS,cdg);
  assert.equal(c.setRunwayChoice('arr',c.runwayChoices().arr.flight,'27R').ok,true);
  c.phase='final'; c.station='tower'; c.stationAptKey='arr';
  const tx=[];
  c.on('tx',m=>{ if(m.kind==='atc')tx.push(m); });
  const tick=(dt,n,ialt,contacts=[],hdg=end.hdg,more={})=>{
    now+=dt;
    c.tick({...pos(n),at:now,ialt,alt:ialt,agl:ialt-392,onGround:false,hdg,gs:150,engines:true,...more},contacts.map(o=>({...o,at:now})));
  };
  const last=()=>tx.at(-1)?.text;
  const say=async (text,intent)=>{c.pilotSays(text,intent); await delay();};
  return {c,tick,tx,last,say};
}
(async()=>{
  const {c,tick,tx,last,say}=rig('fr');
  tick(0,3,1500,[ghost]);
  await say(c.checkinText(),'checkin');
  assert.match(last(),/piste occupée/);
  assert.equal(c.flags.waitLanding,true);
  c.clearedFt=5000; c.clearedLevel=50;
  tick(5000,0.65,780,[ghost]);
  assert.match(last(),/remettez les gaz.*piste occupée.*montez suivant la procédure publiée/);
  assert.equal(c.clearedFt,null); assert.equal(c.clearedLevel,null);
  assert.equal(c.expect,null);
  tick(100000,0.65,785,[ghost]);
  assert.equal(c.station,'tower','le temps écoulé ne prouve pas une remontée');
  tick(10000,-1.7,1600,[],end.hdg,{at:c.lastUser.at});
  assert.equal(c.station,'tower','une trame réutilisée ne confirme pas la montée');
  tick(10000,-1.7,1600,[],end.hdg,{vs:-300});
  assert.equal(c.station,'tower','une descente en cours ne confirme pas la montée');
  tick(5000,-1.7,1650);
  assert.match(last(),/contactez.*Approche/i);
  assert.equal(c.station,'approach'); assert(c.flags.needCheckin);
  tick(20000,18,5000);
  assert(!c.flags.ilsPending,'pas de clairance sans contact avec l’Approche');
  await say(c.checkinText(),'checkin');
  assert.match(last(),/attendez une nouvelle approche/);
  tick(4000,18,6000);
  tick(4000,18,6000);
  assert(!c.flags.ilsPending,'trop haut pour la nouvelle interception');
  assert.match(last(),/approche rallongée.*21 nautiques/);
  assert.equal(c.clearedFt,null,'la proposition ne change pas l’altitude');
  tick(4000,18,5000,[lead]);
  assert.match(last(),/nouvelle approche en attente.*Air France 2468/i);
  assert(!c.flags.ilsPending);
  assert(c.view().queue.some(x=>x.self && /Réinsertion.*4 NM derrière AFR2468/.test(x.what)));
  tick(4000,17.4,5000);
  assert(!c.flags.ilsPending,'une brève perte de télémétrie ne libère pas la finale');
  tick(5000,17.2,5000);
  assert.match(last(),/autorisé approche ILS piste 27R/);
  assert(c.flags.ilsPending); assert.equal(c.flags.goAroundAt,undefined);
  await say(c.readbackText(),'readback'); assert(c.flags.ilsReady);
  tick(5000,10,3600);
  assert.equal(c.phase,'final');
  await say(c.checkinText(),'checkin');
  assert.match(last(),/autorisé atterrissage/);

  const en=rig('en');
  en.tick(0,3,1400);
  await en.say(en.c.checkinText(),'checkin');
  assert.match(en.last(),/cleared to land/);
  assert(en.c.expect,'ancienne clairance en attente de collationnement');
  await en.say('going around','goaround');
  assert.match(en.last(),/acknowledged.*climb via the published missed approach/);
  assert.equal(en.c.expect,null); assert(!en.c.flags.landingCleared);

  const changed=rig('en');
  changed.tick(0,3,1400);
  await changed.say(changed.c.checkinText(),'checkin');
  assert(changed.c.flags.landingCleared);
  changed.tick(5000,0.6,750,[ghost]);
  assert.match(changed.last(),/go around.*runway occupied/,'nouveau trafic après une autorisation déjà délivrée');
  assert.equal(changed.c.flags.landingCleared,undefined);
  assert.equal(tx.filter(m=>/remettez les gaz/.test(m.text)).length,1);
  console.log('LFPG 27R : remise de gaz FR/EN, rappel après montée confirmée, nouvel ILS sans ancienne clairance ni STAR');
})().catch(e=>{console.error(e);process.exitCode=1;});
