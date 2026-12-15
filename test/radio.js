'use strict';
const assert = require('node:assert/strict');
const { Controller } = require('../src/controller');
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
assert.deepEqual(clearanceMessages.map(x => x.kind), ['ai','atc-ai','ai']);
assert.match(clearanceMessages[0].text, /request IFR clearance to LFPG/);
assert.match(clearanceMessages[1].text, /cleared to LFPG/);
assert.match(clearanceMessages[1].text, /runway 27R/);
assert.match(clearanceMessages[1].text, /initial climb 5000 feet/);
assert.match(clearanceMessages[1].text, /squawk [0-7]{4}/);
assert.match(clearanceMessages[2].text, /cleared to LFPG/);
assert.doesNotMatch(clearanceMessages[1].text, /ready to copy|advise ready to copy/);
assert.equal(speak(clear).length, 0, 'pas de deuxieme clairance pour le meme avion');

assert.equal(require('../src/phrases').airport('LEBL','fr').say,'Barcelone');

const PP = require('../src/phrases');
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
assert.deepEqual(spanishMessages.map(x=>x.kind),['ai','atc-ai','ai']);
for(const message of spanishMessages){
  assert.match(message.text,/LEBL/,'le code reste visible');
  assert.match(message.say,/Barcelona/,'nom anglais sur fréquence anglaise');
  assert.doesNotMatch(message.say,/\bLEBL\b/,'la voix ne lit pas le code brut');
}
const madrid = setup('clearance', { ...dep, to: 'LEMD', onGround: true, gs: 0 });
madrid.depRwy = {name:'27R'};
assert(speak(madrid).every(m=>m.say.includes('Madrid')));
const french = setup('clearance',{...dep,to:'LEBL',onGround:true,gs:0});
french.dep={icao:'LFPG',name:'Paris Charles de Gaulle',lat:49.01,lon:2.55,freqs:[]};
french.stationAptKey='dep';
french.aircraft[0].from='LFPG';
french.aircraft[0].lat=49.01;
french.aircraft[0].lon=2.55;
french.depRwy={name:'26R'};
const frenchMessages=speak(french);
assert.deepEqual(frenchMessages.map(x=>x.kind),['ai','atc-ai','ai']);
assert(frenchMessages.every(m=>m.say.includes('Barcelone')),'nom français sur fréquence française');


const missingRunway = setup('clearance', { ...dep, to: 'LFPG', onGround: true, gs: 0 });
assert.equal(speak(missingRunway).length, 0, 'sans piste connue, ne pas inventer la clairance');
assert.match(speak(setup('ground', { onGround: true, gs: 10 }))[0].text, /parking/);
assert.match(speak(setup('departure', { ...dep, cruise: 32000 }))[0].text, /request climb/);
assert.match(speak(setup('departure', { ...dep, alt: 13000 }))[0].text, /contact London/);
assert.match(speak(setup('approach'))[0].text, /descente/);
assert.match(speak(setup('approach', { alt: 3000 }))[0].text, /contactez.*Tour/);
const c = setup('center', { alt: 20000, cruise: 30000, to: 'LFMN' });
c.centerCur = 'Paris';
const first = speak(c);
assert.deepEqual(first.map(x => x.kind), ['ai','atc-ai','ai']);
assert.match(first[0].text, /montée.*300/);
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
  console.log('OK radio IA FR/EN, voix, transferts, cadence, priorité audio et filtrage');
})().catch(err=>{console.error(err); process.exitCode=1;});

const sameChannel = setup('center', { alt: 35000 });
sameChannel.centerCur = 'Lisboa';
assert(speak(sameChannel).length);
t += 180000;
assert.equal(speak(sameChannel).length, 0, 'pas de deuxième présentation sur le même canal');
sameChannel.centerCur = 'Canarias';
assert(speak(sameChannel).length, 'nouvelle présentation après transfert');
