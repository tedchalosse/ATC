'use strict';
const assert=require('node:assert/strict'),geo=require('../src/geo'),RW=require('../src/runways');
const {HistoryNativeTraffic}=require('../src/history-native'),{HistoryTraffic}=require('../src/history-traffic');
const airport={icao:'LFQQ',lat:50.56,lon:3.1,alt:157,ilsRunways:['26'],runways:[{lat:50.56,lon:3.1,hdg:77,lengthM:2825,widthM:45,primary:'08',secondary:'26'}]};
const other={icao:'LFPG',lat:49.01,lon:2.55,alt:392},end=RW.ends(airport.runways).find(e=>e.name==='26');
const stand={...geo.dest(airport,0,.65),name:'A1',radius:23,hdg:90,commercial:true,linked:true},stand2={...geo.dest(stand,90,.5),name:'A2',radius:23,hdg:90,commercial:true,linked:true};
const base=Date.parse('2026-12-21T18:00:00Z'),reference=Date.parse('2026-12-14T18:00:00Z');
const dep={hex:'4d0099',callsign:'AFR208',type:'A320',airport:'LFQQ',date:'2026-12-14',role:'dep',eventAt:reference+9*60000,from:'LFQQ',to:'LFPG'};
const arr={hex:'4d0098',callsign:'AFR209',type:'A320',airport:'LFQQ',date:'2026-12-14',role:'arr',eventAt:reference+6*60000,from:'LFPG',to:'LFQQ'};
const airports={LFQQ:airport,LFPG:other},ends={dep:end,arr:end};
let now=base,own={...geo.dest(airport,180,.7),onGround:true,gs:0,alt:157},events=[dep];
const positions=new Map(),states=new Map(),commands=[];let serial=0;
const pos=(p,gs,alt,onGround,track=end.hdg)=>({...p,gs,alt,onGround,track,hdg:track,at:now});
const approach=n=>pos(geo.dest(end.threshold,(end.hdg+180)%360,n),155,airport.alt+n*320,false);
const sim={objects:()=>positions,
 async createHistoryParkedNative(_,cs){const id=++serial;positions.set(id,pos(stand,0,157,true,90));states.set(id,{value:'sleep',runway:'26',at:now});commands.push(['dep',cs,id]);return id;},
 async createTerminalNative(_,cs){const id=++serial;positions.set(id,approach(18));states.set(id,{value:'pattern',runway:'26',at:now});commands.push(['arr',cs,id]);return id;},
 async setPlan(id){commands.push(['plan',id]);},terminalNativeState:id=>states.get(id),async remove(id){commands.push(['remove',id]);positions.delete(id);states.delete(id);}};
