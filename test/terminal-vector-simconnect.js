'use strict';
// Actual Sim adapter, mocked SDK handle; no connection and no network.
const assert=require('node:assert/strict'),geo=require('../src/geo');
const {Sim}=require('../src/sim'),{TerminalVectorTraffic,measured,coherent,segment}=require('../src/terminal-vector');
const {SimConnectConstants}=require('node-simconnect');
const airport={icao:'ENGM',lat:60.1939,lon:11.1004,alt:681,runways:[
 {lat:60.194,lon:11.074,hdg:15,lengthM:3600,widthM:45,primary:'01L',secondary:'19R'},
 {lat:60.194,lon:11.126,hdg:15,lengthM:2950,widthM:45,primary:'01R',secondary:'19L'}]};
let now=Date.UTC(2026,11,25,16,30,0),base=now;const start=geo.dest(airport,90,20),track=190,gs=180,alt=7181;
const raw=sec=>({...geo.dest(start,track,gs*sec/3600),hex:'abcdef',flight:'SAS201',t:'B738',alt_geom:alt-sec*10,alt_baro:alt-sec*10,track,gs,geom_rate:-600,seen_pos:0});
const user=()=>({lat:60.411,lon:11.18949,alt:4544,track:153,hdg:153,gs:190,onGround:false,at:now,simTime:now});
const sim=new Sim(),calls=[],id=812;
sim.handle={
 aICreateNonATCAircraft(title,tail,init,req){
   calls.push({kind:'create',title,tail,init});
   setImmediate(()=>{const p=sim.pending.get(req);assert(p);sim.pending.delete(req);clearTimeout(p.timer);sim.objReq.set(id,901);p.resolve(id);});
   return 41;
 },
 addToDataDefinition(...args){calls.push({kind:'definition',args});},
 setDataOnSimObject(def,object,items){calls.push({kind:'waypoints',def,object,items});return 42;},
 async aIRemoveObject(object){calls.push({kind:'remove',object});}
};
const engine=new TerminalVectorTraffic({sim,model:()=>({title:'Exact Model B738',type:'B738'}),clock:()=>now});
const session=1,ctx=()=>({session,airport,own:user(),contacts:[],blocked:new Set(),now,cap:true,isCurrent:()=>true});
const observe=rows=>engine.observe({...ctx(),sample:{radarAircraft:rows,observedAt:now},strictHex:new Set()});
(async()=>{
 await engine.sweep(ctx());let r=await observe([raw(0)]);assert.equal(r.candidates.length,0);
 now+=15000;await engine.sweep(ctx());r=await observe([raw(15)]);assert.equal(r.candidates.length,1);
 await engine.admit({...ctx(),candidates:r.candidates,radiusNm:80,currentUser:user});
 assert.equal(calls.filter(c=>c.kind==='create').length,1);
 const create=calls.find(c=>c.kind==='create'),way=calls.find(c=>c.kind==='waypoints');
 assert.equal(create.title,'Exact Model B738');assert.equal(create.tail,'SAS201');assert.equal(create.init.latitude,raw(15).lat);
 assert.equal(create.init.longitude,raw(15).lon);assert.equal(create.init.altitude,raw(15).alt_geom);
 assert.equal(create.init.heading,track);assert.equal(create.init.onGround,false);assert.equal(create.init.airspeed,gs);
 assert.equal(way.object,id);assert.equal(way.items.length,2);
 for(const w of way.items){assert.equal(w.speed,gs);assert(w.flags&SimConnectConstants.WAYPOINT_SPEED_REQUESTED);assert(w.flags&SimConnectConstants.WAYPOINT_COMPUTE_VERTICAL_SPEED);}
 assert.equal(engine.aircraft(now).length,0);
 const p=r.candidates[0].p;
 const move=sec=>({...geo.dest(p,p.track,p.gs*sec/3600),alt:p.alt+p.rate*sec/60,gs:p.gs,onGround:false,hdg:p.track,at:now});
 now+=1000;sim.live.set(id,move(1));assert.equal(engine.aircraft(now).length,0);
 now+=2000;sim.live.set(id,move(3));assert.equal(engine.aircraft(now)[0]?.objectId,id);
 now+=1000;sim.live.set(id,{...move(4),hdg:track+90});await engine.sweep(ctx());
 assert.equal(engine.count(),0);assert.equal(calls.filter(c=>c.kind==='remove').length,1);
 assert.equal(sim.objects().has(id),false);assert.equal(sim.objReq.has(id),false);
 assert.deepEqual(calls.map(c=>c.kind),['create','definition','waypoints','remove']);
 console.log('Actual Sim adapter + SDK InitPosition/Waypoint fixture: measured spawn, waypoint flags, telemetry before display, off-course removal; no MSFS or network.');
})().catch(e=>{console.error(e);appExit()});
function appExit(){process.exitCode=1;}
