'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo'),M=require('../src/history-motion');
const {HistoryTraffic}=require('../src/history-traffic');
const airport={icao:'LFPG',lat:49,lon:2.55,alt:400,runways:[{lat:49,lon:2.55,hdg:90,lengthM:3500,widthM:45,primary:'09L',secondary:'27R'}]};
const stand={...geo.dest(airport,0,.7),name:'A1',radius:22,hdg:90,commercial:true,linked:true};
const exit=geo.dest(stand,270,60/1852),taxi=geo.dest(exit,0,120/1852);
const hold=geo.dest(taxi,0,80/1852),branch=geo.dest(exit,180,80/1852);
const scene={stands:[stand],paths:[{a:stand,b:exit,parking:true},{a:exit,b:taxi,parking:false,name:'A'}]};
const routedScene={stands:[stand],paths:[...scene.paths,{a:exit,b:branch,parking:false,name:'B'},{a:taxi,b:hold,parking:false,name:'A'}]};
const ground={...stand,onGround:true,gs:0,hdg:90};
const reverse=M.exitMove(stand,ground,scene,airport);
assert.equal(reverse.kind,'pushback');assert.equal(reverse.kt,3);
assert.equal(M.exitMove(stand,ground,{...scene,paths:[...scene.paths,scene.paths[0]]},airport),null,'ambiguous parking links rejected');
assert.equal(M.exitMove(stand,{...ground,hdg:180},scene,airport),null,'no unverified heading');
const runwayStand={...airport,hdg:90};assert.equal(M.exitMove(runwayStand,{...runwayStand,gs:0},{paths:[{a:runwayStand,b:geo.dest(runwayStand,270,60/1852),parking:true}]},airport),null);
let now=Date.parse('2026-12-21T18:00:00Z');
const user={...geo.dest(airport,180,.7),at:now,simTime:now,onGround:true,alt:400};
assert(M.clear(reverse,user,[],now,22));
assert(!M.clear(reverse,user,[{...exit,onGround:true}],now,22));
assert(!M.clear(reverse,{...user,at:now-6000},[],now,22));
const motion={...reverse,started:now,deadline:now+60000};
assert.equal(M.update(motion,{...ground,at:now},now),'pending');assert.equal(motion.verified,undefined);
assert.equal(M.update(motion,{...geo.dest(stand,270,20/1852),onGround:true,gs:3,at:now+5000},now+5000),'moving');
assert.equal(M.update(motion,{...exit,onGround:true,gs:0,at:now+30000},now+30000),'done');
assert.equal(M.taxiMove({...exit,hdg:90,gs:0},reverse,scene,airport).kind,'taxi');
assert.equal(M.taxiMove({...exit,hdg:90,gs:0},reverse,routedScene,airport),null,'junction without chosen route remains ambiguous');
const via=M.taxiMove({...exit,hdg:90,gs:0},reverse,routedScene,airport,{holdingConfirmed:true,points:[exit,taxi,hold]},stand);assert(via?.routed&&geo.nm(via.to,taxi)<.001,'actual chosen route disambiguates junction');
assert.equal(M.update({...reverse,started:now,deadline:now+60000},{...exit,onGround:true,gs:0,at:now+30000},now+30000),'done','fresh endpoint stopped still confirms displacement');
const join=geo.dest(exit,0,13/1852);
const connector={a:exit,b:join,type:4,name:'',parking:false};
const caseScene={stands:[stand],paths:[scene.paths[0],connector,{a:join,b:taxi,type:1,name:'A',parking:false}]};
const actualRoute={holdingConfirmed:true,points:[exit,join,taxi]};
const joinMove=M.taxiMove({...exit,hdg:90,gs:0},reverse,caseScene,airport,actualRoute,stand);
assert(joinMove?.routed && joinMove.distance>12 && joinMove.distance<14,'confirmed unnamed short MSFS apron link is accepted');
assert.equal(M.taxiMove({...exit,hdg:90,gs:0},reverse,caseScene,airport,null,stand),null,'unnamed edge still needs a confirmed route');
assert.equal(M.taxiMove({...exit,hdg:90,gs:0},reverse,{...caseScene,paths:[{...connector,type:2}]},airport,actualRoute,stand),null,'runway type never accepted');
const j={...joinMove,started:now,deadline:now+60000};
assert.equal(M.update(j,{...exit,onGround:true,gs:0,at:now+5000},now+5000),'pending');
assert.equal(M.update(j,{...join,onGround:true,gs:0,at:now+15000},now+15000),'done');
// The shortest path starts west, behind a plane facing east after pushback.
const {TaxiNet}=require('../src/taxi');
const raw={lat:49,lon:2.55,names:['','A'],parkings:[],points:[
 {x:0,z:160,type:0},{x:-14,z:160,type:0},{x:70,z:225,type:0},{x:130,z:115,type:2}
],paths:[[0,1],[1,3],[0,2],[2,3]].map(([start,end])=>({type:1,start,end,nameIndex:1}))};
const net=new TaxiNet(raw,airport.runways);
const start=net.points[0];
const rw={...require('../src/runways').ends(airport.runways)[0],threshold:{lat:49,lon:2.55}};
const old=net.toRunway(start,rw);
assert(old?.holdingConfirmed&&old.points[1].lon<start.lon,'le chemin générique démarre en arrière');
const planned=net.historicalTaxiToRunway({...start,hdg:90},rw,{to:start},geo.dest(start,180,80/1852));
assert(planned?.holdingConfirmed&&planned.points[1].lon>start.lon,'après repoussage choisit la branche avant connectée');
assert(!net.historicalTaxiToRunway({...start,hdg:90},rw,{to:geo.dest(start,0,50/1852)},geo.dest(start,180,80/1852)),'pas de trajet depuis un arrêt non confirmé');
assert(net.historicalTaxiToRunway({...net.points[3],hdg:90},rw,{to:net.points[3]},geo.dest(start,180,80/1852)).atHold,'ne repart pas si le point d’arrêt est atteint');
// Separated corridors can run concurrently; intersection or shared endpoint cannot.
const crossing={from:geo.dest(exit,0,20/1852),to:geo.dest(exit,180,20/1852)};
assert(M.conflicts(reverse,[crossing]));
assert(M.conflicts(reverse,[{from:reverse.to,to:taxi}]));
const far={from:geo.dest(reverse.from,0,.4),to:geo.dest(reverse.to,0,.4)};
assert(!M.conflicts(reverse,[far]));
async function run(){
 const ref=Date.parse('2026-12-14T18:00:00Z');
 const row={icao:'4d0099',callsign:'AFR208',t:'A320',from:{airport:'LFPG',time:(ref+10*60000)/1000,seen:'low'}};
 const objects=new Map(),commands=[];
 const sim={objects:()=>objects,async createGroundObserved(title,f){objects.set(1,{...f,hdg:f.track,gs:0,onGround:true,at:now});return 1},async remove(id){objects.delete(id)},async setGroundObservedWaypoint(id,to,kt,reverse){commands.push({id,to,kt,reverse})}};
 const h=new HistoryTraffic({sim,source:{history:async()=>({status:'ok',flights:[row]}),arrivals:async()=>({status:'ok',flights:[]})},model:f=>({title:'AFR A320',type:f.type,livery:true}),clock:()=>now});
 const tick=async(extra={})=>{user.at=now;user.simTime=now;for(const p of objects.values())p.at=now;return h.tick({enabled:true,airport,user,geometry:()=>routedScene,taxiRoute:p=>geo.nm(p,exit)<.01?{holdingConfirmed:true,points:[exit,taxi,hold]}:geo.nm(p,taxi)<.01?{holdingConfirmed:true,points:[taxi,hold]}:{holdingConfirmed:true,points:[hold]},maxAi:8,motionEnabled:true,mode:'real',now,...extra})};
 await tick();assert.equal(h.count(),1);assert.equal(commands.length,0);
 now+=6000;await tick();assert.equal(commands.length,1);assert.equal(commands[0].reverse,true);assert.equal(h.aircraft().length,0,'command not proof of motion');
 now+=5000;objects.set(1,{...geo.dest(stand,270,20/1852),gs:3,hdg:90,onGround:true,at:now});await tick();assert(h.rows()[0].status.includes('repoussage simulé confirmé'));
 now+=24000;objects.set(1,{...exit,gs:0,hdg:90,onGround:true,at:now});await tick();assert.equal(commands.length,2);assert.equal(commands[1].reverse,false);
 now+=5000;objects.set(1,{...geo.dest(exit,0,20/1852),gs:4,hdg:0,onGround:true,at:now});await tick();assert(h.rows()[0].status.includes('roulage simulé confirmé'));
 now+=30000;objects.set(1,{...taxi,gs:0,hdg:0,onGround:true,at:now});await tick();assert.equal(commands.length,3,'next connected taxiway is commanded after first leg');
 now+=25000;objects.set(1,{...hold,gs:0,hdg:0,onGround:true,at:now});await tick();assert(h.rows()[0].status.includes('arrêt simulé'));
 await tick({blockedHex:new Set([row.icao])});assert.equal(h.count(),0,'live always preempts historical');
 console.log('Mouvements historiques : connecteur + taxi, confirmation SimConnect, protection pistes et priorité live.');
}
async function rotation(){
 now=Date.parse('2026-12-21T18:00:00Z');
 const ref=Date.parse('2026-12-14T18:00:00Z');
 const arrival={icao:'4d0099',callsign:'AFR101',t:'A320',to:{airport:'LFPG',time:(ref-5*60000)/1000,seen:'low'}};
 let dep=null,created=0,removed=0;
 const objects=new Map(),commands=[];
 const sim={objects:()=>objects,async createGroundObserved(_,f){created++;objects.set(9,{...f,hdg:f.track,gs:0,onGround:true,at:now});return 9},async remove(){removed++;objects.clear();},async setGroundObservedWaypoint(id,to,kt,reverse){commands.push({id,reverse});}};
 const h=new HistoryTraffic({sim,source:{history:async()=>({status:'ok',flights:dep?[dep]:[]}),arrivals:async()=>({status:'ok',flights:[arrival]})},model:f=>({title:'AFR A320',type:f.type,livery:true}),clock:()=>now});
 const tick=async()=>{user.at=now;user.simTime=now;for(const p of objects.values())p.at=now;await h.tick({enabled:true,airport,user,geometry:()=>scene,maxAi:8,motionEnabled:true,mode:'real',now});};
 await tick();assert(h.claimed().has('AFR101'));
 now+=6*60000;dep={icao:arrival.icao,callsign:'AFR208',t:'A320',from:{airport:'LFPG',time:(ref+16*60000)/1000,seen:'low'}};
 await tick();
 assert.deepEqual(commands,[{id:9,reverse:true}]);assert(h.claimed().has('AFR208'));assert(!h.claimed().has('AFR101'));
 assert.equal(created,1);assert.equal(removed,0);assert.equal(h.units.get('AFR208').id,9);
}
async function concurrent(){
 now=Date.parse('2026-12-21T18:00:00Z');
 const ref=Date.parse('2026-12-14T18:00:00Z');
 const apron=[stand,{...geo.dest(stand,90,.5),name:'A2',radius:22,hdg:90,commercial:true,linked:true},{...geo.dest(stand,90,1),name:'A3',radius:22,hdg:90,commercial:true,linked:true}];
 const paths=apron.map(a=>({a,b:geo.dest(a,270,60/1852),parking:true}));
 const flights=apron.map((a,i)=>({icao:'4d009'+i,callsign:'AFR20'+i,t:'A320',from:{airport:'LFPG',time:(ref+10*60000)/1000,seen:'low'}}));
 let id=0;const objects=new Map(),commands=[];
 const sim={objects:()=>objects,async createGroundObserved(_,f){objects.set(++id,{...f,hdg:f.track,gs:0,onGround:true,at:now});return id;},async remove(i){objects.delete(i);},async setGroundObservedWaypoint(i,to,kt,reverse){commands.push({i,to,reverse});}};
 const h=new HistoryTraffic({sim,source:{history:async()=>({status:'ok',flights}),arrivals:async()=>({status:'ok',flights:[]})},model:f=>({title:'AFR A320',type:f.type,livery:true}),clock:()=>now});
 const tick=async()=>{user.at=now;user.simTime=now;for(const p of objects.values())p.at=now;await h.tick({enabled:true,airport,user,geometry:()=>({stands:apron,paths}),maxAi:8,motionEnabled:true,mode:'real',now});};
 await tick();assert.equal(h.count(),3);
 now+=6000;await tick();assert.equal(commands.length,2,'two independent pushbacks; not three');assert.equal(new Set(commands.map(c=>c.i)).size,2);
 now+=1000;await tick();assert.equal(commands.length,2,'pending commands reserve both slots');
 await h.clear();
}
async function stopResume(){
 now=Date.parse('2026-12-21T18:00:00Z');
 const ref=Date.parse('2026-12-14T18:00:00Z');
 const row={icao:'4d0099',callsign:'AFR208',t:'A320',from:{airport:'LFPG',time:(ref+10*60000)/1000,seen:'low'}};
 let own={...user};const originalOwn={...own},objects=new Map(),commands=[];let removed=0;
 const sim={objects:()=>objects,async createGroundObserved(_,f){objects.set(11,{...f,hdg:f.track,gs:0,onGround:true,at:now});return 11},async remove(){removed++;objects.clear()},async setGroundObservedWaypoint(id,to,kt,reverse){commands.push({id,to,kt,reverse})},async stopGroundObserved(id,to){commands.push({id,to,stop:true})}};
 const h=new HistoryTraffic({sim,source:{history:async()=>({status:'ok',flights:[row]}),arrivals:async()=>({status:'ok',flights:[]})},model:f=>({title:'AFR A320',type:f.type,livery:true}),clock:()=>now});
 const tick=async()=>{own.at=now;own.simTime=now;for(const p of objects.values())p.at=now;await h.tick({enabled:true,airport,user:own,currentUser:()=>own,geometry:()=>routedScene,taxiRoute:p=>geo.nm(p,exit)<.01?{holdingConfirmed:true,points:[exit,taxi,hold]}:{holdingConfirmed:true,points:[taxi,hold]},maxAi:8,motionEnabled:true,mode:'real',now});};
 const set=(pos,gs,hdg=0)=>objects.set(11,{...pos,gs,hdg,onGround:true,at:now});
 await tick();now+=6000;await tick();assert(commands[0].reverse);
 now+=30000;set(exit,0,90);await tick();assert.equal(commands.length,2);
 now+=5000;set(geo.dest(exit,0,20/1852),4);await tick();
 own={...originalOwn,...taxi};now+=1000;await tick();assert.equal(commands.length,3);assert(commands[2].stop);assert.equal(commands[2].id,11);assert.equal(removed,0);
 now+=2000;set(geo.dest(exit,0,24/1852),0);await tick();assert(!h.units.get(row.callsign).motion.pause.confirmed);
 now+=2000;await tick();assert(h.units.get(row.callsign).motion.pause.confirmed);assert(h.rows()[0].status.includes('arrêt simulé'));
 now+=3000;await tick();assert.equal(commands.length,3,'no resumption while pilot blocks path');
 own={...originalOwn};now+=1000;await tick();assert.equal(commands.length,3,'must confirm clear path');
 now+=3000;await tick();assert.equal(commands.length,4);assert(!commands[3].stop);assert.equal(commands[3].id,11);assert(geo.nm(commands[3].to,taxi)<.001);assert.equal(removed,0);
 now+=30000;set(taxi,0);await tick();assert.equal(commands.length,5,'continues next scene link');assert.equal(removed,0);
 await h.clear();
}
run().then(rotation).then(concurrent).then(stopResume).catch(e=>{console.error(e);process.exitCode=1;});
