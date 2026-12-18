'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Controller } = require('../src/controller');
const { ClearanceAudio } = require('../src/clearance-audio');
const { Liaison } = require('../src/liaison');
const plan = () => ({callsign:'LAT5799',origin:{icao:'LFPG',runway:'09R'},dest:{icao:'LFBD'},sid:'LGL6G',aircraft:'A320',initialFl:290,fixes:[],steps:[]});

test('la radio ATC expose chaque clairance exacte en attente, puis la libère après la lecture', () => {
  const ctl = new Controller({settings:{lang:'fr'},delay:0});
  let counter=0;
  ctl.setPlan(plan());
  const a = new ClearanceAudio(ctl,{now:()=>12345,id:()=>String(++counter)});
  const liaison = new Liaison({ctl,version:'test',clearanceAudio:a});
  const markers=[];
  ctl.on('tx', m => {
    if (m.purpose === 'initial-clearance') markers.push(a.begin());
  });
  assert.equal(liaison.etat().initialClearanceAudio,null);
  ctl.giveClearance();
  assert.deepEqual(markers,['1']);
  const initial=liaison.etat().initialClearanceAudio;
  assert.equal(initial.at,12345);
  assert.equal(initial.clearedFt,10000);
  assert.equal(initial.status,'pending');
  assert.equal(a.finish('1','audio'),false); // avant envoi à la fenêtre
  assert.ok(a.deliver('1','audio'));
  assert.equal(a.finish('1','text'),false); // accusé du mauvais mode
  assert.equal(liaison.etat().initialClearanceAudio.status,'pending');
  assert.ok(a.finish('1','audio'));
  assert.deepEqual(liaison.etat().initialClearanceAudio,{...initial,status:'complete',mode:'audio'});
  assert.equal(a.finish('1','failed'),false); // idempotent
  ctl.giveClearance();
  assert.equal(a.finish('1','audio'),false);
  assert.equal(liaison.etat().initialClearanceAudio.status,'pending');
  assert.ok(a.deliver('2','text'));
  assert.ok(a.finish('2','text'));
  assert.equal(liaison.etat().initialClearanceAudio.mode,'text');
  ctl.setPlan(plan());
  assert.equal(liaison.etat().initialClearanceAudio,null);
});
test('une lecture interrompue n’autorise pas le réglage', () => {
  const ctl = {plan:{},clearancePlan:{},clearedFt:7000,weather:()=>({qnh:1007})};
  const a = new ClearanceAudio(ctl);
  const id=a.begin();
  assert.equal(a.view().depQnh,1007);
  assert.ok(a.deliver(id,'audio'));
  a.abortPending();
  assert.equal(a.view().status,'failed');
  assert.equal(a.finish(id,'audio'),false);
  ctl.clearancePlan=null;
  assert.equal(a.view(),null);
});
const audioJs=fs.readFileSync(path.join(__dirname,'../renderer/audio.js'),'utf8');
function rendererWithAudio({invalid=false}={}) {
  const sources=[];
  class Context {
    currentTime=0;
    state='running';
    async decodeAudioData() { if (invalid) throw Error('audio corrompu'); return {}; }
    createBufferSource() { const n={connect(){},start(){},stop(){this.stopped=true;this.onended?.();}};sources.push(n);return n; }
  }
  const window={AudioContext:Context,OutputVolume:{output:()=>({})}};
  vm.runInNewContext(audioJs,{window,console:{log(){}},atob,setTimeout:(f)=>queueMicrotask(f)});
  window.Radio.setEffect(false);
  return {radio:window.Radio,sources};
}
test('le vrai lecteur radio ne confirme pas à la mise en file ou au démarrage audio', async () => {
  const {radio,sources}=rendererWithAudio();
  const events=[];
  radio.onStart(()=>events.push('start'));
  radio.play({kind:'atc',audio:'WA==',done:x=>events.push(x)});
  await new Promise(setImmediate);
  assert.deepEqual(events,['start']);
  assert.equal(sources.length,1);
  sources[0].onended(); // fin du buffer Web Audio
  await new Promise(setImmediate);
  assert.deepEqual(events,['start','audio']);
});
test('le vrai lecteur distingue texte affiché et échec du décodage audio', async () => {
  const {radio}=rendererWithAudio({invalid:true});
  const events=[];
  radio.onStart(()=>events.push('start'));
  radio.play({kind:'atc',audio:'WA==',done:x=>events.push(x)});
  radio.play({kind:'atc',audio:null,done:x=>events.push(x)});
  await new Promise(setImmediate);
  assert.deepEqual(events,['start','failed','start','text']);
});

test('un appui PTT interrompt la voix IA et écarte les messages IA pendant la transcription', async () => {
  const {radio,sources}=rendererWithAudio();
  const events=[];
  radio.onStart(msg=>events.push(msg.name));
  radio.play({kind:'ai',name:'ia en cours',audio:'WA==',done:x=>events.push(x)});
  await new Promise(setImmediate);
  radio.play({kind:'atc-ai',name:'ia en attente',audio:null});
  radio.beginPtt();
  radio.play({kind:'ai',name:'ia pendant PTT',audio:null});
  radio.play({kind:'atc',name:'contrôleur',audio:null,done:x=>events.push(x)});
  await new Promise(setImmediate);
  assert.equal(sources[0].stopped,true);
  assert.deepEqual(events,['ia en cours','failed']);
  radio.endPttCapture();
  radio.play({kind:'ai',name:'ia pendant transcription',audio:null});
  await new Promise(setImmediate);
  assert.deepEqual(events,['ia en cours','failed','contrôleur','text']);
  radio.releasePtt();
  radio.play({kind:'ai',name:'ia future',audio:null});
  await new Promise(setImmediate);
  assert.equal(events.at(-1),'ia future');
});
