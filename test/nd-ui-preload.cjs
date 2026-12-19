'use strict';
const {contextBridge} = require('electron');
let stateListener;
let runwayState;
const photo = process.argv.find(arg=>arg.startsWith('--lat-test-photo='))?.split('=')[1];
const state = connected => ({
  sim: {connected, user: connected ? {lat:44.82, lon:-0.72, hdg:90, magHdg:89, alt:3200, ialt:3200, simTime:Date.now()} : null},
  airports:{dep:{icao:'LFBD',lat:44.82,lon:-0.72,runways:[]}},
  settings: {ptt:{kind:'key',code:'Space'}, radioEffect:false},
  aircraft: [{lat:44.82,lon:-0.55,alt:3800,callsign:'LAT123',isLat:true}],
  traffic:{flights:[],schedule:{eligible:0,base:0,imported:0},counts:{lat:1,others:0},fsltl:{found:false}},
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
    s.traffic.airport={enabled:settings.airportTraffic,icao:'LFPG',confirmed:settings.airportTraffic ? 1 : 0};
    if (settings.airportTraffic) s.traffic.flights=[{callsign:'ZQA1001',source:'airport-sim',airportRole:'stand',from:'LFPG',to:'LFPG',status:'Au parking',kind:'ai'}];
    return s;
  },
  testTrafficDiagnostic:connected=>{
    const s=state(connected), at=Date.now();
    s.traffic.diagnostics={enabled:true,connected,models:false,nearestNm:17.5,totals:{confirmed:1,problem:1,pending:1},rows:[
      {callsign:'CCA161',source:'adsb-cruise',status:'confirmed',reason:'Position SimConnect',at,distanceNm:17.5,targetFl:320,verticalReason:'Descente observée'},
      {callsign:'AFR126',source:'adsb-terminal',status:'missing_model',reason:'FSLTL <img src=x>',at,distanceNm:null},
      {callsign:'LAT128',source:'programme',status:'awaiting_telemetry',reason:'Première position attendue',at,distanceNm:null}]};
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
      {callsign:'LAT996',from:'LFPG',to:'RJTT',dep:now,arr:now+3600000,kind:'wait',status:'Prévu'}];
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
