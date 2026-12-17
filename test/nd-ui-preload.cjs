'use strict';
const {contextBridge} = require('electron');
let stateListener;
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
  testLiveRunway:()=>{
    const s = state(true);
    s.settings.followRealRunways = true;
    s.atc.liveRunway = {dep:{source:'observed',runway:'23L',count:3,locked:false},arr:{source:'default',locked:false}};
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
