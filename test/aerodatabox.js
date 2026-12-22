'use strict';
// Synthetic fixture only, not a provider dataset.
const assert=require('node:assert/strict');
const {AeroDataBox,summarize,aircraftType,DAILY}=require('../src/aerodatabox');
const now=Date.parse('2026-12-22T18:35:00Z');
const mk=(number,cs,over={})=>({number,callSign:cs,codeshareStatus:'IsOperator',status:'Expected',aircraft:{model:'Airbus A320'},airline:{icao:'ZZZ'},departure:{scheduledTime:{utc:'2026-12-22 19:00Z'},quality:['Basic']},arrival:{airport:{icao:'ZZZA'},quality:['Basic']},...over});
const body={departures:[mk('ZZ 101','ZZZ101'),mk('ZZ 101','ZZZ101'),mk('ZZ 102',undefined),mk('ZZ 103','ZZZ103',{codeshareStatus:'IsCodeshared'}),mk('ZZ 104','ZZZ104',{codeshareStatus:'Unknown'}),mk('ZZ 105','ZZZ105',{status:'CanceledUncertain'}),mk('ZZ 106','ZZZ106',{status:'Diverted'}),mk('ZZ 107','ZZZ107',{status:'Unknown'}),mk('ZZ 108','ZZZ108',{aircraft:{model:'Boeing 737'}}),mk('ZZ 109','ZZZ109',{departure:{airport:{icao:'ZZZX'},scheduledTime:{utc:'2026-12-22 19:00Z'}}})],arrivals:[]};
(async()=>{
 assert.equal(aircraftType('Airbus A320'),'A320');assert.equal(aircraftType('Airbus A320neo'),'A20N');assert.equal(aircraftType('Boeing 737 MAX 8'),'B38M');assert.equal(aircraftType('Boeing 737'),null);
 const v=summarize(body,'LFQQ',now,()=>true);assert.equal(v.counts.departures,10);assert.equal(v.counts.operators,8);assert.equal(v.counts.codeshared,1);assert.equal(v.counts.unknownCodeshare,1);assert.equal(v.counts.cancelled,2);assert.equal(v.counts.unknownStatus,1);assert.equal(v.counts.duplicates,1);assert.equal(v.counts.eligible,1);assert.equal(v.counts.installed,1);assert.equal(v.rows.find(r=>r.number==='ZZ102').cs,null);assert(!v.rows.some(r=>r.number==='ZZ109'||r.number==='ZZ104'));
 assert(!JSON.stringify(v).includes('modeS'));assert(!JSON.stringify(v).includes('reg'));
 let enabled=false,key='',time=now,calls=0,used=0,reply=()=>Response.json(body);
 const adb=new AeroDataBox({enabled:()=>enabled,key:()=>key,clock:()=>time,reserve:()=>used<DAILY?(used++,true):false,fetcher:async(url,opt)=>{
  calls++;assert.equal(new URL(url).hostname,'aerodatabox.p.rapidapi.com');assert.equal(new URL(url).pathname,'/flights/airports/icao/LFQQ');assert.equal(new URL(url).searchParams.get('withCodeshared'),'false');assert.equal(new URL(url).searchParams.get('withLocation'),'false');assert.equal(new URL(url).searchParams.get('direction'),'Both');assert.equal(opt.redirect,'error');assert.equal(opt.headers['X-RapidAPI-Key'],key);return reply();
 }});
 assert.equal((await adb.test('LFQQ')).status,'disabled');enabled=true;assert.equal((await adb.test('LFQQ')).status,'key-required');key='synthetic-key';assert.equal((await adb.test('https://bad')).status,'airport');assert.equal(calls,0);
 const one=await adb.test('LFQQ');assert.equal(one.status,'ok');assert.equal(one.cached,false);assert.equal(calls,1);assert.equal((await adb.test('LFQQ')).cached,true);assert.equal(calls,1);
 adb.reset();assert.equal((await adb.test('LFQQ')).status,'cooldown');time+=91000;reply=()=>new Response(null,{status:429,headers:{'retry-after':'120'}});assert.equal((await adb.test('LFQQ')).status,'rate-limited');time+=91000;assert.equal((await adb.test('LFQQ')).status,'cooldown');
 time+=31000;reply=()=>new Response(null,{status:403});assert.equal((await adb.test('LFQQ')).status,'key-refused');time+=91000;reply=()=>{throw Error('Never return this secret synthetic-key')};const refused=await adb.test('LFQQ');assert.deepEqual(refused,{status:'unavailable'});time+=91000;assert.equal((await adb.test('LFQQ')).status,'budget');assert.equal(calls,DAILY);
 assert.equal(JSON.stringify(one).includes(key),false);
 adb.reset();
 // A key change while the single request is in flight must not retain
 // results obtained using the previous key. A malformed response is safe.
 let settle;let k='synthetic-key-one';
 const pending=new AeroDataBox({enabled:()=>true,key:()=>k,reserve:()=>true,clock:()=>now,fetcher:()=>new Promise(r=>settle=r)});
 const req=pending.test('LFQQ');assert.equal((await pending.test('LFQQ')).status,'busy');k='synthetic-key-two';pending.reset();settle(Response.json(body));
 assert.equal((await req).status,'disabled');assert.equal(pending.cache,null);
 const invalid=new AeroDataBox({enabled:()=>true,key:()=>k,reserve:()=>true,clock:()=>now,fetcher:async()=>Response.json({departures:{bad:true}})});
 assert.equal((await invalid.test('LFQQ')).status,'unavailable');
 console.log('AeroDataBox : FIDS manuel, fenêtre, filtres, modèle explicite, doublons, cache, quota, erreurs et confidentialité.');
})().catch(e=>{console.error(e);process.exitCode=1;});
