'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const M=require('../renderer/microphone'),PTT=require('../src/ptt-recognition'),{Voice}=require('../src/voice');
const sine=(n,r=48000,amp=.2,f=800)=>Float32Array.from({length:n},(_,i)=>Math.sin(i*2*Math.PI*f/r)*amp);
const mock=()=>{let stops=0,proc=null;const track={stop(){stops++}},stream={getTracks:()=>[track]};const node=()=>({connect(){return this},disconnect(){}});const c={state:'running',sampleRate:48000,destination:{},createMediaStreamSource:node,createGain:()=>({...node(),gain:{value:1}}),createScriptProcessor:()=>proc=node()};return {c,stream,stops:()=>stops,emit:data=>proc?.onaudioprocess?.({inputBuffer:{getChannelData:()=>data}})}};
test('PCM 16k mono header, correct duration, anti-alias downsample and quality classification',()=>{
 const a=sine(48000),w=M.wav(a,48000);assert(PTT.validWav(w));assert.equal(w.length,32044);
 const b=M.resample(sine(44100,44100),44100);assert.equal(b.length,16000);assert(M.stats(b).peak>.17);
 const high=M.resample(sine(48000,48000,.2,16000),48000);assert(M.stats(high).rms<.01);
 assert.equal(M.classify(new Float32Array(48000),48000).quality,'silent');
 assert.equal(M.classify(sine(100),48000).quality,'short');
 assert.equal(M.classify(sine(48000,48000,.01),48000).quality,'low');
 assert.equal(M.classify(new Float32Array(48000).fill(1),48000).quality,'clipped');
 assert.equal(M.deviceId('a123'),PTT.micId('a123'));assert.equal(M.deviceId('x/../../a'),'');
 assert.equal(PTT.validWav(w.slice(0,100)),false);assert.equal(PTT.validWav(new Uint8Array(10000)),false);
});
test('PTT early release closes late permission stream; no stale recording',async()=>{
 const x=mock();let resolve;const capture=M.createCapture({getContext:()=>x.c,getMedia:()=>new Promise(r=>resolve=r)});
 const pending=capture.start('');await Promise.resolve();assert.equal(capture.stop().code,'not-ready');resolve(x.stream);assert.equal((await pending).code,'cancelled');assert.equal(x.stops(),1);assert.equal(capture.active,false);
});
test('capture exact selected device, levels, release, quiet and maximum duration',async()=>{
 const x=mock();let options,levels=0,limits=0;
 const capture=M.createCapture({getContext:()=>x.c,getMedia:async o=>(options=o,x.stream)});
 assert.equal((await capture.start('preferred',()=>levels++,()=>limits++)).ok,true);assert.equal(options.audio.deviceId.exact,'preferred');assert.equal(options.video,false);
 x.emit(sine(24000));assert.equal(levels,1);const a=capture.stop();assert(a.ok&&PTT.validWav(a.wav));assert.equal(x.stops(),1);
 await capture.start('');x.emit(new Float32Array(24000));assert.equal(capture.stop().code,'silent');assert.equal(x.stops(),2);
 await capture.start('',()=>{},()=>limits++);x.emit(new Float32Array(48000*31));assert.equal(limits,1);assert.equal(capture.stop().code,'limit');assert.equal(x.stops(),3);
});
test('Azure detailed non-success results never expose transcript; locale, errors, no credentials or recording saved',async()=>{
 let answer,request;
 const v=new Voice('unused-test-dir',{fetch:async(url,options)=>{request={url,options};if(answer instanceof Error)throw answer;return answer;}});
 assert.equal((await v.listenDetailed(new Uint8Array(),'fr')).status,'key-missing');v.setKey('fixture-key','francecentral');
 for(const [status,expected] of [['Success','success'],['NoMatch','no-match'],['InitialSilenceTimeout','initial-silence'],['BabbleTimeout','noise'],['Error','service-error'],['???','invalid-response']]){
  answer={ok:true,json:async()=>({RecognitionStatus:status,DisplayText:'Mock words',secret:'Do not expose'})};
  const r=await v.listenDetailed(M.wav(sine(24000),48000),'fr');assert.equal(r.status,expected);assert.equal(r.language,'fr-FR');assert.equal(r.text,expected==='success'?'Mock words':undefined);assert.equal(r.secret,undefined);
 }
 assert.match(request.url,/language=fr-FR/);answer={ok:false,status:429};assert.equal((await v.listenDetailed(new Uint8Array(),'en')).status,'quota');assert.match(request.url,/language=en-US/);
 answer={ok:false,status:401};assert.equal((await v.listenDetailed(new Uint8Array(),'en')).status,'key-refused');answer=Error('private');assert.equal((await v.listenDetailed(new Uint8Array(),'en')).status,'network');
});
test('main recognition fixes exact flight/station/locale before and after cloud request',async()=>{
 const ctl={station:'approach',stationAptKey:'arr',flightRevision:1,plan:{callsign:'LAT3146',origin:{icao:'LFPG'},dest:{icao:'ENGM'}},lang:()=> 'en',current:()=>({name:'Oslo Approach',freq:119.275,lang:'en'})};
 let calls=0;const voice={listenDetailed:async()=>{calls++;return {status:'success',text:'words',language:'en-US'};}},scope=PTT.context(ctl).scope,wav=M.wav(sine(24000),48000);
 assert.equal((await PTT.recognize({ctl,voice,wav,scope:'wrong',still:()=>true})).status,'scope-changed');assert.equal(calls,0);
 assert.equal((await PTT.recognize({ctl,voice,wav:new Uint8Array(10),scope,still:()=>true})).status,'invalid-audio');assert.equal(calls,0);
 assert.equal((await PTT.recognize({ctl,voice,wav,scope,still:()=>false})).status,'scope-changed');
 const ok=await PTT.recognize({ctl,voice,wav,scope,still:s=>s===scope});assert.equal(ok.text,'words');assert.equal(ok.scope,scope);
 ctl.flightRevision++;assert.notEqual(PTT.context(ctl).scope,scope);
});
