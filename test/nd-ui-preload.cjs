'use strict';
const {contextBridge,ipcRenderer} = require('electron');
let stateListener,txListener;
let runwayState,missedFixture=null;
let burstFixture=null,burstCalls=[];
let previewActive=false;
let pttFixture=null,pttResponse='no-match',pttCalls=[];
const previewGeometry=()=>({paths:[],stands:[]}); // uniquement image réelle + télémétrie de démonstration
const photo = process.argv.find(arg=>arg.startsWith('--lat-test-photo='))?.split('=')[1];
const state = connected => ({
  sim: {connected, user: connected ? {lat:44.82, lon:-0.72, hdg:90, magHdg:89, alt:3200, ialt:3200, simTime:Date.now()} : null},
  airports:{dep:{icao:'LFBD',lat:44.82,lon:-0.72,runways:[]}},
  settings: {traffic:true,ptt:{kind:'key',code:'Space'}, radioEffect:false},
  aircraft: [{lat:44.82,lon:-0.55,alt:3800,callsign:'AFR123',source:'adsb'}],
  traffic:{enabled:true,flights:[],fsltl:{found:false}},
  atc:{station:{freq:119.275,name:'Aquitaine Approche'}}, voice:{ready:false}, log:[]
});
contextBridge.exposeInMainWorld('api',{
  radioBackground:()=>Promise.resolve(photo ? 'data:image/jpeg;base64,'+photo : null),
  airportMap:()=>Promise.resolve(previewActive?previewGeometry():{paths:[],stands:[]}),
  airportPhoto:icao=>previewActive&&icao==='LFPG'?ipcRenderer.invoke('test-airport-photo'):Promise.resolve({ok:false,status:'Aucune image test'}),
  weatherRadar:()=>Promise.resolve({ok:false,status:'WX : données non disponibles dans les tests'}),
  onTx:fn=>{txListener=fn;}, onUpdate:()=>{}, onState:fn=>{stateListener=fn;},
  state:()=>Promise.resolve(state(true)),
  testPttSetup:(locale='en-US',scope='oslo',mic='')=>{const s=state(true);s.atc.plan={callsign:'LAT3146',origin:{icao:'LFPG'},dest:{icao:'ENGM'},steps:[]};s.atc.station={name:locale==='fr-FR'?'De Gaulle Tour':'Oslo Approach',freq:119.275};s.voice={ready:true,recognition:{hasFlight:true,scope,locale,station:s.atc.station.name,mode:'auto'}};s.settings.microphoneId=mic;pttFixture=s;stateListener(s);},
  testPttReply:status=>{pttResponse=status;},
  testPttCalls:()=>pttCalls.slice(),
  listen:async(wav,scope)=>{pttCalls.push({kind:'listen',bytes:wav.byteLength,scope});return {status:pttResponse,scope,language:pttFixture?.voice.recognition.locale,text:pttResponse==='success'?'Tricolore three one four six, ready for approach':''};},
  testMissedSetup:({atc,user,arr,origin})=>{
    const s=state(true);s.atc=atc;s.sim.user=user;s.airports={arr,dep:origin};s.aircraft=[];s.traffic.flights=[];
    missedFixture=s;stateListener(s);
  },
  say:async(text,intent,byVoice,scope)=>{
    if(missedFixture){const r=await ipcRenderer.invoke('test-missed-say',text,intent,byVoice);missedFixture.atc=r.atc;stateListener(missedFixture);return r.result;}
    pttCalls.push({kind:'say',text,byVoice,scope});return {ok:true};
  },
  testBurstSetup:()=>{const s=state(true),at=Date.now();burstCalls=[];
   Object.assign(s.sim.user,{lat:60.411,lon:11.18949,alt:4544,ialt:4544,hdg:153,magHdg:153,gs:190,onGround:false});
   s.airports={arr:{icao:'ENGM',lat:60.1939,lon:11.1004,runways:[]}};
   s.atc.plan={callsign:'LAT3146',origin:{icao:'LFPG'},dest:{icao:'ENGM'},steps:[]};
   s.traffic.terminal={enabled:true,status:'ok',observed:0,confirmed:0,vectorConfirmed:0,radarObservations:[],burst:{active:false,available:true,reason:'off',remainingBudget:250,maxRequests:80}};
   s.traffic.diagnostics={enabled:true,connected:true,models:true,totals:{confirmed:0,pending:0,problem:0},rows:[]};
   burstFixture=s;stateListener(s);
  },
  terminalBurst:async activate=>{
   burstCalls.push(activate);if(!burstFixture)return {ok:false,reason:'context'};
   const s=burstFixture,b=s.traffic.terminal.burst;
   Object.assign(b,{active:activate,reason:activate?'active':'stopped',icao:activate?'ENGM':null,expires:activate?Date.now()+20*60000:null,requests:activate?2:0});
   if(activate){
     const at=Date.now(),a={lat:60.31,lon:11.29,alt:5900,hdg:190,gs:180,seenAt:at,source:'adsb-terminal',terminalVector:true,objectId:812,callsign:'SAS201'};
     s.aircraft=[a];s.traffic.flights=[{callsign:'SAS201',to:'ENGM',type:'B738',source:'adsb-terminal',status:'Terminal observé · déplacement MSFS confirmé',kind:'ai'}];
     Object.assign(s.traffic.terminal,{confirmed:1,vectorConfirmed:1,vectorStats:{measured:2,paired:1,eligible:1,created:1,rejected:{vectorPair:1}}});
     s.traffic.diagnostics.totals.confirmed=1;
   }else{s.aircraft=[];s.traffic.flights=[];Object.assign(s.traffic.terminal,{confirmed:0,vectorConfirmed:0,vectorStats:null});s.traffic.diagnostics.totals.confirmed=0;}
   stateListener(s);return {ok:true,reason:b.reason};
  },
  testBurstCalls:()=>burstCalls.slice(),
  testConnection:connected=>{previewActive=false;stateListener(state(connected));},
  testAiClearancePreview:messages=>{
    previewActive=true;
    const s=state(true),station=messages[0];
    Object.assign(s.sim.user,{lat:48.998,lon:2.55,alt:392,ialt:392,gs:0,onGround:true});
    s.airports.dep={icao:'LFPG',lat:49.01,lon:2.55,runways:[]};
    s.mapAirports={LFPG:'ready'};
    s.atc={phase:'gate',phaseLabel:'À la porte',station:{name:station.station,freq:station.freq},next:{name:'Sol',freq:121.58},
      plan:{callsign:'LAT3146',origin:{icao:'LFPG',lat:49.01,lon:2.55},dest:{icao:'ENGM',lat:60.193,lon:11.10},aircraft:'B38M',initialFl:360,steps:[]},depRwy:'09L'};
    s.aircraft=[];
    s.traffic.flights=[];
    stateListener(s);
    // Replay the actual controller fixture's text events through onTx and
    // the real radio queue, never a production network or simulator link.
    for(const msg of messages)txListener({msg,audio:null});
  },
  testPreflightPreview:()=>{
    previewActive=true;
    const s=state(false);
    s.planApts={dep:{icao:'LFPG',lat:49.015,lon:2.56},arr:{icao:'EHAM',lat:52.308,lon:4.764}};
    s.atc={phase:'gate',phaseLabel:'À la porte',station:{name:'Prévol'},next:{name:'Sol'},plan:{callsign:'LAT5486',origin:{icao:'LFPG',lat:49.015,lon:2.56},dest:{icao:'EHAM',lat:52.308,lon:4.764},aircraft:'A320',initialFl:310,steps:[]},depRwy:'26R',arrRwy:'27'};
    s.traffic.flights=[{callsign:'STALE123',type:'A320',source:'adsb',status:'Ancienne position'}];
    stateListener(s);
  },
  testCentrePreview:(offset=0,queueCount=null)=>{
    previewActive=true;
    const s=state(true),now=Date.now();
    Object.assign(s.sim.user,{lat:49.008+offset,lon:2.536,hdg:90,magHdg:89,alt:390,ialt:390,gs:12,onGround:true});
    s.airports.dep={icao:'LFPG',lat:49.015,lon:2.56,runways:[]};
    s.mapAirports={LFPG:'ready'};
    Object.assign(s.atc,{phase:'taxi',phaseLabel:'Roulage',station:{freq:121.850,name:'Tour · exemple'},next:{name:'Sol · exemple',freq:121.625},
      plan:{callsign:'LAT5486',origin:{icao:'LFPG'},dest:{icao:'EHAM'},aircraft:'A320',initialFl:310,steps:[]},
      depRwy:'26R',arrRwy:'27',clearedFt:31000,clearedLevel:310,squawk:'7246',
      taxi:{to:'piste 26R',points:[{lat:49.008,lon:2.536},{lat:49.008,lon:2.547},{lat:49.021,lon:2.547}]},
      queue:queueCount===null?[{callsign:'AFR1432',what:'En attente'},{callsign:'DLH9PM',what:'En attente'}]:Array.from({length:queueCount},(_,i)=>({callsign:'TEST'+String(i+1).padStart(2,'0'),what:'En attente'})),
      suggestions:[{intent:'readback',text:'Reçu'},{intent:'clearance',text:'Demander la clairance'}]});
    s.aircraft=[
      {lat:49.023,lon:2.579,hdg:270,alt:390,onGround:true,callsign:'AFR1432',source:'adsb',seenAt:now},
      {lat:49.005,lon:2.558,hdg:75,alt:390,onGround:true,callsign:'EZY47LT',source:'adsb',seenAt:now},
      {lat:49.011,lon:2.589,hdg:180,alt:390,onGround:true,callsign:'DLH9PM',source:'adsb-history',historical:true,seenAt:now}];
    s.traffic.flights=[
      {callsign:'AFR1432',type:'A321',source:'adsb-ground',status:'Roulage'},
      {callsign:'EZY47LT',type:'A320',source:'adsb-ground',status:'Roulage'},
      {callsign:'DLH9PM',type:'A320',source:'adsb-history',status:'Historique · attente simulée'}];
    s.voice.ready=true;stateListener(s);
  },
  testLiveRunway:(fallback=false)=>{
    const s = state(true);
    s.settings.followRealRunways = true;
    s.atc.liveRunway = {dep:{source:'observed',runway:'23L',count:3,locked:false},arr:fallback?{source:'simbrief',runway:'34R',locked:false}:{source:'unavailable',locked:false}};
    stateListener(s);
  },
  testRunwayChoices:()=>{
    runwayState = state(true);
    runwayState.atc.plan = {callsign:'LAT5345',origin:{icao:'LFBD'},dest:{icao:'LFBO'},steps:[]};
    runwayState.atc.runwayChoices = {
      dep:{icao:'LFBD',flight:'flight',active:'23',ends:[{name:'23',m:3200,face:12,cross:2},{name:'05',m:3200,face:-12,cross:2}],wind:{dir:220,kt:12,source:'metar'}},
      arr:{icao:'LFBO',flight:'flight',active:'32R',ends:[{name:'32R',m:3500,face:3,cross:8}],wind:null,locked:true}
    };
    stateListener(runwayState);
  },
  setRunwayChoice:async (role,flight,choice)=>{
    if (role !== 'dep' || flight !== 'flight') return {ok:false,error:'Wrong arguments'};
    runwayState.atc.runwayChoices.dep.manual = choice;
    stateListener(runwayState);
    return {ok:true};
  },
  save:async settings=>{
    const s=pttFixture?{...pttFixture,settings:{...pttFixture.settings}}:state(true);
    Object.assign(s.settings,settings);
    s.traffic.cruise={enabled:settings.liveCruiseTraffic,confirmed:settings.liveCruiseTraffic ? 1 : 0,status:'ok'};
    if (settings.liveCruiseTraffic) s.traffic.flights=[{callsign:'CCA161',source:'adsb',status:'Issu d’ADS-B',kind:'ai'}];
    s.settings.aeroDataBoxKey=settings.aeroDataBoxKey?'••••••••':'';
    if(settings.historyTraffic){s.settings.flyItalyKey=settings.flyItalyKey?'••••••••':'';s.traffic.history={enabled:true,status:'ok',eligible:1,confirmed:1,date:'2026-12-14',icao:'LFBD'};s.traffic.flights.push({callsign:'AFR327',source:'adsb-history',historical:true,kind:'ai',to:'LFBD',status:'Historique 2026-12-14 · parking simulé'});}
    return s;
  },
  aeroDataBoxTest:async icao=>({status:'ok',airport:icao,cached:false,expiresAt:Date.now()+60000,counts:{departures:2,arrivals:1,operators:2,codeshared:0,unknownCodeshare:1,cancelled:0,unknownStatus:0,duplicates:0,modelReported:3,knownType:2,callsign:1,liveQuality:0,eligible:1,near:1,installed:0},rows:[{role:'dep',number:'XX123',other:'ZZZZ',time:Date.now(),revised:null,cs:null,type:'A320',status:'Expected'}]}),
  testTrafficDiagnostic:connected=>{
    const s=state(connected), at=Date.now();
    s.traffic.diagnostics={enabled:true,connected,models:false,nearestNm:17.5,totals:{confirmed:1,problem:1,pending:1},rows:[
      {callsign:'CCA161',source:'adsb-cruise',status:'confirmed',reason:'Position SimConnect',at,distanceNm:17.5,targetFl:320,verticalReason:'Descente observée'},
      {callsign:'AFR126',source:'adsb-terminal',status:'missing_model',reason:'FSLTL <img src=x>',at,distanceNm:null},
      {callsign:'EJU128',source:'adsb-cruise',status:'awaiting_telemetry',reason:'Première position attendue',at,distanceNm:null}]};
    stateListener(s);
  },
  testTrafficRelative:(stateName='initial')=>{
    const s = state(true), now = Date.now();
    Object.assign(s.sim.user,{lat:45,lon:0,hdg:90,magHdg:87,alt:34700,ialt:34600,onGround:false});
    s.settings.radiusNm=80;
    const a={objectId:81,lat:45.3,lon:-0.5,alt:stateName==='update'?36500:35900,
      callsign:'EJU61RU',source:'adsb',seenAt:stateName==='stale'?now-13000:now};
    s.aircraft=stateName==='gone'?[]:[a];
    s.traffic.flights=[{callsign:'EJU61RU',source:'adsb',kind:'ai',status:'Vol suivi'},
      {callsign:'AFR996',source:'adsb',kind:'ai',status:'Position non confirmée'}];
    stateListener(s);
  },
  testPhase:(phase,gs,onGround=true)=>{
    const s = state(true);
    Object.assign(s.sim.user,{gs,onGround});
    Object.assign(s.atc,{phase,taxi:{to:phase==='parking'?'poste A1':'piste 23R',
      points:[{lat:44.82,lon:-0.72},{lat:44.82,lon:-0.715}]}});
    s.mapAirports = {LFBD:'ready'};
    stateListener(s);
  }
});
