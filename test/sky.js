'use strict';
const assert=require('node:assert/strict');
const { OpenSky }=require('../src/opensky');
const { Sky, parse, boxes, project }=require('../src/sky');
const { Engine }=require('../src/engine');
const { Sim }=require('../src/sim');
const { Controller }=require('../src/controller');
const { InitPosition, Waypoint }=require('node-simconnect');
const now=Date.now(), u={lat:46,lon:-7,alt:34000,agl:33000,onGround:false};
const cfg={others:true,traffic:true,liveSky:true,density:100,maxLive:8,maxAi:25,radiusNm:80};
const row=i=>[(0xabc000+i).toString(16),'AFR'+(i+1)+' ',null,Math.floor(now/1000),0,-7,46.2+i*0.02,10000,false,220,90,0,null,10300];
const rows=Array.from({length:30},(_,i)=>row(i));
async function run(){
 const bad=[8,3,5,6,9,10,7].map(n=>{const r=row(1); r[n]=null; r[13]=null; return r;});
 assert.equal(parse(bad,now).length,0);
 assert.equal(parse(rows,now+130000).length,0);
 assert.equal(parse([row(0),row(0)],now).length,1);
 assert.equal(boxes({...u,lon:179.8},80).length,2);
 const calls=[];
 const api=new OpenSky('.', {fetch:async(url,options)=>{
   if (url.includes('/token')) return {ok:true,json:async()=>({access_token:'abc'})};
   assert.equal(options.headers.Authorization,'Bearer abc');
   assert.match(url,/states\/all\?lamin=.*lamax=.*lomin=.*lomax=/);
   calls.push(url);
   return {ok:true,json:async()=>({states:rows})};
 }});
 const sky=new Sky(api,()=>{});
 await sky.update(u,cfg,now); assert.equal(calls.length,0);
 api.setCredentials('id','secret');
 await sky.update({...u,onGround:true},cfg,now);
 await sky.update(u,{...cfg,liveSky:false},now);
 assert.equal(calls.length,0);
 await sky.update(u,cfg,now);
 await sky.update(u,cfg,now+50000);
 assert.equal(calls.length,1);
 assert.equal(sky.flights(u,'AFR1',80,now).length,29);
 assert.equal(sky.flights(u,'AFR1',10,now).length,0);
 const list=sky.flights(u,'BY1172',80,now);
 assert.equal(list.length,30);
 assert(project(list[0],now+60000).lon > -7);
 const sim=new Sim(),created=[],removed=[],guides=[];
 sim.handle={
   aICreateNonATCAircraft(title,tail,start,req){
     assert(start instanceof InitPosition);assert.equal(start.onGround,false);assert.equal(start.heading,90);
     assert.equal(start.airspeed,428);assert(Math.abs(start.altitude-33793)<2);
     const id=100+created.length;
     created.push(tail);
     queueMicrotask(()=>{
       const job=sim.pending.get(req);sim.pending.delete(req);clearTimeout(job.timer);
       sim.objReq.set(id,req);job.resolve(id);
       sim.live.set(id,{onGround:false,lat:start.latitude,lon:start.longitude,gs:428,hdg:90,alt:start.altitude,at:Date.now()});
     });
     return req;
   },
   setDataOnSimObject(def,id,[wp]){
     assert(wp instanceof Waypoint);assert(wp.longitude>-7);assert.equal(wp.flags,20);guides.push(id);
   },
   requestDataOnSimObject(){},aIRemoveObject(id){removed.push(id);}
 };
 const e=new Engine({sim,settings:cfg,models:{usualType:()=> 'A320',pick:(a,t)=>({title:'FSLTL_'+a,type:t})}});
 e.setFlights([{id:'replay',callsign:'AFR1'}],list);
 assert.equal(e.flights.length,8);
 for(let i=0;i<10;i++){
   await e.tick(now,u,now+i*500);
   assert.equal(created.length,Math.min(i+1,8));
 }
 assert.equal(e.aircraft().length,8);
 assert.equal(guides.length,8);
 const c=new Controller(); c.station='center';c.phase='cruise';c.centerCur='Paris';c.aircraft=e.aircraft();c.aiChatter(u);
 assert.equal(c.log[0].from,'AFR1');
 assert.equal(c.log[1].kind,'atc-ai');
 e.setSettings({maxLive:4});e.setFlights([],list);await e.tick(now,u,now);
 assert.equal(e.aircraft().length,4);
 e.setSettings({maxAi:2});e.setFlights([],list);await e.tick(now,u,now);
 assert.equal(e.aircraft().length,2);
 e.setSettings({density:0});e.setFlights([],list);await e.tick(now,u,now);
 assert.equal(e.aircraft().length,0);assert.equal(removed.length,8);
 api.fetch=async()=>({ok:false,status:429,headers:{get:()=> '1800'}});
 await sky.update(u,cfg,now+61000);
 assert.match(sky.message,/Quota/);
 assert.equal(sky.next,now+61000+1800000);
 assert.equal(sky.flights(u,'',80,now+121000).length,0);
 let finish;
 const later=new Sky({configured:true,states:()=>new Promise(resolve=>{finish=resolve;})},()=>{});
 const work=later.update(u,cfg,now);later.reset();finish(rows);await work;
 assert.equal(later.rows.length,0);
 console.log('OK OpenSky, filtres, radio, SimConnect simulé, plafonds 8/4/2, quota et déconnexion');
}
run().catch(err=>{console.error(err);process.exitCode=1;});
