'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo'), RW=require('../src/runways');
const {TerminalTraffic,scheduledOrigin}=require('../src/terminal-traffic');
const {buildTerminal}=require('../src/plan');
const {Controller}=require('../src/controller');
const {parse}=require('../src/simbrief');
const airport={icao:'LFBO',name:'Toulouse Blagnac',lat:43.63,lon:1.36,alt:499,ilsRunways:['32R'],runways:[
  {lat:43.634,lon:1.363,hdg:145,lengthM:3500,widthM:45,primary:'14L',secondary:'32R'},
  {lat:43.637,lon:1.350,hdg:145,lengthM:3000,widthM:45,primary:'14R',secondary:'32L'}
],freqs:[{type:'tower',mhz:118.1,name:'Toulouse Tour'}]};
const origin={icao:'LFPG',lat:49.01,lon:2.55,alt:392,runways:[]};
const ends=RW.ends(airport.runways);
const find=name=>ends.find(e=>e.name===name);
const end=find('32R');
const at=(r,n)=>geo.dest(r.threshold,(r.hdg+180)%360,n);
const epoch=Date.UTC(2026,11,19,18,40);
const contact={...at(end,19),hex:'393abc',flight:'AFR7408',callsign:'AFR7408',to:'LFBO',t:'A320',alt_geom:6579,alt_baro:6375,
  alt:6579,gs:190,track:end.hdg,seen_pos:1,geom_rate:-1000,n:19};
const known=[{callsign:'AFR7408',from:'LFPG',to:'LFBO',arr:epoch+200000}];
const airportDb={LFPG:origin,LFLL:{icao:'LFLL',lat:45.73,lon:5.09,alt:821}};
const native=buildTerminal(origin,airport,end,contact);
assert.match(native.xml,/<DestinationID>LFBO<\/DestinationID>/);
assert.match(native.xml,/<RunwayNumberFP>32<\/RunwayNumberFP>/);
assert.match(native.xml,/<RunwayDesignatorFP>RIGHT<\/RunwayDesignatorFP>/);
assert.equal(buildTerminal(origin,airport,find('32L'),contact),null);
assert.equal(buildTerminal(origin,{...airport,ilsRunways:[]},end,contact),null);
assert.equal(scheduledOrigin(contact,airport,end,known,airportDb,epoch),origin);
assert.equal(scheduledOrigin(contact,airport,end,known.concat({...known[0],from:'LFLL'}),airportDb,epoch),null);

