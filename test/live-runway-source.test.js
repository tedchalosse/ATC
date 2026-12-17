'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {LiveRunwaySource}=require('../src/live-runway-source');
const base=1_800_000_000_000;
const cdg={icao:'LFPG',lat:49.0097,lon:2.5479};
const aircraft={hex:'ABCDEF',lat:49.01,lon:2.55,alt_baro:'ground',alt_geom:320,gs:80,track:265,baro_rate:-10,geom_rate:-20,seen_pos:.6,flight:'CONFIDENTIAL',r:'F-XXXX',squawk:'1234'};
const json=(d,status=200,headers={})=>new Response(JSON.stringify(d),{status,headers:{'content-type':'application/json',...headers}});
test('point public à rayon fixe, données fraîches minimisées, et trafic militaire identifié écarté',async()=>{
  let url,options;
  const s=new LiveRunwaySource({now:()=>base,fetcher:async(...a)=>{
    [url,options]=a;
    return json({now:base,ac:[aircraft,aircraft,{...aircraft,hex:'a10000',dbFlags:1},{...aircraft,hex:'missing-seen',seen_pos:undefined},{...aircraft,hex:'0abc01',seen_pos:55}]});
  }});
  const result=await s.sample(cdg);
  assert.equal(url,'https://api.adsb.lol/v2/point/49.00970/2.54790/10');
  assert.equal(options.redirect,'error');
  assert.deepEqual(result,{status:'ok',observedAt:base,aircraft:[{hex:'abcdef',lat:49.01,lon:2.55,alt_baro:'ground',alt_geom:320,gs:80,track:265,baro_rate:-10,geom_rate:-20,seen_pos:.6}]});
});
test('un seul appel simultané, deux secondes globales et 90 s par aéroport, sans recyclage de trame',async()=>{
  let t=base, resolve, calls=0;
  const other={...cdg,icao:'LFPO'};
  const s=new LiveRunwaySource({now:()=>t,fetcher:async()=>{
    calls++; if(calls===1)return new Promise(r=>resolve=r);
    return json({ac:[]});
  }});
  const p=s.sample(cdg);
  assert.equal((await s.sample(other)).status,'cooldown');
  resolve(json({ac:[]}));await p;
  assert.equal((await s.sample(other)).status,'cooldown');
  t+=2000;assert.equal((await s.sample(other)).status,'ok');
  t+=2000;assert.deepEqual(await s.sample(cdg),{status:'cooldown',aircraft:[],observedAt:null});
  t+=86_000;assert.equal((await s.sample(cdg)).status,'ok');
  assert.equal(calls,3);
});
test('429 respecte Retry-After y compris sous forme de date, à travers les aéroports',async()=>{
  let t=base, calls=0;
  const s=new LiveRunwaySource({now:()=>t,fetcher:async()=>{
    calls++; return calls===1?json({},429,{'retry-after':'1200'}):calls===2?json({},429,{'retry-after':new Date(t+300_000).toUTCString()}):json({ac:[]});
  }});
  assert.equal((await s.sample(cdg)).status,'rate-limited');
  t+=300_000;assert.equal((await s.sample({...cdg,icao:'LFPO'})).status,'rate-limited');
  t+=900_000;assert.equal((await s.sample(cdg)).status,'rate-limited');assert.equal(calls,2);
  t+=299_999;assert.equal((await s.sample(cdg)).status,'rate-limited');
  t++;assert.equal((await s.sample(cdg)).status,'ok');
});
test('ignore contenu invalide, corps trop grands et ancien timestamp ; pas de rafale après erreur',async()=>{
  const answers=[
    json({now:base-61_000,ac:[aircraft]}),
    json({ac:[],large:'x'.repeat(200_000)}),
    new Response('hello',{status:200,headers:{'content-type':'text/html'}}),
    json({no:'aircraft'})
  ];
  let t=base,calls=0;
  const s=new LiveRunwaySource({now:()=>t,fetcher:async()=>answers[calls++]});
  for(let i=0;i<4;i++){assert.equal((await s.sample({...cdg,icao:'LF0'+i})).status,'unavailable');t+=14_999;assert.equal((await s.sample(cdg)).status,'cooldown');t++;}
  assert.equal(calls,4);
  assert.equal((await s.sample({...cdg,lon:Infinity})).status,'unavailable');
});
test('budget local 400 par jour sans clé, réarmé au prochain jour UTC',async()=>{
  let t=base,calls=0;
  const s=new LiveRunwaySource({now:()=>t,fetcher:async()=>{calls++;return json({ac:[]});}});
  for(let i=0;i<400;i++){assert.equal((await s.sample({...cdg,icao:'L'+i.toString(36).toUpperCase().padStart(3,'0')})).status,'ok');t+=2_000;}
  assert.equal((await s.sample(cdg)).status,'rate-limited');
  assert.equal(calls,400);
  t=(Math.floor(t/86_400_000)+1)*86_400_000;
  assert.equal((await s.sample(cdg)).status,'ok');
});
