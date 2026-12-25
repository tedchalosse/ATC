'use strict';
const assert=require('node:assert/strict'),geo=require('../src/geo'),RW=require('../src/runways');
const {HistoryNativeTraffic,candidates,verifiedEnd}=require('../src/history-native');
const {writeHistoryNative}=require('../src/plan');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const airport={icao:'LFQQ',lat:50.56,lon:3.1,alt:157,ilsRunways:['26'],runways:[{lat:50.56,lon:3.1,hdg:77,lengthM:2825,widthM:45,primary:'08',secondary:'26'}]};
const other={icao:'LFPG',lat:49.01,lon:2.55,alt:392};
const end=RW.ends(airport.runways).find(e=>e.name==='26');
const stand={...geo.dest(airport,0,.65),name:'A1',radius:23,hdg:90,commercial:true,linked:true};
const own={...geo.dest(airport,180,.7),onGround:true,gs:0,alt:157};
const reference=Date.parse('2026-12-14T18:00:00Z'),base=Date.parse('2026-12-21T18:00:00Z');
const dep={hex:'4d0099',callsign:'AFR208',type:'A320',airport:'LFQQ',date:'2026-12-14',role:'dep',eventAt:reference+9*60000,from:'LFQQ',to:'LFPG'};
const arr={hex:'4d0098',callsign:'AFR209',type:'A320',airport:'LFQQ',date:'2026-12-14',role:'arr',eventAt:reference+6*60000,from:'LFPG',to:'LFQQ'};
const airports={LFQQ:airport,LFPG:other},ends={dep:end,arr:end};
assert.equal(candidates([dep,arr],reference,airport,airports,ends,[]).length,2);
const future={...dep,eventAt:reference+65*60000};
assert.equal(candidates([future],reference,airport,airports,ends,[]).length,0,'not eligible to start ATS yet');
assert.equal(candidates([future],reference,airport,airports,ends,[],{departureHorizon:90}).length,1,'reserve future observed departure before static parking');
assert.equal(candidates([dep,arr],reference,airport,airports,ends,['08']).length,0);
assert(!verifiedEnd({...airport,ilsRunways:[]},end,'arr','A320'));
assert.equal(candidates([{...dep,to:'XXXX'}],reference,airport,airports,ends,[]).length,0);
const {Controller}=require('../src/controller');
const ctl=new Controller({delay:0,settings:{lang:'fr',hearOthers:false}});
ctl.aptFor=()=>airport;
ctl.historyReservation={airport:airport.icao,pair:end.pair,runway:end.name,role:'arr',callsign:arr.callsign};
assert.equal(ctl.runwayTraffic(end,'dep',[],4).free,false);
assert.equal(ctl.runwayTraffic(end,'dep',[],4).on.length,0,'reservation never invents an occupied position');
const opposite=RW.ends(airport.runways).find(e=>e.name==='08');
assert.equal(ctl.runwayTraffic(opposite,'dep',[],4).reserved,true);
ctl.historyReservation={airport:'LFPG',pair:end.pair,runway:end.name};
assert.equal(ctl.runwayTraffic(end,'dep',[],4).free,true,'other airport reservation cannot block');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'atc-history-native-'));
let now=base;
function fixture(events){
 const positions=new Map(),commands=[],logs=[];let nativeState={value:'init',runway:'26',at:now};
 const sim={objects:()=>positions,
  async createHistoryParkedNative(title,cs,icao){assert.equal(cs,dep.callsign);assert.equal(icao,airport.icao);commands.push('create-dep');positions.set(1,{...stand,at:now,alt:airport.alt,gs:0,onGround:true});return 1},
  async createTerminalNative(title,cs,num,p,fraction){assert.equal(cs,arr.callsign);assert.equal(fraction,1.5);commands.push('create-arr');positions.set(1,{...geo.dest(end.threshold,(end.hdg+180)%360,18),alt:airport.alt+5760,track:end.hdg,at:now,gs:180,onGround:false});return 1},
  async setPlan(id,p){assert.equal(id,1);assert(fs.existsSync(p+'.pln'));commands.push('plan')},
  terminalNativeState(){return nativeState},
  async remove(){commands.push('remove');positions.clear()}
 };
 const h=new HistoryNativeTraffic({sim,model:f=>({title:'AFR',type:f.type,livery:true}),plan:(f,c)=>writeHistoryNative(temp,f,c),clock:()=>now,log:m=>logs.push(m)});
 const tick=async(extra={})=>{own.at=now;for(const p of positions.values())p.at=now;nativeState.at=now;await h.tick({enabled:true,airport,user:own,reference:reference+now-base,events,airports,ends,stands:[stand],cap:3,now,...extra});};
 const step=async(p,state,extra={})=>{now+=2000;nativeState={value:state,runway:'26',at:now};if(p)positions.set(1,{...p,at:now});await tick(extra);};
 return {h,positions,commands,logs,tick,step,setState:s=>{nativeState=s}};
}
(async()=>{
 let r=fixture([dep]);await r.tick();assert.deepEqual(r.commands,['create-dep']);assert(!r.h.reservation(),'parked aircraft does not reserve runway');assert.equal(r.h.aircraft().length,0);
 await r.step(null,'sleep');assert.deepEqual(r.commands,['create-dep','plan']);assert.equal(r.h.unit.stage,'requested');assert(r.h.reservation());
 await r.step({...geo.dest(stand,90,.05),alt:157,gs:10,onGround:true,hdg:90},'taxi out');
 assert.equal(r.h.unit.stage,'taxi');assert.equal(r.h.rows()[0].status.includes('Roulage départ confirmé'),true);
 await r.step({...geo.dest(end.threshold,end.hdg,.2),alt:157,gs:65,onGround:true,track:end.hdg},'takeoff 1');
 assert.equal(r.h.unit.stage,'roll');assert(r.h.reservation());
 await r.step({...geo.dest(end.threshold,end.hdg,.4),alt:197,gs:145,onGround:false,track:end.hdg},'takeoff 2');
 assert.equal(r.h.unit.stage,'airborne');assert(r.h.reservation());assert(r.logs.some(x=>x.includes('décollage')));
 await r.step({...geo.dest(end.threshold,end.hdg,2.4),alt:1000,gs:190,onGround:false,track:end.hdg},'enroute');assert(!r.h.reservation());
 await r.step({...geo.dest(end.threshold,end.hdg,9),alt:3000,gs:220,onGround:false,track:end.hdg},'enroute');assert.equal(r.h.count(),1);assert.equal(r.h.aircraft()[0].objectId,1);assert(r.h.aircraft()[0].nativeOutbound);assert(!r.h.reservation());
 await r.step({...geo.dest(end.threshold,end.hdg,28),alt:7000,gs:250,onGround:false,track:end.hdg},'enroute');assert.equal(r.h.count(),0);
 now=base;r=fixture([arr]);await r.tick();assert.deepEqual(r.commands,['create-arr']);assert(r.h.reservation());assert.equal(r.h.aircraft().length,0);
 const approach=n=>({...geo.dest(end.threshold,(end.hdg+180)%360,n),alt:airport.alt+n*320,gs:155,onGround:false,track:end.hdg});
 await r.step(approach(17.5),'pattern');assert.equal(r.h.unit.stage,'approach');
 await r.step(approach(12),'pattern');await r.step(approach(10),'pattern');await r.step(approach(6),'landing');assert.equal(r.h.unit.stage,'final');
 await r.step(approach(.1),'landing');
 await r.step({...geo.dest(end.threshold,end.hdg,.1),alt:157,gs:105,onGround:true,track:end.hdg},'rollout');assert.equal(r.h.unit.stage,'touch');assert(r.h.reservation());
 const taxi={...geo.dest(geo.dest(end.threshold,end.hdg,.3),end.hdg+90,.075),alt:157,gs:18,onGround:true,track:end.hdg+90};
 await r.step(taxi,'taxi in');assert(r.h.reservation());await r.step(taxi,'taxi in');assert(!r.h.reservation());assert.equal(r.h.unit.stage,'vacated');
 await r.step({...stand,alt:157,gs:0,onGround:true},'shutdown');assert.equal(r.h.unit.stage,'parked');
 let adopted;await r.step({...stand,alt:157,gs:0,onGround:true},'shutdown',{adoptParked:(u,p)=>{adopted=u.id;return true;}});assert.equal(adopted,1);assert.equal(r.h.count(),0);assert(!r.commands.includes('remove'),'arrived aircraft handed to parking pool without removal');

 now=base;r=fixture([dep]);
 r.positions.set(1,{...stand,at:now,alt:157,gs:0,onGround:true});
 await r.tick({reuseParked:()=>({id:1}),releaseParked:()=>{throw Error('réutiliser plutôt que supprimer');}});
 assert.equal(r.h.unit.id,1);assert.equal(r.h.unit.stage,'parking');assert.deepEqual(r.commands,[]);
 await r.step(null,'sleep');
 assert.deepEqual(r.commands,['plan']);assert.equal(r.h.unit.id,1);
 now=base;r=fixture([{...dep,eventAt:reference+20*60000}]);await r.tick();assert.deepEqual(r.commands,['create-dep']);await r.step(null,'sleep');assert.equal(r.h.unit.stage,'parking');assert(!r.h.reservation());assert(!r.commands.includes('plan'));await r.h.clear();
 now=base;r=fixture([dep]);await r.tick({canAdmit:false});assert.equal(r.commands.length,0);
 await r.tick({user:{...own,onGround:false,alt:3000},currentUser:()=>({...own,onGround:false,alt:3000})});assert.equal(r.commands.length,0);
 await r.tick({traffic:[{...end.threshold,onGround:true}]});assert.equal(r.commands.length,0);
 await r.tick();now+=2000;r.setState({value:'taxi out',runway:'08',at:now});await r.tick();assert.equal(r.h.count(),0);assert(!r.commands.includes('plan'));

 now=base;r=fixture([arr]);await r.tick();await r.step(approach(17.5),'pattern');await r.step(approach(6),'landing');assert.equal(r.h.count(),0,'no approach without confirmed samples');
 assert(!r.logs.some(s=>s.includes('toucher')));
 // Native engine uses the same historical identity/cap as the existing parking engine.
 const {HistoryTraffic}=require('../src/history-traffic');now=base;
 const histRow={icao:dep.hex,callsign:dep.callsign,t:dep.type,from:{airport:dep.from,time:dep.eventAt/1000,seen:'low'},to:{airport:dep.to,time:(dep.eventAt+45*60000)/1000,seen:'ground'}};
 const r2=fixture([dep]);const sim=r2.h.sim;let staticCreations=0;
 sim.createGroundObserved=async()=>{staticCreations++;throw Error('duplicate static creation')};
 const hist=new HistoryTraffic({sim,source:{history:async()=>({status:'ok',flights:[histRow]}),arrivals:async()=>({status:'ok',flights:[]})},model:f=>({title:'AFR',type:f.type,livery:true}),nativePlan:(f,c)=>writeHistoryNative(temp,f,c),clock:()=>now});
 own.at=now;own.simTime=now;await hist.tick({enabled:true,airport,user:own,geometry:()=>({stands:[stand],paths:[]}),maxAi:4,mode:'real',nativeEnabled:true,airportDb:airports,nativeEnds:ends,now});
 assert.equal(hist.count(),1);assert.equal(staticCreations,0);assert(hist.claimed().has(dep.callsign));assert(!hist.reservation());
 await hist.clear();assert.equal(hist.count(),0);
 // The future record must retain a real ordered endpoint pair; move both observed timestamps together.
 const futureRow={...histRow,from:{...histRow.from,time:future.eventAt/1000},to:{...histRow.to,time:(future.eventAt+45*60000)/1000}};
 const early=new HistoryTraffic({sim,source:{history:async()=>({status:'ok',flights:[futureRow]}),arrivals:async()=>({status:'ok',flights:[]})},model:f=>({title:'AFR',type:f.type,livery:true}),nativePlan:(f,c)=>writeHistoryNative(temp,f,c),clock:()=>now});
 await early.tick({enabled:true,airport,user:own,geometry:()=>({stands:[stand],paths:[]}),maxAi:4,mode:'real',nativeEnabled:true,airportDb:airports,nativeEnds:ends,now});
 assert.equal(early.count(),0);assert.equal(staticCreations,0,'future native candidate must not become static');
 await early.clear();
 fs.rmSync(temp,{recursive:true,force:true});
 console.log('ATS historique : départ, approche, toucher, dégagement, parking, réservations, contrôle contradictoire et priorité live validés par SimConnect simulé.');
})().catch(e=>{console.error(e);process.exitCode=1;});
