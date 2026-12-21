'use strict';
const assert = require('node:assert/strict');
const { Controller } = require('../src/controller');
const { trackLevel } = require('../src/traffic-level');
const { voiceFor } = require('../src/voice');
const fs = require('node:fs'), vm = require('node:vm');
let t = 1000000;
const user = { lat: 49, lon: 2, ialt: 24000 };
const testPilot = { ...user, callsign: 'AFR321', from: 'EGLL', to: 'LFPG', gs: 270, alt: 8500, onGround: false };
function setup(role, overrides = {}) {
  const c = new Controller({ now: () => t });
  c.dep = { icao: 'EGLL', name: 'Heathrow', lat: 51.47, lon: -0.46, freqs: [] };
  c.arr = { icao: 'LFPG', name: 'Paris', lat: 49, lon: 2, alt: 392, freqs: [{ type: 'tower', mhz: 118.655 }, { type: 'approach', mhz: 118.155 }] };
  c.plan = { callsign: 'LAT2009', origin: c.dep, dest: c.arr };
  c.station = role;
  c.stationAptKey = ['ground', 'approach'].includes(role) ? 'arr' : 'dep';
  c.phase = role === 'center' ? 'cruise' : 'climb';
  c.lastUser = user;
  c.aircraft = [{ ...testPilot, ...overrides }];
  return c;
}
function speak(c) {
  const n = c.log.length;
  c.aiChatter(user);
  return c.log.slice(n);
}
const dep = { lat: 51.47, lon: -0.46 };
const clear = setup('clearance', { ...dep, to: 'LFPG', onGround: true, gs: 0 });
clear.depRwy = { name: '27R' };
const clearanceMessages = speak(clear);
assert.deepEqual(clearanceMessages.map(x => x.kind), ['ai','atc-ai']);
assert.match(clearanceMessages[0].text, /request IFR clearance to LFPG/);
assert.match(clearanceMessages[1].text, /stand by/);
assert.doesNotMatch(clearanceMessages.map(m=>m.text).join(' '),/cleared to|runway 27R|5000 feet|squawk/);
assert.equal(speak(clear).length, 0, 'pas de deuxième présentation pour le même avion');

assert.equal(require('../src/phrases').airport('LEBL','fr').say,'Barcelone');

const PP = require('../src/phrases');
// Norwegian Air Shuttle AOC : FAA JO 7340.2, chapitre 3 (NOZ / NORDIC).
assert.deepEqual(PP.callsign('NOZ1793','fr'),{text:'Nordic 1793',say:'Nordic 17 93'});
assert.deepEqual(PP.callsign('NOZ1793','en'),{text:'Nordic 1793',say:'Nordic one seven nine three'});
assert.equal(PP.callsign('NAX1793','fr').text,'Nor Shuttle 1793');
assert.deepEqual(PP.callsign('AEA83CT','fr'),{text:'Europa 83CT',say:'Europa 83 Charlie Tango'});
assert.deepEqual(PP.callsign('AEA83CT','en'),{text:'Europa 83CT',say:'Europa eight three Charlie Tango'});
assert.equal(PP.callsign('AEE83CT','fr').say,'Aegean 83 Charlie Tango');
// Airportal (portail gouvernemental coréen, fiche SunExpress 2024) : SXS / SUNEXPRESS.
assert.deepEqual(PP.callsign('SXS8UC','fr'),{text:'SunExpress 8UC',say:'SunExpress 8 Uniform Charlie'});
assert.deepEqual(PP.callsign('SXS8UC','en'),{text:'SunExpress 8UC',say:'SunExpress eight Uniform Charlie'});
// Registre FAA embarqué : GFA / GULF AIR, MAC / ARABIA MAROC, CCA / AIR CHINA.
assert.deepEqual(PP.callsign('GFA003','fr'),{text:'Gulf Air 003',say:'Gulf Air zéro zéro trois'});
assert.deepEqual(PP.callsign('GFA003','en'),{text:'Gulf Air 003',say:'Gulf Air zero zero three'});
assert.equal(PP.callsign('MAC148','fr').text,'Arabia Maroc 148');
assert.equal(PP.callsign('CCA161','en').text,'Air China 161');
assert.deepEqual(PP.callsign('GFA3A2','en'),{text:'Gulf Air 3A2',say:'Gulf Air tree Alpha two'});
assert.equal(PP.callsign('ZZZ12','en').say,'Zulu Zulu Zulu one two');
assert.equal(PP.callsign('AFR100','fr').text,'Air France 100'); // priorité à la graphie existante
assert(Object.keys(require('../src/data/faa-telephony.json').designators).length>5000);
{
  const c=setup('center',{callsign:'AEA83CT',alt:34500,source:'adsb',gs:450});
  c.settings.lang='fr';
  c.centerCur='Bordeaux Contrôle';
  const radio=speak(c);
  assert.deepEqual(radio.map(m=>m.kind),['ai','atc-ai']);
  assert.equal(radio[0].from,'AEA83CT');
  assert.equal(radio[1].to,'AEA83CT');
  for(const m of radio) assert.match(m.say,/Europa 83 Charlie Tango/);
}
for(const lang of ['fr','en']) {
  const noz=setup('center',{callsign:'NOZ1793',alt:34500,source:'adsb',gs:450});
  noz.settings.lang=lang;
  noz.centerCur='Bordeaux Contrôle';
  const radio=speak(noz);
  assert.deepEqual(radio.map(m=>m.kind),['ai','atc-ai']);
  assert.equal(radio[0].from,'NOZ1793');
  assert.equal(radio[1].to,'NOZ1793');
  for(const m of radio) {
    assert.match(m.text,/Nordic 1793/);
    assert.match(m.say,/Nordic/);
    assert.doesNotMatch(m.say,/N O Z/);
  }
}
assert.equal(PP.airport('LFMN','fr').say,'Nice');
assert.equal(PP.airport('EBBR','fr').say,'Bruxelles');
assert.equal(PP.airport('RJTT','fr').say,'Tokyo');
assert.equal(PP.spokenAirports('Autorisé vers LFPG, puis LFMN et EBBR','fr'),'Autorisé vers Paris Charles de Gaulle, puis Nice et Bruxelles');
assert.equal(PP.spokenAirports('Cleared to LEBL then RJTT','en'),'Cleared to Barcelona then Tokyo');
assert.equal(PP.spokenAirports('SID MAXI, ALT 5000, vers ZZZZ','fr',[{icao:'ZZZZ',name:'Aéroport de Test'}]),'SID MAXI, ALT 5000, vers Aéroport de Test');
assert.equal(PP.spokenAirports('SID MAXI, vers ZZZZ','fr'),'SID MAXI, vers ZZZZ','un code inconnu ne doit pas recevoir un nom inventé');

