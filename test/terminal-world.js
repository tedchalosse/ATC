'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo'), RW=require('../src/runways');
const {TerminalTraffic,supportsTerminalTraffic,candidate}=require('../src/terminal-traffic');
const {LiveRunwaySource}=require('../src/live-runway-source');
// Géométries de test synthétiques, aucune affirmation sur une procédure publiée.
const berlin={icao:'EDDB',lat:52.36,lon:13.50,alt:157,runways:[
  {lat:52.37,lon:13.50,hdg:70,lengthM:3600,widthM:45,primary:'06L',secondary:'24R'},
  {lat:52.35,lon:13.50,hdg:70,lengthM:4000,widthM:45,primary:'06R',secondary:'24L'}]};
const high={icao:'SPZO',lat:-13.53,lon:-71.94,alt:10860,runways:[
  {lat:-13.53,lon:-71.94,hdg:100,lengthM:3400,widthM:45,primary:'10',secondary:'28'}]};
let now=Date.now();
function observed(apt,end,id='DLH401',hex='3cd001'){return {...geo.dest(end.threshold,(end.hdg+180)%360,17),hex,flight:id,t:'A320',
  alt_geom:apt.alt+17*320,alt_baro:apt.alt+17*320,gs:190,track:end.hdg,seen_pos:1,geom_rate:-1000};}
async function run(){
 assert(supportsTerminalTraffic(berlin));assert(supportsTerminalTraffic(high));assert(!supportsTerminalTraffic({icao:'EDDB'}));
 const ends=RW.ends(berlin.runways), end=ends.find(e=>e.name==='24L'), other=ends.find(e=>e.name==='24R');
 const row=observed(berlin,end);assert(candidate(row,now,now,berlin,end));assert(!candidate(row,now,now,berlin,other));
 const highEnd=RW.ends(high.runways)[0], highRow=observed(high,highEnd,'LAN401','e80401');assert(candidate(highRow,now,now,high,highEnd));
 const source=new LiveRunwaySource({now:()=>now,fetcher:async()=>new Response(JSON.stringify({ac:[highRow],now}),{headers:{'content-type':'application/json'}})});
 const packet=await source.sampleTerminal(high);assert.equal(packet.aircraft.length,1,'filtre altitude relative');
 const objects=new Map();let creates=0, waypoints=[],raw=[];
 const terminal=new TerminalTraffic({sim:{objects:()=>objects,createGuidedTerminal:async(_,c)=>{creates++;return 1;},
 setTerminalWaypoints:async(_,r)=>{waypoints=r;},createTerminalNative:async()=>{throw Error('natif interdit')},remove:async id=>objects.delete(id)},
 source:{sampleTerminal:async()=>({status:'ok',aircraft:raw,observedAt:now})},model:()=>({title:'airliner'}),clock:()=>now});
 const input=(apt,arr)=>({user:{...apt,onGround:true,gs:0,at:now,simTime:now},airport:apt,ends:arr,enabled:true,now,maxAi:15,density:100,nativeEnabled:false});
 await terminal.tick(input(berlin,ends));assert.equal(creates,0);
 now+=91000;raw=[row];await terminal.tick(input(berlin,ends));assert.equal(creates,1);
 assert.equal(terminal.aircraft(now).length,0,'pas visible avant télémétrie');
 objects.set(1,{...row,alt:row.alt_geom,at:now,onGround:false});
 assert.equal(terminal.aircraft(now).length,1);assert.equal(terminal.units.get(row.flight).end.name,'24L');
 assert(waypoints.every(w=>geo.nm(w,end.threshold)>=5.99));
 // Un changement de contexte retire l'ancien objet puis réacquiert uniquement un écho du nouvel aéroport.
 now+=91000;raw=[highRow];await terminal.tick(input(high,RW.ends(high.runways)));assert.equal(creates,2);
 assert(waypoints.every(w=>w.alt>=high.alt+2300));objects.set(1,{...highRow,alt:highRow.alt_geom,at:now,onGround:false});assert.equal(terminal.aircraft(now).length,1);
 console.log('Approches monde : EDDB (pistes parallèles), altitude élevée, écho réel et suivi extérieur confirmés.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