const model=f=>({title:'AFR',type:f.type,livery:true});const h=new HistoryNativeTraffic({sim,model,plan:()=>({path:'test-plan',fraction:1.5}),clock:()=>now});
const tick=async(extra={})=>{own.at=now;for(const p of positions.values())p.at=now;for(const s of states.values())s.at=now;await h.tick({enabled:true,airport,user:own,reference:reference+now-base,events,airports,ends,stands:[stand,stand2],cap:3,now,...extra});};
const step=async(id,p,v,extra={})=>{now+=2000;if(p)positions.set(id,{...p,at:now});states.set(id,{value:v,runway:'26',at:now});await tick(extra);};
(async()=>{
 await tick();assert.deepEqual(commands,[['dep',dep.callsign,1]]);events=[dep,arr];
 await step(1,null,'sleep');assert.equal(h.queued.id,1);assert.equal(h.unit,null);assert.equal(h.count(),1);assert(h.claimed().has(dep.callsign));assert(!h.reservation());assert(h.rows()[0].status.includes('priorité arrivée'));assert.equal(commands.length,1);
 now+=2000;await tick();assert.equal(h.unit.id,2);assert.equal(h.count(),2);assert.equal(h.reservation().callsign,arr.callsign);assert(h.claimedHex().has(dep.hex));assert(!commands.some(c=>c[0]==='remove'));
 await step(2,approach(17.5),'pattern');await step(2,approach(12),'pattern');await step(2,approach(10),'pattern');await step(2,approach(6),'landing');await step(2,approach(.1),'landing');
 await step(2,pos(geo.dest(end.threshold,end.hdg,.1),105,157,true),'rollout');
 const taxi=pos(geo.dest(geo.dest(end.threshold,end.hdg,.3),end.hdg+90,.075),18,157,true,end.hdg+90);await step(2,taxi,'taxi in');await step(2,taxi,'taxi in');assert(!h.reservation());
 let adopted;await step(2,pos(stand2,0,157,true),'shutdown');await step(2,pos(stand2,0,157,true),'shutdown',{adoptParked:(u)=>{adopted=u.id;return true;}});assert.equal(adopted,2);assert.equal(h.unit,null);assert.equal(h.queued.id,1);
 now+=2000;await tick();assert.equal(h.unit.id,1);assert.equal(h.queued,null);assert(!h.reservation());
 now+=2000;await tick();assert(commands.some(c=>c[0]==='plan'&&c[1]===1));assert.equal(h.reservation().callsign,dep.callsign);
 await step(1,pos(geo.dest(stand,90,.05),10,157,true,90),'taxi out');const hold=geo.dest(end.threshold,end.hdg+90,85/1852);await step(1,pos(hold,0,157,true),'taxi out',{holds:[hold]});assert.notEqual(h.unit.stage,'holding');await step(1,pos(hold,0,157,true),'taxi out',{holds:[hold]});assert.equal(h.unit.stage,'holding');assert(h.rows().find(x=>x.callsign===dep.callsign).status.includes('Point d’arrêt'));await step(1,pos(geo.dest(end.threshold,end.hdg,.2),65,157,true),'takeoff 1');await step(1,pos(geo.dest(end.threshold,end.hdg,.4),145,197,false),'takeoff 2');
 await step(1,pos(geo.dest(end.threshold,end.hdg,2.4),190,1000,false),'enroute');assert.equal(h.unit,null);assert.equal(h.outbound.get(1).id,1);assert(!h.reservation());assert(h.aircraft().find(a=>a.objectId===1).nativeOutbound);assert(!commands.some(c=>c[0]==='remove'));
 // Departed aircraft remains the same object when the player leaves ground scope.
 const hist=new HistoryTraffic({sim,source:{revision:1,history:async()=>({status:'ok',flights:[]}),arrivals:async()=>({status:'ok',flights:[]})},model,clock:()=>now});hist.native=h;hist.airport=airport.icao;hist.revision=1;hist.continuityKey='flight';
 now+=2000;own={...geo.dest(airport,end.hdg,13),gs:230,alt:6500,onGround:false,at:now,simTime:now};positions.set(1,pos(geo.dest(airport,end.hdg,15),220,6000,false));
 await hist.tick({enabled:true,nativeEnabled:true,user:own,airport:null,maxAi:8,mode:'real',isCurrent:()=>false,continuityCurrent:()=>true,continuityKey:'flight',now});
 assert.equal(hist.airport,null);assert.equal(hist.count(),1);assert(hist.claimed().has(dep.callsign));assert(!commands.some(c=>c[0]==='remove'));
 now+=2000;own.at=now;positions.get(1).at=now;
 await hist.tick({enabled:true,nativeEnabled:true,user:own,airport:null,maxAi:8,mode:'real',blockedHex:new Set([dep.hex]),isCurrent:()=>false,continuityCurrent:()=>true,continuityKey:'flight',now});assert.equal(hist.count(),0);assert(commands.some(c=>c[0]==='remove'&&c[1]===1));
 console.log('File ATS : priorité arrivée, départ repris sur même objet, montée conservée hors zone locale, priorité live et réservation unique.');
})().catch(e=>{console.error(e);process.exitCode=1;});
