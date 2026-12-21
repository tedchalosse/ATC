'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const {GroundTraffic}=require('../src/ground-traffic');
const {LiveRunwaySource}=require('../src/live-runway-source');
const apt={icao:'LFPG',lat:49.01,lon:2.55,alt:392,runways:[{lat:49.0255,lon:2.557,hdg:86,lengthM:4200,widthM:45,primary:'09L',secondary:'27R'}]};
const p=geo.dest(apt,180,0.6),g={paths:[],stands:[{...p,radius:36,hdg:90}]};
const row={...p,flight:'AFR871',hex:'abcdef',t:'A320',alt_baro:'ground',gs:0,track:90,seen_pos:0,rc:186};
async function setup({parked=true}={}){
 let now=Date.now(), rows=[parked?row:{...row,gs:4}],present=null, user=apt;
 const geometry=parked?g:{paths:[{a:p,b:geo.dest(p,90,.1)}],stands:[]};
 const objects=new Map(),created=[],removed=[];
 const sim={objects:()=>objects,createGroundObserved:async(title,c)=>{created.push(c);const id=created.length;objects.set(id,{...c,onGround:true,gs:0,at:now});return id;},remove:async id=>{removed.push(id);objects.delete(id);}};
 const e=new GroundTraffic({sim,source:{sampleGround:async()=>({status:'ok',aircraft:rows,observedAt:now,presentHex:present??rows.map(c=>c.hex)})},model:()=>({title:'A320',type:'A320'}),clock:()=>now});
 const tick=async(dt=0,airborne=false)=>{now+=dt;for(const o of objects.values())o.at=now;await e.tick({user:{...user,onGround:!airborne,alt:airborne?apt.alt+1000:apt.alt,at:now,simTime:now},airport:apt,enabled:true,now,maxAi:20,geometry:()=>geometry});};
 await tick();assert.equal(created.length,1);const original=e.units.get(row.flight).c.seenAt;
 return {e,created,removed,original,tick,setRows:(r,h=null)=>{rows=r;present=h;},setUser:p=>user=p,objects};
}
(async()=>{
 // An omitted snapshot must not flicker a confirmed parked model.
 let x=await setup();
 x.setRows([]);await x.tick(45000);
 assert.equal(x.created.length,1);assert.deepEqual(x.removed,[]);
 assert.equal(x.e.aircraft()[0].lastObservedAt,x.original);
 assert(x.e.aircraft()[0].held);assert.match(x.e.rows()[0].status,/actualisation/);assert.match(x.e.diagnostics(apt)[0].reason,/dernier écho/);
 x.setRows([row]);await x.tick(45000);
 assert.equal(x.created.length,1);assert.deepEqual(x.removed,[]);assert.equal(x.e.aircraft()[0].held,false);
 // Keep the same model through short final/initial climb while still in the airport area.
 x=await setup();await x.tick(1000,true);assert.equal(x.created.length,1);assert.deepEqual(x.removed,[]);
 // A reported parking-track change at zero speed is not reliable heading motion.
 x=await setup();x.setRows([{...row,track:200}]);await x.tick(45000);
 assert.deepEqual(x.removed,[]);assert.equal(x.created.length,1);
 // A different newly observed aircraft at the same position must displace the held unit.
 x=await setup();x.setRows([{...row,hex:'aabbcc',flight:'AFR79CU'}]);await x.tick(45000);
 assert.deepEqual(x.removed,[1]);assert.equal(x.created.length,2);
 // Multiple missed polls: five-minute bound from the genuine last report.
 x=await setup();x.setRows([]);for(let i=0;i<6;i++)await x.tick(45000);assert.deepEqual(x.removed,[]);await x.tick(31000);
 assert.deepEqual(x.removed,[1]);assert.equal(x.created.length,1);assert.match(x.e.diagnostics(apt)[0].reason,/expiré/);
 // Explicit non-ground or rejected observation is contrary evidence.
 x=await setup();x.setRows([],['abcdef']);await x.tick(45000);assert.deepEqual(x.removed,[1]);assert.match(x.e.diagnostics(apt)[0].reason,/incompatible/);
 x=await setup();x.setRows([{...row,gs:80}]);await x.tick(45000);assert.deepEqual(x.removed,[1]);assert.match(x.e.diagnostics(apt)[0].reason,/vitesse/);
 // No grace for moving/uncertain traffic, proximity or missing physical position.
 x=await setup({parked:false});x.setRows([]);await x.tick(45000);assert.deepEqual(x.removed,[1]);assert.match(x.e.diagnostics(apt)[0].reason,/absent/);
 x=await setup();x.setRows([]);await x.tick(45000);x.setUser(geo.dest(p,180,120/1852));await x.tick(1000);assert.deepEqual(x.removed,[],'parked model remains when player taxis nearby');x.setUser(geo.dest(p,180,50/1852));await x.tick(1000);assert.deepEqual(x.removed,[1]);assert.match(x.e.diagnostics(p)[0].reason,/Proximité/);
 x=await setup();x.setRows([]);x.objects.clear();await x.tick(45000);assert.deepEqual(x.removed,[1]);
 const now=Date.now(), source=new LiveRunwaySource({now:()=>now,fetcher:async()=>new Response(JSON.stringify({now:now/1000,ac:[{...row,alt_baro:800}]}),{headers:{'content-type':'application/json'}})});
 const s=await source.sampleGround(apt);assert.equal(s.aircraft.length,0);assert.deepEqual(s.presentHex,['abcdef']);
 console.log('Sol ADS-B : rétention parking bornée, retour du relevé sans réinjection, refus explicites et protection locale vérifiés.');
})().catch(err=>{console.error(err);process.exitCode=1;});