assert.equal(require('../src/phrases').airport('LEMD','fr').say,'Madrid');
assert.equal(require('../src/phrases').airport('LEBL','fr').text,'LEBL');
assert.equal(require('../src/phrases').airport('ZZZZ','fr').say,'Zulu Zulu Zulu Zulu');
const spanish = setup('clearance', { ...dep, to: 'LEBL', onGround: true, gs: 0 });
spanish.depRwy = {name:'27R'};
const spanishMessages = speak(spanish);
assert.deepEqual(spanishMessages.map(x=>x.kind),['ai','atc-ai']);
for(const message of spanishMessages.slice(0,1)){
  assert.match(message.text,/LEBL/,'le code reste visible');
  assert.match(message.say,/Barcelona/,'nom anglais sur fréquence anglaise');
  assert.doesNotMatch(message.say,/\bLEBL\b/,'la voix ne lit pas le code brut');
}
const madrid = setup('clearance', { ...dep, to: 'LEMD', onGround: true, gs: 0 });
madrid.depRwy = {name:'27R'};
assert(speak(madrid)[0].say.includes('Madrid'));
const french = setup('clearance',{...dep,to:'LEBL',onGround:true,gs:0});
french.dep={icao:'LFPG',name:'Paris Charles de Gaulle',lat:49.01,lon:2.55,freqs:[]};
french.stationAptKey='dep';
french.aircraft[0].from='LFPG';
french.aircraft[0].lat=49.01;
french.aircraft[0].lon=2.55;
french.depRwy={name:'26R'};
const frenchMessages=speak(french);
assert.deepEqual(frenchMessages.map(x=>x.kind),['ai','atc-ai']);
assert(frenchMessages[0].say.includes('Barcelone'),'nom français sur fréquence française');


