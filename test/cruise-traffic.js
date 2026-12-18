'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const {CruiseTraffic,admitted}=require('../src/cruise-traffic');
const {LiveRunwaySource}=require('../src/live-runway-source');
const {Sim,explain}=require('../src/sim');
const {SimConnectDataType,SimConnectConstants}=require('node-simconnect');
const {Engine}=require('../src/engine');
(async()=>{
  let t=Date.UTC(2026,11,18,21);
  const base={lat:48.31,lon:4.88,alt:33000,gs:450,track:110,onGround:false};
  const user=()=>({...base,at:t,simTime:t});
  const sample=(callsign,d=29)=>({...geo.dest(base,5,d),hex:'39ff12',flight:callsign,
    gs:460,track:105,alt_baro:35000,seen_pos:1,baro_rate:0,t:'A359'});
  const valid=sample('AFR92A'), blocked=sample('JAL041',30);
  assert(admitted(valid,t,user(),t,60));
  for (const bad of [sample('AFR92A',4),sample('N123AB'),{...valid,seen_pos:15},{...valid,baro_rate:901},
    {...valid,alt_baro:'ground'},{...valid,gs:999}]) assert(!admitted(bad,t,user(),t,60));
  assert(!admitted(valid,t-29000,user(),t,60));

  const live=new Map(), requested=[], created=[], removed=[], calls=[], logs=[];
  let samples=0;
  let id=80;
  const sim={objects:()=>live,createGuidedCruise:async(title,c)=>{created.push(c);return ++id;},
    setCruiseWaypoints:async(id,waypoints)=>requested.push({id,waypoints}),
    remove:async id=>{removed.push(id);live.delete(id);}};
  const c=new CruiseTraffic({sim,source:{sampleCruise:async()=>{samples++;return {
    status:'ok',aircraft:[valid,blocked,{...valid,flight:'BAW834'}],observedAt:t
  }}},model:()=>({title:'airliner'}),log:s=>logs.push(s),announce:(...x)=>calls.push(x)});
  const turn=(extra={})=>c.tick({user:user(),now:t,maxAi:15,radiusNm:120,density:100,enabled:true,
    blocked:new Set(['JAL041','BAW834']),allowRadio:true,...extra});
  await turn({enabled:false});
  await turn({user:{...user(),onGround:true}});
  await turn({user:{...user(),simTime:t-86400000}});
  await turn({maxAi:2,scheduled:2});
  assert.equal(samples,0);
  await turn();
  assert.equal(samples,1);assert.equal(c.count(),1);assert.equal(requested[0].id,81);
  assert.equal(created[0].callsign,'AFR92A');assert.equal(requested[0].waypoints[0].alt,35000);
  assert.equal(c.aircraft(t).length,0,'pas de contact fictif avant télémétrie');
  t+=26000;
  live.set(81,{...valid,alt:35000,pressureAlt:35000,onGround:false,at:t});
  await turn();
  assert.equal(c.aircraft(t).length,1);assert.equal(c.rows(t)[0].source,'adsb');
  assert.equal(requested[1].id,81);assert.equal(requested[1].waypoints[0].alt,36000);
  assert.equal(c.aircraft(t)[0].assignedPressureAlt,36000);
  assert.deepEqual(calls,[['AFR92A',36000,35000]]);
  assert(!logs.some(x=>x.includes('niveau confirmé')));
  t+=24000;
  live.set(81,{...valid,alt:36005,pressureAlt:36005,onGround:false,at:t});
  await turn();
  assert(logs.some(x=>x.includes('niveau confirmé FL360')));
  assert.equal(c.aircraft(t+10000).length,0,'pas de télémétrie périmée');
  await turn({enabled:false});
  assert.deepEqual(removed,[81]);

  const sourceCalls=[];
  const source=new LiveRunwaySource({now:()=>t,fetcher:async(url)=>{
    sourceCalls.push(url);
    return new Response(JSON.stringify({now:t,ac:[
      {...valid,flight:' AFR92A '},{...blocked,hex:'a12bde',dbFlags:8}
    ]}),{headers:{'content-type':'application/json'}});
  }});
  const snapshot=await source.sampleCruise(user(),60);
  assert.equal(snapshot.status,'ok');assert.equal(snapshot.aircraft.length,1);
  assert.equal(snapshot.aircraft[0].flight,'AFR92A');
  assert.match(sourceCalls[0],/\/48\.30000\/4\.90000\/66$/);
  assert.equal((await source.sampleCruise(user(),60)).status,'cooldown');
  assert.equal(sourceCalls.length,1);

  const bridge=new Sim(), packets=[];
  bridge.handle={aICreateNonATCAircraft(title,tail,init,req){
    packets.push({title,tail,init,req});
    setImmediate(()=>{const p=bridge.pending.get(req);bridge.pending.delete(req);clearTimeout(p.timer);
      bridge.objReq.set(95,4);p.resolve(95);});
    return 7;
  },addToDataDefinition(...args){packets.push(args);},setDataOnSimObject(...args){packets.push(args);return 8;}};
  const sc=await bridge.createGuidedCruise('Test aircraft',created[0]);
  assert.equal(sc,95);assert.equal(packets[0].init.onGround,false);assert.equal(packets[0].init.altitude,35000);
  await bridge.setCruiseWaypoints(sc,requested[1].waypoints);
  assert.deepEqual(packets[1],[5,'AI WAYPOINT LIST','number',SimConnectDataType.WAYPOINT]);
  assert.equal(packets[2][1],95);assert.equal(packets[2][2][0].altitude,36000);
  assert.equal(packets[2][2][0].flags,SimConnectConstants.WAYPOINT_COMPUTE_VERTICAL_SPEED);
  assert(Number.isInteger(packets[2][2][0].flags),'flag SDK renseigné');
  await assert.rejects(bridge.setCruiseWaypoints(0,requested[1].waypoints));
  assert.match(explain('CREATE_OBJECT_FAILED'),/CREATE_OBJECT_FAILED/);
  assert.match(explain('OBJECT_OUTSIDE_REALITY_BUBBLE'),/hors zone active/);

  let position;
  const eng=new Engine({sim:{createEnroute:async(a,b,c,d,pos)=>{position=pos;return 3;}},models:null,
    plans:()=>({path:'test',waypoints:4,cruise:34000}),airports:{ABCD:base,EFGH:geo.dest(base,100,1200)}});
  eng.titleFor=()=>({title:'TEST'});
  assert(await eng.spawn({from:'ABCD',to:'EFGH',id:'1',callsign:'LAT321',dep:t-300000,arr:t+300000},'vol',t,t));
  assert.equal(position,2.5);
  console.log('Croisière : source locale, prévention des doublons, objet réel, route et niveau relu OK (SimConnect simulé)');
})().catch(err=>{console.error(err);process.exitCode=1;});
