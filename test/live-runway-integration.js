'use strict';

const assert = require('node:assert/strict');
const geo = require('../src/geo');
const RW = require('../src/runways');
const { Controller } = require('../src/controller');
const { observe } = require('../src/live-runway-infer');
const { RunwayEvidence, eligibleRunway } = require('../src/live-runway-evidence');

let now = 1766000000000;
const clock = () => now;
const base = { lat: 20.25, lon: -161.25 };
const apt = { ...base, alt: 35, icao: 'TST1', runways: [
  { ...base, lengthM: 3200, hdg: 230, primary: '23R', secondary: '05L' },
  { ...geo.dest(base, 320, .4), lengthM: 3200, hdg: 230, primary: '23L', secondary: '05R' }
] };
const ends = RW.ends(apt.runways);
const dep = ends.find(e => e.name === '23L');
const arr = ends.find(e => e.name === '23R');
const db = new RunwayEvidence();
const synth = (end, role, hex, distance) => ({
  ...geo.dest(role === 'dep' ? end.end : end.threshold, role === 'dep' ? end.hdg : (end.hdg + 180) % 360, distance),
  hex, track: 231, gs: 140, alt_baro: apt.alt + (role === 'dep' ? 350 : Math.round(distance * 318)),
  baro_rate: role === 'dep' ? 800 : -700, seen_pos: 2
});
const samples = observe(apt,[
  synth(dep,'dep','abc123',.45), synth(dep,'dep','abc124',1),
  synth(arr,'arr','abc125',1), synth(arr,'arr','abc126',2)
], now);
db.ingest(apt.icao,samples,now,now);
assert.equal(db.get(apt.icao,'dep',now)?.runway,'23L');
assert.equal(db.get(apt.icao,'arr',now)?.runway,'23R');
assert.equal(db.get('EGCC','dep',now),null);
const sw = {dir:230,kt:7};
assert.equal(eligibleRunway(apt,db.get(apt.icao,'dep',now),sw,'23L'),null);
assert.equal(eligibleRunway(apt,db.get(apt.icao,'dep',now),{dir:50,kt:8},''),null);

const c = new Controller({liveRunwayEvidence:db,now:clock,settings:{followRealRunways:true}});
c.plan = {origin:{icao:apt.icao,runway:'23R'},dest:{icao:apt.icao,runway:'23L'}};
c.dep=apt;c.arr=apt;c.phase='gate';c.weather=()=>({wind:sw});
c.runways();
assert.equal(c.depRwy.name,'23L');
assert.equal(c.arrRwy.name,'23R');
assert.equal(c.explainObservedRunways().dep.source,'observed');
c.clearanceDeparture={rwy:'23L'};
c.flags.arrivalBriefRunway='23R';
now+=60000;
db.ingest(apt.icao,{dep:{'23R':['abc128','abc129','abc131','abc132']},arr:{'23L':['abc133','abc134','abc135','abc136']}},now,now);
c.runways();
assert.equal(c.depRwy.name,'23L','ne jamais remplacer une piste déjà autorisée');
assert.equal(c.arrRwy.name,'23R','une observation de piste parallèle ne remplace pas l’arrivée annoncée');
c.settings.closed='23R';
c.runways();
assert.equal(c.arrRwy.name,'23L','arrivée annoncée fermée : autre piste ouverte');

db.reset();
db.ingest(apt.icao,{dep:{'23R':['abc128','abc128']}},now,now);
assert.equal(db.get(apt.icao,'dep',now),null);
now+=1000;
db.ingest(apt.icao,{dep:{'23L':['abc129','abc131'],'23R':['abc135','abc136']}},now,now);
assert.equal(db.get(apt.icao,'dep',now),null,'moins clair qu’une simple majorité');
assert.equal(db.get(apt.icao,'arr',now+13*60000),null);
c.settings.followRealRunways = false;
assert.equal(c.explainObservedRunways().dep.source,'observed','garde la source historique de la piste verrouillée');
console.log('Pistes réelles : observations MSFS séparées partout, confiance, vent, NOTAM local et clairance conservée OK');
