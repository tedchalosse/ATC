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
  assert(admitted({...valid,...geo.dest(base,5,12.5),gs:240},t,user(),t,60),'contact commercial plus lent sans relâcher la séparation');
  assert(!admitted({...valid,...geo.dest(base,5,9),gs:240},t,user(),t,60),'pas de création trop proche');
  const climb={...user(),alt:13000,gs:200};
  const low={...valid,alt_baro:19000,gs:285};
  assert(admitted(low,t,climb,t,60),'contact haut compatible pendant la montée');
  for (const bad of [sample('AFR92A',4),sample('N123AB'),{...valid,seen_pos:15},{...valid,baro_rate:901},
    {...valid,alt_baro:'ground'},{...valid,gs:999}]) assert(!admitted(bad,t,user(),t,60));
  let rejectedReason;assert(!admitted(valid,t-29000,user(),t,60,why=>rejectedReason=why));assert.equal(rejectedReason,'ancien');

  const trackStart=t;
  let moment=trackStart, available=true, spawn=0, drop=0;
  const trackObjects=new Map();
  const sustained=new CruiseTraffic({sim:{objects:()=>trackObjects,createGuidedCruise:async()=>++spawn,setCruiseWaypoints:async()=>{},remove:async id=>{drop++;trackObjects.delete(id);}},
   source:{sampleCruise:async()=>({status:'ok',aircraft:available?[valid]:[],observedAt:moment})},model:()=>({title:'airliner'})});
  const sustainedTick=async(minutes)=>{
    moment=trackStart+minutes*60000;
    for(const x of sustained.units.values())trackObjects.set(x.id,{...x.c,alt:x.c.alt,gs:x.c.gs,hdg:x.c.track,at:moment,onGround:false});
    await sustained.tick({user:{...base,at:moment,simTime:moment},now:moment,maxAi:1,radiusNm:60,density:100,enabled:true,allowRadio:false});
  };
  await sustainedTick(0);await sustainedTick(4);await sustainedTick(8);
  assert.equal(sustained.units.get(valid.flight)?.id,1);assert.equal(spawn,1);assert.equal(drop,0);assert.equal(sustained.sampleSummary.reconciled,1);
  available=false;await sustainedTick(12);await sustainedTick(16);
  assert.equal(drop,1,'contact non recoupé expiré');assert.equal(spawn,1,'aucun remplacement automatique');
  const live=new Map(), requested=[], created=[], removed=[], calls=[], readbacks=[], logs=[];
  let samples=0;
  let id=80;
  const sim={objects:()=>live,createGuidedCruise:async(title,c)=>{created.push(c);return ++id;},
    setCruiseWaypoints:async(id,waypoints)=>requested.push({id,waypoints}),
    remove:async id=>{removed.push(id);live.delete(id);}};
  const c=new CruiseTraffic({sim,source:{sampleCruise:async()=>{samples++;return {
    status:'ok',aircraft:[valid,blocked,{...valid,flight:'BAW834'}],observedAt:t
  }}},model:()=>({title:'airliner'}),log:s=>logs.push(s),announce:(...x)=>{calls.push(x);return 'same-sector';},readback:(...x)=>readbacks.push(x)});
  const turn=(extra={})=>c.tick({user:user(),now:t,maxAi:15,radiusNm:120,density:100,enabled:true,
    blocked:new Set(['JAL041','BAW834']),allowRadio:true,...extra});
  await turn({user:{...user(),alt:8500,gs:200}});
  let earlySamples=0;
  const early=new CruiseTraffic({sim,source:{sampleCruise:async()=>{earlySamples++;return {status:'ok',aircraft:[],observedAt:t};}},model:()=>null});
  await early.tick({user:climb,now:t,maxAi:15,radiusNm:60,density:100,enabled:true,allowRadio:false});
  assert.equal(earlySamples,1,'la source est consultée avant la croisière');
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
  assert.equal(c.aircraft(t)[0].assignedPressureAlt,null,'pas de confirmation après simple commande acceptée');
  assert.deepEqual(calls,[['AFR92A',36000,35000]]);
  assert.deepEqual(readbacks,[]);
  assert.equal(c.diagnostics(user(),t)[0].verticalStatus,'awaiting');
  const simulated=(alt,advance=5000, pressure=alt)=>{t+=advance;live.set(81,{...valid,alt,pressureAlt:pressure,onGround:false,at:t});};
  simulated(35100);await turn();
  await turn(); // même paquet
  assert.deepEqual(readbacks,[]);
  simulated(35250);await turn();
  assert.equal(c.aircraft(t)[0].assignedPressureAlt,36000);
  assert.deepEqual(readbacks,[['AFR92A',36000,35000,'same-sector']]);
  assert(!logs.some(x=>x.includes('niveau confirmé')));
  simulated(35995);await turn();
  assert.equal(c.diagnostics(user(),t)[0].verticalStatus,'moving','entrée dans la bande ne confirme pas le palier');
  simulated(36005);await turn();
  simulated(36015);await turn();
  assert(logs.some(x=>x.includes('niveau confirmé FL360')));
  assert.equal(c.diagnostics(user(),t)[0].verticalStatus,'stabilized');
  assert.equal(readbacks.length,1);
  assert.equal(c.aircraft(t+10000).length,0,'pas de télémétrie périmée');
  assert.equal(c.diagnostics(user(),t+10000)[0].status,'stale');
  await turn({enabled:false});
  assert.deepEqual(removed,[81]);
  assert.equal(c.diagnostics(user(),t)[0].status,'removed');
  assert.equal(c.diagnostics(user(),t)[0].verticalStatus,'stabilized');

  async function verticalScenario({down=false,steps=[],accept=true,announceResult='sector',loss=false}={}){
    let now=t, id=1;
    const initial=down?35000:33000;
    const u={...base,alt:down?37500:30000};
    const track={...geo.dest(u,5,29),flight:'CCA161',gs:460,track:105,alt_baro:initial,seen_pos:1,baro_rate:0,t:'A359'};
    const observations=new Map(), reply=[], command=[], notes=[];
    const sim2={objects:()=>observations,createGuidedCruise:async()=>id,
      setCruiseWaypoints:async()=>{if(!accept && command.length)throw Error('refus SimConnect');command.push(true);},
      remove:async n=>observations.delete(n)};
    const c2=new CruiseTraffic({sim:sim2,source:{sampleCruise:async()=>({status:'ok',aircraft:[track],observedAt:now})},
      model:()=>({title:'airliner'}),announce:()=>announceResult,readback:(...m)=>reply.push(m),log:m=>notes.push(m)});
    const turn2=async (allowRadio=true)=>c2.tick({user:{...u,at:now,simTime:now},now,maxAi:8,radiusNm:60,density:100,enabled:true,allowRadio});
    await turn2();
    now+=26000;
    const sample2=(pressure,at=now,alt=pressure)=>observations.set(id,{...track,onGround:false,pressureAlt:pressure,alt,at});
    sample2(initial);
    await turn2();
    for(const entry of steps){const [value,dt=5000,mode]=entry;now+=dt;
      if(mode==='stale'){} else if(mode==='missing')sample2(null,now,value);else sample2(value);
      await turn2(mode!=='silent');
    }
    if(loss){now+=33000;await turn2();}
    return {reply,notes,row:c2.diagnostics(u,now)[0]};
  }
  let scenario=await verticalScenario({down:true,steps:[[34900],[34780],[34020],[34005],[34010]]});
  assert.deepEqual(scenario.reply,[['CCA161',34000,35000,'sector']]);
  assert.equal(scenario.row.verticalStatus,'stabilized');
  scenario=await verticalScenario({steps:[[33000],[33000,100000],[33000]]});
  assert.deepEqual(scenario.reply,[]);
  assert.equal(scenario.row.verticalStatus,'timeout');
  scenario=await verticalScenario({steps:[[32900],[32780],[33300]]});
  assert.deepEqual(scenario.reply,[]);
  assert.equal(scenario.row.verticalStatus,'wrong_direction');
  scenario=await verticalScenario({steps:[[33100],[33250],[33500],[33508],[33505],[33500]]});
  assert.equal(scenario.reply.length,1);
  assert.equal(scenario.row.verticalStatus,'wrong_target');
  scenario=await verticalScenario({steps:[[33100],[33250,14000,'stale']],loss:true});
  assert.deepEqual(scenario.reply,[]);
  assert.equal(scenario.row.status,'stale');
  assert.equal(scenario.row.verticalStatus,'lost');
  scenario=await verticalScenario({accept:false,steps:[[33100],[33250]]});
  assert.deepEqual(scenario.reply,[]);
  assert.equal(scenario.row.verticalStatus,'refused');
  scenario=await verticalScenario({steps:[[33100],[33250,5000,'missing'],[33400],[33500]]});
  assert.deepEqual(scenario.reply,[],'pas de chaîne cohérente au travers d’une donnée baro manquante');
  scenario=await verticalScenario({steps:[[33100],[33250,5000,'silent'],[34000,5000,'silent'],[34000],[34000]]});
  assert.deepEqual(scenario.reply,[]);
  scenario=await verticalScenario({announceResult:false,steps:[[33100],[33250]]});
  assert.deepEqual(scenario.reply,[],'un ordre non annoncé ne reçoit pas de collationnement');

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
