'use strict';
const {contextBridge} = require('electron');
let stateListener;
let runwayState;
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
  airportMap:()=>Promise.resolve({paths:[],stands:[]}),
  weatherRadar:()=>Promise.resolve({ok:false,status:'WX : données non disponibles dans les tests'}),
  onTx:()=>{}, onUpdate:()=>{}, onState:fn=>{stateListener=fn;},
  state:()=>Promise.resolve(state(true)),
  testConnection:connected=>stateListener(state(connected)),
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
    const s=state(true);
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