function rig(runway='32R', observations=[contact], schedules=known) {
  let now=epoch, phase=null;
  const objects=new Map(), actions=[], logs=[], tx=[];
  const sim={objects:()=>objects,terminalNativeState:()=>phase,
    createTerminalNative:async(title,cs,num,path,fraction)=>{
      assert.deepEqual([title,cs,num,path,fraction],['FSLTL','AFR7408',7408,'plan',1.5]);
      actions.push('native');return 5;
    },
    createGuidedTerminal:async()=>{actions.push('exterior');return 5;},setTerminalWaypoints:async()=>{},
    remove:async id=>{actions.push('remove');objects.delete(id);}
  };
  const t=new TerminalTraffic({sim,source:{sampleTerminal:async()=>({status:'ok',aircraft:observations,observedAt:now})},
    model:()=>({title:'FSLTL'}),nativePlan:()=>({path:'plan',fraction:1.5}),clock:()=>now,log:m=>logs.push(m)});
  const ctr=new Controller({delay:0,now:()=>now,settings:{lang:'fr',hearOthers:false}});
  ctr.setPlan(parse({general:{icao_airline:'LAT',flight_number:'026',initial_altitude:'30000'},atc:{callsign:'LAT026'},
    origin:{icao_code:'LFBO',plan_rwy:runway,pos_lat:'43.63',pos_long:'1.36'},
    destination:{icao_code:'LFPG',pos_lat:'49.01',pos_long:'2.55'},navlog:{fix:[]}}));
  ctr.setAirports(airport,origin);
  ctr.phase='holding';ctr.station='tower';ctr.stationAptKey='dep';
  ctr.on('tx',m=>{if(m.kind==='atc')tx.push(m.text);});
  const parked={...geo.dest(end.threshold,(end.hdg-90+360)%360,0.12),onGround:true,ialt:499,alt:499,agl:0,gs:0,wind:{dir:320,kt:8}};
  const tick=(e={})=>t.tick({user:{...parked,at:now,simTime:now},airport,end,enabled:true,nativeEnabled:true,
    scheduledFlights:schedules,airportDb,now,maxAi:20,density:100,contacts:[],...e});
  const frame=(n,state,{ground=false,cross=0,stale=false,runway='32R',repeat=false}={})=>{
    if(!repeat)now+=1000;
    const pos=geo.dest(at(end,n),(end.hdg+90)%360,cross);
    phase={value:state,runway,at:stale?now-15000:now};
    objects.set(5,{...pos,alt:ground?airport.alt:airport.alt+Math.max(30,n*320),hdg:end.hdg,onGround:ground,at:now,gs:ground?(cross?20:95):172});
    const rows=t.aircraft(now);
    ctr.tick(parked,rows);
    return rows[0];
  };
  const radio=async (intent,text)=>{
    ctr.pilotSays(text,intent);await new Promise(r=>setTimeout(r,10));
  };
  return {t,tick,frame,ctr,actions,logs,tx,radio,rows:()=>t.rows(now),
    drop(ms){now+=ms;objects.clear();ctr.tick(parked,t.aircraft(now));}};
}
function closeFinal(s){
  s.frame(19,'enroute');s.frame(10,'pattern');s.frame(7.1,'landing');
  assert.equal(s.frame(6.9,'landing').nativeStage,'final');
  return s.frame(2,'landing');
}
(async()=>{
  const s=rig();await s.tick();assert.deepEqual(s.actions,['native']);
  assert.equal(s.rows().length,0);
  assert.equal(closeFinal(s).nativeRunway,'32R');
  await s.radio('ready','Toulouse Tour, Tricolore 026, prêt au départ piste 32 droite');
  assert.match(s.tx.at(-1),/maintenez avant piste 32R, trafic en finale/i);
  await s.radio('readback',s.ctr.readbackText());
  s.frame(0.06,'landing');
  assert.equal(s.frame(-0.15,'rollout',{ground:true}).nativeStage,'rollout');
  assert.match(s.rows()[0].status,/Toucher 32R confirmé/);
  assert.equal(s.ctr.phase,'holding');
  assert.equal(s.frame(-0.23,'taxi in',{ground:true,cross:0.11}).nativeStage,'rollout');
  assert.equal(s.frame(-0.23,'taxi in',{ground:true,cross:0.11,repeat:true}).nativeStage,'rollout');
  assert.equal(s.ctr.phase,'holding','premier échantillon hors piste insuffisant');
  assert.equal(s.frame(-0.26,'taxi in',{ground:true,cross:0.12}).nativeStage,'vacated');
  assert.equal(s.ctr.phase,'takeoff');
  assert.match(s.tx.at(-1),/32R, autorisé décollage/);
  assert.equal(s.tx.filter(l=>l.includes('autorisé décollage')).length,1);

  const lost=rig();await lost.tick();closeFinal(lost);
  await lost.radio('ready','Toulouse Tour, Tricolore 026, prêt au départ piste 32 droite');
  await lost.radio('readback',lost.ctr.readbackText());
  lost.drop(2000);assert.equal(lost.ctr.phase,'holding');
  lost.drop(21000);assert.match(lost.tx.at(-1),/contact trafic perdu/i);
  assert.equal(lost.ctr.phase,'holding');

  const wrong=rig();await wrong.tick();wrong.frame(19,'enroute');
  assert.equal(wrong.frame(10,'pattern',{runway:'32L'}),undefined);
  await wrong.tick();assert.deepEqual(wrong.actions,['native','remove']);
  const noOrigin=rig('32R',[contact],[]);await noOrigin.tick();assert.deepEqual(noOrigin.actions,['exterior']);
  const noLive=rig('32R',[]);await noLive.tick();assert.deepEqual(noLive.actions,[]);
  const parallel=rig('32L');await parallel.tick();closeFinal(parallel);
  parallel.frame(0.06,'landing');
  parallel.frame(-0.15,'rollout',{ground:true});
  await parallel.radio('ready','Toulouse Tour, Tricolore 026, prêt au départ piste 32 gauche');
  assert.equal(parallel.ctr.phase,'takeoff','le roulage sur la 32R ne bloque pas la 32L');
  console.log('Toulouse 32R : ADS-B, suivi natif, toucher, deux échantillons de sortie, Tour, parallèles et perte de contact OK');
})().catch(err=>{console.error(err);process.exitCode=1;});
