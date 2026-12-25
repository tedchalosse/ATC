'use strict';
const assert=require('node:assert/strict'),geo=require('../src/geo'),RW=require('../src/runways');
const {TerminalVectorTraffic,measured,coherent,protectedPoint,segment,safe}=require('../src/terminal-vector');
const {TerminalTraffic}=require('../src/terminal-traffic');
const airport={icao:'ENGM',lat:60.1939,lon:11.1004,alt:681,runways:[
 {lat:60.194,lon:11.074,hdg:15,lengthM:3600,widthM:45,primary:'01L',secondary:'19R'},
 {lat:60.194,lon:11.126,hdg:15,lengthM:2950,widthM:45,primary:'01R',secondary:'19L'}]};
const ends=RW.ends(airport.runways), end=ends.find(e=>e.name==='19L'), track=190,gs=180,rate=-600;
const start=geo.dest(airport,90,20),alt=airport.alt+6500;
let now=Date.UTC(2026,11,25,16,10,0),base=now;
const user=()=>({lat:60.411,lon:11.18949,alt:4544,track:153,hdg:153,gs:190,onGround:false,at:now,simTime:now});
const row=(sec,extra={})=>({...geo.dest(start,track,gs*sec/3600),hex:'abcdef',flight:'SAS201',t:'B738',alt_geom:alt+rate*sec/60,alt_baro:alt+rate*sec/60,track,gs,geom_rate:rate,seen_pos:0,...extra});
const raw1=row(0),p1=measured(raw1,airport,now,now);
now+=15000;const raw2=row(15),p2=measured(raw2,airport,now,now),pair=coherent(p1,p2);
assert(pair);assert.equal(pair.lat,raw2.lat);assert.equal(pair.lon,raw2.lon);
assert(!coherent(p1,{...p2,track:260}),'turn rejected');assert(!coherent(p1,{...p2,callsign:'NOZ202'}));
assert(!measured({...raw2,gs:230},airport,now,now));assert(!measured({...raw2,seen_pos:6},airport,now,now));
assert(!measured({...raw2,t:''},airport,now,now));
const plan=segment(pair,airport);assert(plan);assert(plan.length<=1.44);assert.equal(plan.route.length,2);
assert.equal(plan.until,p2.at+20000);assert(plan.route.every(q=>geo.angle(geo.bearing(p2,q),track)<.01));
const nearRunway={...geo.dest(end.threshold,(end.hdg+180)%360,10),alt:airport.alt+5000,track:end.hdg,gs,rate};
assert(protectedPoint(nearRunway,airport));assert(!segment(nearRunway,airport));
assert(!safe({...user(),lat:pair.lat,lon:pair.lon},[],plan));
assert(!safe(user(),[{...pair,callsign:'SAS999',onGround:false}],plan));
assert(safe(user(),[],plan));
let creates=0,removes=0,commands=[],timers=[];
const objects=new Map();
const sim={objects:()=>objects,createGuidedTerminal:async(_,p)=>{creates++;assert.equal(p.lat,raw2.lat);assert.equal(p.lon,raw2.lon);return 1;},
 setTerminalWaypoints:async(id,r)=>{assert.equal(id,1);commands.push(r);},
 remove:async id=>{removes++;objects.delete(id);}};
const vector=new TerminalVectorTraffic({sim,model:()=>({title:'FSLTL B738',type:'B738'}),clock:()=>now,
 timer:(fn,delay)=>{const t={fn,delay,cancelled:false};timers.push(t);return t;},cancel:t=>{if(t)t.cancelled=true;}});
