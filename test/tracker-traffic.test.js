'use strict';
const assert=require('node:assert/strict'),{test}=require('node:test');
const T=require('../src/tracker-traffic'),{Liaison}=require('../src/liaison');
const now=1798000000000,plan={callsign:'LAT5486',origin:{icao:'LFQQ'},dest:{icao:'LFPG'},generatedAt:now-600000};
const own={lat:50.56,lon:3.09,alt:150,gs:6,onGround:true,at:now-450,azureKey:'secret'};
const air={lat:50.57,lon:3.1,alt:8000,gs:250,hdg:120,onGround:false,at:now-500,seenAt:now-500,callsign:'AFR45P',objectId:11,source:'adsb',apiKey:'secret'};
const ground={...air,objectId:12,callsign:'EZY32',source:'adsb-ground',alt:150,gs:0,onGround:true};
const history={...ground,objectId:13,callsign:'KLM88',source:'adsb-history',historical:true};
const aircraft=[air,ground,history,{...air,objectId:14,callsign:'OLD',seenAt:now-10000},{...air,objectId:15,source:'schedule'},{...air,objectId:16,callsign:plan.callsign}];
const frame=T.makeFrame({plan,own,aircraft,now,enabled:true,connected:true});
const handle={},opts={plan,revision:7,handle,enabled:true,connected:true,now,options:{adsb:true,'adsb-ground':true,'adsb-history':true}};
const cache={plan,revision:7,handle,frame};
test('exports only actual fresh confirmed observed MSFS aircraft and minimal fields',()=>{
 assert.equal(frame.traffic.length,3);assert.equal(frame.traffic.find(a=>a.callsign==='KLM88').historical,true);
 assert(!JSON.stringify(frame).includes('secret'));assert.equal(T.readFrame(cache,opts).traffic.length,3);
 const r=T.readFrame(cache,{...opts,options:{adsb:true}});assert.deepEqual(r.traffic.map(a=>a.callsign),['AFR45P']);
 assert.equal(T.readFrame(cache,{...opts,revision:8}).status,'stale');
 assert.equal(T.readFrame(cache,{...opts,plan:{...plan}}).status,'stale');
 assert.equal(T.readFrame(cache,{...opts,connected:false}).status,'stale');
 assert.equal(T.readFrame(cache,{...opts,handle:{}}).status,'stale');
 assert.equal(T.readFrame(cache,{...opts,enabled:false}).status,'disabled');
 assert.equal(T.readFrame(cache,{...opts,now:now+6000}).status,'stale');
});
test('local GET routing rejects foreign origin, host rebinding, remote IP, POST; never marks Copilote connected',()=>{
 let called=0;const ctl={lastUser:own,plan};const l=new Liaison({ctl,version:'test',now:()=>now,isLive:()=>true,chartsTraffic:()=>{called++;return frame}});
 const get=({headers={host:'127.0.0.1:47820'},method='GET',addr='127.0.0.1'}={})=>{
  let code,body;l.handle({method,url:'/tracker/traffic',headers,socket:{remoteAddress:addr}},{writeHead(n){code=n},end(s){body=JSON.parse(s)}});return {code,body};
 };
 assert.equal(get().body.traffic.length,3);assert.equal(called,1);assert.equal(l.connected,false);assert.equal(l.lastSeen,0);
 assert.equal(get({headers:{host:'evil.test'}}).code,403);assert.equal(get({headers:{host:'127.0.0.1:47820',origin:'https://evil.test'}}).code,403);
 assert.equal(get({addr:'10.0.0.4'}).code,403);assert.equal(get({method:'POST'}).code,404);assert.equal(called,1);
 ctl.lastUser={...own,at:now-10000};assert.equal(get().body.status,'stale');assert.equal(called,1);
});