const missingRunway = setup('clearance', { ...dep, to: 'LFPG', onGround: true, gs: 0 });
assert.match(speak(missingRunway)[1].text,/stand by/,'aucune attribution de piste');
const ground = speak(setup('ground',{onGround:true,gs:10}));
assert.deepEqual(ground.map(x=>x.kind),['ai','atc-ai']);
assert.match(ground[0].text,/en roulage/);
assert.doesNotMatch(ground[1].text,/parking|roulez/);
for (const [phase,opts] of [
  ['departure',{...dep,cruise:32000}], ['departure',{...dep,alt:13000}], ['approach',{}], ['approach',{alt:3000}]
]) {
  const ms=speak(setup(phase,opts));
  assert.deepEqual(ms.map(x=>x.kind),['ai','atc-ai']);
  assert.doesNotMatch(ms.map(x=>x.text).join(' '),/climb|descente|contactez|contact London/);
}
function profile(alt,vs) {
  let track=null;
  for(let i=14;i>=0;i--)track=trackLevel(track,alt-vs*i/60,vs,t-i*1000);
  return track;
}
const leveled = setup('center',{alt:36200,pressureAlt:36020,levelState:profile(36020,0)});
leveled.centerCur='Paris';
const level = speak(leveled)[0].text;
assert.match(level,/niveau 360/);
assert.doesNotMatch(level,/niveau 362/);
const motion = profile(36200,1200);
const unknown = setup('center',{alt:36200,pressureAlt:36200,levelState:motion,cruise:38000});
unknown.centerCur='Paris';
assert.match(speak(unknown)[0].text,/passons niveau 362$/,'le plan de vol n’est pas une clairance');
const noBaro = setup('center',{alt:36200,pressureAlt:null});
noBaro.centerCur='Paris';
assert.doesNotMatch(speak(noBaro)[0].text,/niveau|362/);
const uncertain=setup('center',{alt:36200,pressureAlt:36200,levelState:profile(36200,0)});
uncertain.centerCur='Paris';
assert.doesNotMatch(speak(uncertain)[0].text,/niveau|362/,'un palier irrégulier ne devient pas un FL déclaré');
const c = setup('center',{alt:36400,pressureAlt:36200,levelState:motion,assignedPressureAlt:38000,to:'LFMN'});
c.centerCur='Paris';
const first = speak(c);
assert.deepEqual(first.map(x => x.kind), ['ai','atc-ai']);
assert.match(first[0].text, /passons niveau 362.*en montée vers niveau 380/);
assert.equal(first[0].voiceKey, 'pilot-AFR321');
assert.equal(c.lastToUser, null);
assert.equal(c.clearedFt, null);
assert.equal(c.expect, null);
assert.equal(speak(c).length, 0);
t += 56000;
assert.equal(speak(c).length, 0);
c.aircraft.push({ ...c.aircraft[0], callsign: 'BAW992' });
assert.equal(speak(c)[0].from, 'BAW992');
assert.ok(new Set(['AFR321','BAW992','KLM754','TAP22'].map(x => voiceFor('pilot-' + x,'fr',''))).size > 1);
for (const opts of [{callsign:'LAT2009'}, {onGround:true}, {seenAt:t-15000}, {lat:12}, {alt:200}])
  assert.equal(speak(setup('center',opts)).length, 0);
for (const patch of [{ expect:{} }, { lastUserTx:t-500 }, { lastToUser:{at:t} }, { settings:{hearOthers:false} }, { flags:{needCheckin:true} }, {aircraft:[]}])
  assert.equal(speak(Object.assign(setup('center'),patch)).length,0);
const dense = setup('center');
dense.aircraft = Array.from({length:10}, (_,i)=>({...testPilot,callsign:'AFR'+i}));
assert.ok(speak(dense).length);
t += 27000;
assert.ok(speak(dense).length);
const win = {};
const tasks = [];
vm.runInNewContext(fs.readFileSync(require.resolve('../renderer/audio.js'),'utf8'), {window:win, setTimeout:fn=>tasks.push(fn)});
const played = [];
win.Radio.onStart(item=>played.push(item.kind));
for(const kind of ['ai','atc-ai','me','atc']) win.Radio.play({kind});
(async()=>{
  for(let i=0;i<20;i++){ if(tasks.length) tasks.shift()(); await Promise.resolve(); }
  assert.deepEqual(played,['ai','me','atc']);
  console.log('OK radio IA FR/EN, voix, transferts, niveaux pression et tendance vérifiés, cadence, priorité audio et filtrage');
})().catch(err=>{console.error(err); process.exitCode=1;});

const sameChannel = setup('center', { alt: 35000 });
sameChannel.centerCur = 'Lisboa';
assert(speak(sameChannel).length);
t += 180000;
assert.equal(speak(sameChannel).length, 0, 'pas de deuxième présentation sur le même canal');
sameChannel.centerCur = 'Canarias';
assert(speak(sameChannel).length, 'nouvelle présentation après transfert');

const groundCase=setup('ground',{source:'adsb-history',historical:true,airport:'LFPG',objectId:18,onGround:true,gs:3,motion:'pushback',seenAt:t});
groundCase.arr.freqs.push({type:'ground',mhz:121.8});
groundCase.arrRwy={name:'26L',threshold:{lat:49.01,lon:2},hdg:260,lengthM:2700,widthM:45};
const g=speak(groundCase);
assert.deepEqual(g.map(m=>m.purpose),['simulated-ai-ground-clearance','simulated-ai-ground-readback']);
assert.equal(speak(groundCase).length,0);
t+=60000;
groundCase.aircraft[0]={...groundCase.aircraft[0],motion:'taxi',seenAt:t};
assert.deepEqual(speak(groundCase).map(m=>m.kind),['atc-ai','ai']);
t+=60000;
for(const a of [{source:'adsb-ground'},{motion:'held'},{seenAt:t-6000},{nativeHistory:true}]){
 groundCase.aircraft=[{...testPilot,source:'adsb-history',historical:true,airport:'LFPG',objectId:19,onGround:true,gs:3,motion:'pushback',seenAt:t,...a}];
 assert.equal(speak(groundCase).length,0);
}