const session=7,blocked=new Set(),strictHex=new Set();
const sweep=()=>vector.sweep({session,airport,own:user(),contacts:[],blocked,now,cap:true,isCurrent:()=>true});
const observe=(rows,extra={})=>vector.observe({sample:{radarAircraft:rows,observedAt:now},airport,session,own:user(),contacts:[],blocked,strictHex,now,isCurrent:()=>true,...extra});
const admit=candidates=>vector.admit({candidates,airport,own:user(),contacts:[],blocked,radiusNm:80,now,isCurrent:()=>true,currentUser:user,cap:true});
function motion(p,sec,at){return {...geo.dest(p,p.track,p.gs*sec/3600),alt:p.alt+p.rate*sec/60,track:p.track,hdg:p.track,gs:p.gs,onGround:false,at};}
(async()=>{
 now=base;await sweep();let a=await observe([raw1]);assert.equal(a.candidates.length,0);await admit(a.candidates);assert.equal(creates,0);
 now+=15000;await sweep();a=await observe([raw2]);assert.equal(a.candidates.length,1);await admit(a.candidates);assert.equal(creates,1);assert.equal(commands.length,1);assert.equal(vector.count(),1);
 assert.equal(timers.at(-1).delay,20000);assert.equal(vector.aircraft(now).length,0);
 assert.equal(vector.diagnostics(user(),now)[0].status,'awaiting_telemetry');
 now+=1000;objects.set(1,motion(pair,1,now));assert.equal(vector.aircraft(now).length,0);
 now+=2000;objects.set(1,motion(pair,3,now));assert.equal(vector.aircraft(now).length,1);assert(vector.aircraft(now)[0].terminalVector);
 now=base+30000;objects.set(1,motion(pair,15,now));await sweep();a=await observe([row(30)]);
 assert.equal(commands.length,2,'fresh coherent pair refreshes measured segment, no teleport');assert.equal(creates,1);
 assert.equal(vector.aircraft(now).length,0,'new segment motion reconfirmed');
 const current=vector.units.get('SAS201').p;
 now+=1000;objects.set(1,motion(current,1,now));assert.equal(vector.aircraft(now).length,0);
 now+=2000;objects.set(1,motion(current,3,now));assert.equal(vector.aircraft(now).length,1);
 now=base+45000;objects.set(1,motion(current,15,now));await sweep();await observe([row(45,{track:260})]);
 assert.equal(removes,1,'new measured turn ends 3D segment');
 assert.equal(vector.count(),0);
 // Duplicate identities and missed observations never generate a vector.
 await vector.clear();now=base;await sweep();await observe([raw1]);
 now+=15000;await sweep();a=await observe([raw2,{...raw2,hex:raw2.hex.toUpperCase(),flight:'SAS202'}]);assert.equal(a.candidates.length,0);
 await vector.clear();now=base;await sweep();await observe([raw1]);now+=15000;await sweep();a=await observe([raw2]);await admit(a.candidates);
 assert.equal(creates,2);const u=vector.units.get('SAS201'),watchdog=u.timer;
 now=u.path.until;watchdog.fn();await Promise.resolve();await Promise.resolve();assert.equal(vector.count(),0,'independent deadline removes even without a new source poll');
 // Stop while a refresh command is in flight: late return cannot revive/announce an object.
 await vector.clear();now=base;await sweep();await observe([raw1]);now+=15000;await sweep();a=await observe([raw2]);await admit(a.candidates);
 now+=1000;objects.set(1,motion(pair,1,now));vector.aircraft(now);now+=2000;objects.set(1,motion(pair,3,now));assert.equal(vector.aircraft(now).length,1);
 now=base+30000;objects.set(1,motion(pair,15,now));await sweep();
 const realCommand=sim.setTerminalWaypoints;let currentContext=true;sim.setTerminalWaypoints=async()=>{currentContext=false;await vector.clear('arrêt utilisateur');};
 a=await observe([row(30)],{isCurrent:()=>currentContext});assert.equal(a.candidates.length,0);assert.equal(vector.count(),0);sim.setTerminalWaypoints=realCommand;
 // Integration: strict finals stay separate; fresh transition now removes before
 // same-sample strict admission and only a later observed valid final can spawn.
 now=base;let reads=[raw1],strictCreates=0,vectorCreates=0,removed=0;
 const actualObjects=new Map(),sim2={objects:()=>actualObjects,
 createGuidedTerminal:async(_,p)=>{if(p.n!=null)strictCreates++;else vectorCreates++;return 10+strictCreates+vectorCreates;},
 setTerminalWaypoints:async()=>{},remove:async id=>{removed++;actualObjects.delete(id);}};
 const terminal=new TerminalTraffic({sim:sim2,source:{sampleTerminal:async()=>({status:'ok',aircraft:reads,radarAircraft:reads,observedAt:now})},
 model:()=>({title:'strict'}),vectorModel:()=>({title:'exact',type:'B738'}),clock:()=>now});
 const input=(extra={})=>({user:user(),airport,ends,enabled:true,now,maxAi:60,density:100,contacts:[],radiusNm:80,continuityKey:session,burstSession:session,...extra});
 await terminal.tick(input());now+=15000;reads=[raw2];await terminal.tick(input());assert.equal(vectorCreates,1);assert.equal(strictCreates,0);
 assert.equal(terminal.count(),1);assert(terminal.claimed().has(raw2.flight));
 const finalAt=n=>({...geo.dest(end.threshold,(end.hdg+180)%360,n),hex:raw2.hex,flight:raw2.flight,t:'B738',alt_geom:airport.alt+n*320,alt_baro:airport.alt+n*320,track:end.hdg,gs:190,geom_rate:-1000,seen_pos:0});
 // Leave object telemetry valid so transition is exercised, not just missing position.
 const v=terminal.vectors.units.get(raw2.flight),vp=v.p;
 now+=1000;actualObjects.set(v.id,motion(vp,1,now));terminal.aircraft(now);
 now+=2000;actualObjects.set(v.id,motion(vp,3,now));assert.equal(terminal.aircraft(now).length,1);
 now=base+30000;actualObjects.set(v.id,motion(vp,15,now));reads=[finalAt(17)];
 await terminal.tick(input({user:{...user(),...airport,onGround:true,gs:0}}));
 assert.equal(removed,1);assert.equal(strictCreates,0,'same-sample transition not duplicated');
 now+=15000;reads=[finalAt(16.2)];await terminal.tick(input({user:{...user(),...airport,onGround:true,gs:0}}));
 assert.equal(strictCreates,1,'strict final re-admitted on independent subsequent real observation');
 await terminal.clear();
 console.log('Terminal vector: two measured samples, bounded actual object/waypoints, verified motion, no duplicate, conflict/protection/stale/turn/expiry, safe strict-final transition.');
})().catch(e=>{console.error(e);process.exitCode=1;});
