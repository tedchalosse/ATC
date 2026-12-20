'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const {observedMove,withinMotion}=require('../src/ground-motion');
const {GroundTraffic}=require('../src/ground-traffic');
const apt={icao:'EDDB',lat:52.3800,lon:13.5007,alt:157,runways:[{lat:52.3900,lon:13.50,hdg:80,lengthM:3500,widthM:45,primary:'08L',secondary:'26R'}]};
const origin=geo.dest(apt,180,0.65), target=geo.dest(origin,90,90/1852),backTarget=geo.dest(origin,90,55/1852);
const geometry={paths:[{a:origin,b:geo.dest(origin,90,150/1852),name:'D',parking:false}],stands:[]};
const base=Date.now();
const a={...origin,airport:'EDDB',hex:'abcdef',callsign:'DLH123',type:'A320',track:90,trueHeading:90,seenAt:base,gs:0};
const b={...a,...target,seenAt:base+45000,gs:5};
const f=observedMove(a,b,geometry,apt);
assert.equal(f.kind,'taxi');assert.equal(f.distance>80,true);assert(withinMotion(target,f));
assert.equal(observedMove(a,{...b,hex:'aabbcc'},geometry,apt),null);
assert.equal(observedMove(a,{...b,seenAt:base+500},geometry,apt),null);
assert.equal(observedMove(a,{...b,gs:0},geometry,apt),null);
assert.equal(observedMove(a,{...b,...geo.dest(origin,90,5/1852)},geometry,apt),null);
assert.equal(observedMove(a,b,{paths:[{a:origin,b:geo.along(origin,target,0.4)},{a:geo.along(origin,target,0.4),b:target}]},apt),null,'no unverified chord');
assert.equal(observedMove(a,b,{paths:[]},apt),null);
assert.equal(observedMove(a,b,geometry,{...apt,runways:[{...apt.runways[0],lat:origin.lat,lon:origin.lon,hdg:90}]}),null);
const pa={...a,track:270,trueHeading:270},pb={...b,...backTarget,track:270,trueHeading:270,gs:3};
const parking={paths:[{...geometry.paths[0],parking:true}],stands:[{...origin,radius:30}]};
assert.equal(observedMove(pa,pb,parking,apt).kind,'pushback');
assert.equal(observedMove({...pa,trueHeading:null},{...pb,trueHeading:null},parking,apt),null);
assert.equal(observedMove(pa,pb,geometry,apt),null);
async function simulate(reverse){
 let now=base;
 const from=reverse?pa:a,to=reverse?pb:b,g=reverse?parking:geometry;
 const raw=c=>({...c,flight:c.callsign,t:c.type,alt_baro:'ground',true_heading:c.trueHeading,seen_pos:0,rc:186});
 let rows=[raw(from)],created=0;const moves=[],removed=[],objects=new Map();
 const sim={objects:()=>objects,createGroundObserved:async()=>++created,
   remove:async id=>{removed.push(id);objects.delete(id)},setGroundObservedWaypoint:async(id,p,kt,rev)=>{moves.push({id,p,kt,rev})}};
 const e=new GroundTraffic({sim,source:{sampleGround:async()=>({status:'ok',aircraft:rows,observedAt:now})},model:()=>({title:'A320',type:'A320'}),clock:()=>now});
 let user={...apt,onGround:true};
 const tick=()=>e.tick({user:{...user,at:now,simTime:now},airport:apt,enabled:true,now,maxAi:15,geometry:()=>g});
 await tick();assert.equal(created,1);
 now+=45000;objects.set(1,{...origin,at:now,onGround:true,gs:0,alt:157});
 rows=[raw(to)];await tick();assert.equal(moves.length,1);assert.equal(moves[0].rev,reverse);assert.deepEqual(removed,[]);
 assert.equal(e.aircraft()[0].motionKind,null,'no native movement claim from acceptance alone');
 now+=5000;objects.set(1,{...geo.along(origin,to,0.35),at:now,onGround:true,gs:3,alt:157});await tick();
 assert.equal(e.aircraft()[0].motionKind,reverse?'pushback':'taxi');
 // The user's actual position enters the protected corridor and invalidates the movement.
 now+=5000;objects.set(1,{...geo.along(origin,to,0.6),at:now,onGround:true,gs:3,alt:157});user={...user,...geo.along(origin,to,0.6)};await tick();
 assert.deepEqual(removed,[1]);assert.equal(e.aircraft().length,0);
}
(async()=>{
 await simulate(false);await simulate(true);
 const {Sim}=require('../src/sim');const {SimConnectConstants:flags}=require('node-simconnect');
 const sim=new Sim(),sent=[];sim.handle={addToDataDefinition(){},setDataOnSimObject(def,id,items){sent.push({id,items});return 1;}};
 sim.wait=()=>Promise.resolve(true);sim.groundObservedIds.add(42);sim.objReq.set(42,1);
 await sim.setGroundObservedWaypoint(42,backTarget,3,true);
 assert.equal(sent[0].items.length,1);assert.equal(sent[0].items[0].flags&flags.WAYPOINT_REVERSE,flags.WAYPOINT_REVERSE);
 assert.equal(sent[0].items[0].flags&flags.WAYPOINT_ON_GROUND,flags.WAYPOINT_ON_GROUND);
 await sim.setGroundObservedWaypoint(42,target,7,false);
 assert.equal(sent[1].items[0].flags&flags.WAYPOINT_REVERSE,0);
 await assert.rejects(sim.setGroundObservedWaypoint(99,target,7,false));
 await assert.rejects(sim.setGroundObservedWaypoint(42,target,7,true));
 console.log('Sol ADS-B : mouvement réel, repoussage sur raccord parking, sécurité et waypoints MSFS vérifiés.');
})().catch(err=>{console.error(err);process.exitCode=1;});
