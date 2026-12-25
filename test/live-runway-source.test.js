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

const hub={...cdg,alt:390};
const nearGround={...aircraft,hex:'a10001',flight:'LAT123',t:'A320',gs:3,true_heading:265};
const approach={...aircraft,hex:'a10002',lat:49.01,lon:2.83,flight:'AFR345',t:'A320',alt_baro:5000,alt_geom:5100,gs:190,baro_rate:-600,geom_rate:-600};
test('shared airport opt-in: one actual 29 NM report serves two disjoint modes, same observed timestamp and budget',async()=>{
  let t=base,calls=0,urls=[];
  const raw=[nearGround,nearGround,approach,{...nearGround,hex:'a10003',lat:49.3},{...nearGround,hex:'a10004',dbFlags:1},
    {...nearGround,hex:'a10005',flight:'LAT555'},{...approach,hex:'a10005',flight:'LAT555'}];
  const s=new LiveRunwaySource({now:()=>t,fetcher:async(url)=>{calls++;urls.push(url);return json({now:t,ac:raw});}});
  s.setSharedAirport(hub.icao);
  const g=await s.sampleGround(hub);assert.equal(g.status,'ok');assert.equal(g.reused,false);assert.equal(g.shared,true);
  assert.deepEqual(g.aircraft.map(a=>a.hex),['a10001']);assert.equal(g.aircraft[0].true_heading,265);
  assert.equal(g.observedAt,base);assert.equal(g.groundReceived,4);assert.ok(g.presentHex.includes('a10005'));
  t+=4000;const a=await s.sampleTerminal(hub);
  assert.equal(a.observedAt,base);assert.equal(a.reused,true);assert.deepEqual(a.aircraft.map(a=>a.hex),['a10002']);
  assert.equal(calls,1);assert.equal(urls[0],'https://api.adsb.lol/v2/point/49.00970/2.54790/29');
  assert.equal((await s.sampleTerminal(hub)).status,'cooldown');assert.equal(calls,1);
  const {departures,...diagnostics}=s.diagnostics();assert.deepEqual(diagnostics,{sharedAirport:'LFPG',sharedRequests:1,sharedReuses:1,used:1,limit:400,limited:false,sharedPaused:false,lastSharedAt:base});assert.equal(departures.transitions,0);assert.equal(departures.frameAt,base);
  t+=41_000;const term=await s.sampleTerminal(hub);assert.equal(term.reused,false);const ground=await s.sampleGround(hub);assert.equal(ground.reused,true);assert.equal(term.observedAt,ground.observedAt);assert.equal(calls,2);
});
test('unshared mode retains radius 5/29 and per-mode source rate; opt-out invalidates shared snapshot',async()=>{
  let t=base,calls=0,urls=[];const s=new LiveRunwaySource({now:()=>t,fetcher:async(url)=>{calls++;urls.push(url);return json({now:t,ac:[nearGround,approach]});}});
  const g=await s.sampleGround(hub);assert.equal(g.shared,undefined);assert.ok(urls[0].endsWith('/5'));t+=2000;
  assert.equal((await s.sampleTerminal(hub)).status,'ok');assert.ok(urls[1].endsWith('/29'));
  t+=2000;s.setSharedAirport('LFPG');await s.sampleGround(hub);
  s.setSharedAirport(null);t+=2000;
  assert.equal((await s.sampleTerminal(hub)).status,'cooldown');assert.equal(calls,3);
  assert.equal(s.diagnostics().sharedAirport,null);assert.equal(s.diagnostics().lastSharedAt,null);
});
test('never recycle stale shared observation, provider timestamp mandatory, scope and epoch isolated even in flight',async()=>{
  let t=base,calls=0,resolve;
  const s=new LiveRunwaySource({now:()=>t,fetcher:async()=>{calls++;if(calls===1)return new Promise(r=>resolve=r);return json({now:t,ac:[nearGround,approach]});}});
  s.setSharedAirport('LFPG');const p=s.sampleGround(hub);assert.equal((await s.sampleTerminal(hub)).status,'cooldown');
  s.setSharedAirport(null);s.setSharedAirport('LFPG');resolve(json({now:t,ac:[nearGround,approach]}));assert.equal((await p).status,'cooldown');assert.equal(s.diagnostics().lastSharedAt,null);
  t+=45000;await s.sampleGround(hub);t+=16000;assert.equal((await s.sampleTerminal(hub)).status,'cooldown');assert.equal(s.diagnostics().sharedReuses,0);
  s.setSharedAirport('LFPO');t+=2000;const other={...hub,icao:'LFPO'};assert.equal((await s.sampleTerminal(other)).status,'ok');assert.equal(s.diagnostics().lastSharedAt,t);
});
test('broad source failure pauses sharing, uses narrow fallback after existing cooldown, honors global 429',async()=>{
  let t=base,calls=0,urls=[];
  const s=new LiveRunwaySource({now:()=>t,fetcher:async(url)=>{calls++;urls.push(url);if(calls===1)return json({ac:[]});if(calls===3)return json({},429,{'retry-after':'1200'});return json({now:t,ac:[nearGround,approach]});}});
  s.setSharedAirport('LFPG');assert.equal((await s.sampleGround(hub)).status,'unavailable');assert.equal(s.diagnostics().sharedPaused,true);
  assert.equal((await s.sampleTerminal(hub)).status,'cooldown');t+=15000;assert.equal((await s.sampleGround(hub)).status,'ok');assert.ok(urls[1].endsWith('/5'));
  t+=2000;assert.equal((await s.sampleTerminal(hub)).status,'rate-limited');assert.equal(s.diagnostics().limited,true);assert.equal((await s.sampleGround(hub)).status,'rate-limited');assert.equal(calls,3);
});

test('representative hub cadence 0–92 s: five independent reads become three shared reads, no lost views',async()=>{
  async function run(shared){
    let t=base,calls=0;const s=new LiveRunwaySource({now:()=>t,fetcher:async()=>{calls++;return json({now:t,ac:[nearGround,approach]});}});
    if(shared)s.setSharedAirport(hub.icao);
    const out=[];
    for(const [offset,role] of [[0,'ground'],[2000,'terminal'],[45000,'ground'],[90000,'ground'],[92000,'terminal']]){
      t=base+offset;const r=role==='ground'?await s.sampleGround(hub):await s.sampleTerminal(hub);assert.equal(r.status,'ok');out.push(r.aircraft.map(a=>a.hex));
    }
    return {calls,out};
  }
  const separate=await run(false),shared=await run(true);
  assert.equal(separate.calls,5);assert.equal(shared.calls,3);assert.deepEqual(shared.out,separate.out);
});
