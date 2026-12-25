'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Controller}=require('../src/controller');
const {HistoryTraffic,historyEvents,plausibleParkingRows}=require('../src/history-traffic');
const {HistoryNativeTraffic}=require('../src/history-native');
const {writeHistoryNative}=require('../src/plan');
const HistoricalIfr=require('../src/history-ifr'),geo=require('../src/geo'),RW=require('../src/runways');
const date='2026-12-18',ref=Date.parse(date+'T13:00:00Z'),base=Date.parse('2026-12-25T13:00:00Z');
const airport={icao:'LFPG',name:'De Gaulle',lat:49.01,lon:2.55,alt:392,runways:[{lat:49.01,lon:2.55,hdg:90,lengthM:3500,widthM:45,primary:'09L',secondary:'27R'}],freqs:[{type:'clearance',name:'De Gaulle',mhz:121.965},{type:'ground',name:'De Gaulle Apron',mhz:121.58}]};
const dest={icao:'ENGM',name:'Oslo Gardermoen',lat:60.193,lon:11.10,alt:681,freqs:[]};
const end=RW.ends(airport.runways).find(e=>e.name==='09L');
const stand={...geo.dest(airport,0,.65),name:'A1',radius:23,hdg:90,commercial:true,linked:true},user={...geo.dest(airport,180,.7),onGround:true,gs:0,alt:392};
const row={icao:'4d0099',callsign:'AFR1474',t:'A320',from:{airport:'LFPG',time:(ref+20*60000)/1000,seen:'low'},to:{airport:'ENGM',time:(ref+150*60000)/1000,seen:'ground'}};
function setup(clock,aircraft,lang='fr',role='clearance',dep=airport){
  const c=new Controller({now:clock,settings:{lang}});
  c.dep=dep;c.arr=dest;c.plan={callsign:'LAT3146',origin:dep,dest};c.phase='gate';c.station=role;c.stationAptKey='dep';c.lastUser={...user,at:clock()};c.depRwy=end;c.aircraft=aircraft;
  return c;
}
function speak(c){const n=c.log.length;c.aiChatter(c.lastUser);return c.log.slice(n);}
const purposes=m=>m.map(x=>x.purpose);
const noFake=m=>assert.doesNotMatch(m.map(x=>x.text).join(' '),/squawk|transpondeur|SID|runway|piste|feet|pieds|FL[0-9]/i);
async function run(){
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'atc-history-ifr-'));let now=base;
 try{
  const [f]=historyEvents([row],'LFPG',date);
  assert(HistoricalIfr.boundToFlight(f));
  assert.equal(f.historyDeparture.to,'ENGM');
  assert(HistoricalIfr.boundToFlight(historyEvents([row,row],'LFPG',date)[0]));
  for(const other of [null,{...row.to,airport:'LFPG'},{...row.to,airport:'BAD'},{...row.to,seen:'unknown'},
    {...row.to,time:row.from.time-60},{...row.to,time:row.from.time+90000},{...row.to,time:1e16}]){
   assert(!historyEvents([{...row,to:other}],'LFPG',date)[0].historyDeparture,'missing or invalid opposite observation never proves an IFR departure');
  }
  assert(!historyEvents([row,{...row,to:{...row.to,airport:'EGLL'}},row],'LFPG',date)[0].historyDeparture,'conflicting observations remain ambiguous');
  assert(!historyEvents([row],'ENGM',date)[0].historyDeparture,'arrival is not a departure');
  const parked=plausibleParkingRows([row],'LFPG',date,now)[0];
  const positions=new Map([[1,{...stand,at:now,alt:airport.alt,gs:0,onGround:true}]]);
  const sim={objects:()=>positions};
  const stat=new HistoryTraffic({sim,source:{},model:()=>null,clock:()=>now});
  stat.units.set(f.callsign,{id:1,f:parked,stand,created:now});
  const staticContact=stat.staticAircraft()[0];
  assert(staticContact.historyReadyAtStand&&staticContact.historyDeparture.to==='ENGM');
  assert.equal(staticContact.to,'LFPG','legacy parking display stays unchanged');
  const old=setup(()=>now,[staticContact]);
  const standby=speak(old);
  assert.deepEqual(purposes(standby),['simulated-ai-ifr-request','simulated-ai-ifr-standby']);
  assert.match(standby[0].text,/ENGM/);assert.match(standby[1].text,/attendez/);
  noFake(standby);assert.equal(speak(old).length,0);
  assert.equal(old.lastToUser,null);assert.equal(old.expect,null);
  assert.equal(speak(setup(()=>now,[{...staticContact,motion:'pushback',gs:3}])).length,0,'never a retrospective preflight exchange');
  // Existing observed-motion-only radio is deliberately independent of the IFR
  // exchange. Already moving contacts still get exactly their ground exchange.
  const g=setup(()=>now,[{...staticContact,motion:'pushback',gs:3}],'fr','ground');
  assert.deepEqual(purposes(speak(g)),['simulated-ai-ground-clearance','simulated-ai-ground-readback']);
  assert.equal(speak(g).length,0);
  // Real MSFS historical native admission, real .PLN builder and controller.
  // SimConnect commands are a controlled fixture, never a live connection.
  positions.clear();const commands=[];
  const nativeSim={objects:()=>positions,async createHistoryParkedNative(){commands.push('create-dep');positions.set(1,{...stand,at:now,alt:airport.alt,gs:0,onGround:true});return 1},
   async setPlan(id,p){assert.equal(id,1);assert(fs.existsSync(p+'.pln'));commands.push('plan')},terminalNativeState:()=>({at:now,value:'sleep',runway:end.name}),
   async remove(){commands.push('remove');positions.clear()}};
  const h=new HistoryNativeTraffic({sim:nativeSim,model:x=>({title:'AFR fixture',type:x.type,livery:true}),plan:(x,c)=>writeHistoryNative(temp,x,c),clock:()=>now});
  const tick=async()=>{for(const p of positions.values())p.at=now;await h.tick({enabled:true,airport,user:{...user,at:now},reference:ref+(now-base),events:[f],airports:{LFPG:airport,ENGM:dest},ends:{dep:end,arr:end},stands:[stand],cap:3,now});};
  await tick();assert.deepEqual(commands,['create-dep']);assert.equal(h.aircraft().length,0);
  now+=2000;await tick();assert.equal(h.unit.stage,'parking');assert.deepEqual(commands,['create-dep']);
  const a=h.aircraft()[0];
  assert(a.historyIfrPlan&&HistoricalIfr.hasNativePlan(a,a.historyDeparture));
  const xml=fs.readFileSync(h.unit.plan.path+'.pln','utf8');
  assert.match(xml,/<FPType>IFR<\/FPType>/);assert.match(xml,/<DepartureID>LFPG<\/DepartureID>/);assert.match(xml,/<DestinationID>ENGM<\/DestinationID>/);
  const c=setup(()=>now,[a]);
  const msgs=speak(c);assert.deepEqual(msgs.map(m=>m.kind),['ai','atc-ai','ai']);
  assert.deepEqual(purposes(msgs),['simulated-ai-ifr-request','simulated-ai-ifr-clearance','simulated-ai-ifr-readback']);
  assert(msgs.every(m=>m.freq===121.965&&m.role==='clearance'&&m.simulated===true&&m.radioProvenance==='lat-msfs-native-ifr-plan'));
  assert.match(msgs[0].text,/AFR|Air France/);assert.match(msgs[1].text,/autorisé à destination de ENGM.*plan IFR de simulation/);
  assert.match(msgs[2].text,/ENGM.*plan IFR de simulation.*Air France/);
  assert(msgs[0].from===f.callsign&&msgs[1].to===f.callsign&&msgs[2].from===f.callsign);
  noFake(msgs);assert.equal(c.lastToUser,null);assert.equal(c.expect,null);assert.equal(c.phase,'gate');assert.equal(c.initialAlt,null);assert.equal(c.clearedFt,null);assert.equal(c.station,'clearance');
  assert.deepEqual(commands,['create-dep'],'radio never changes the MSFS object or its plan');
  assert.equal(speak(c).length,0);now+=60000;a.seenAt=now;assert.equal(speak(c).length,0,'no duplicate clearance after channel cadence');
  // Stereo-language test, same exact evidence.
  const english=speak(setup(()=>now,[a],'en'));
  assert.match(english[1].text,/cleared to ENGM, via the simulated IFR flight plan/);noFake(english);
  // A prior standby for the same object/event/receiver can be resolved once
  // the actual native plan is available, without replaying the initial call.
  old.aircraft=[a];assert.deepEqual(purposes(speak(old)),['simulated-ai-ifr-clearance','simulated-ai-ifr-readback']);assert.equal(speak(old).length,0);
  for(const patch of [{seenAt:now-6000},{seenAt:now+1},{gs:3},{nativeStage:'requested'},{nativeStage:'taxi'},{nativeStage:'parked'},{nativeOutbound:true},{onGround:false},
    {referenceAt:a.referenceAt+60000},{hex:'4d1234'},{airport:'LFBO'},{to:'EGLL'},{historyDeparture:null},{objectId:0},{callsign:'LAT3146'}]){
   assert.equal(speak(setup(()=>now,[{...a,...patch}])).length,0,JSON.stringify(patch));
  }
  for(const proof of [null,{...a.historyIfrPlan,source:'external'},{...a.historyIfrPlan,rules:'VFR'},{...a.historyIfrPlan,departure:{...a.historyDeparture,to:'EGLL'}}]){
   const m=speak(setup(()=>now,[{...a,historyIfrPlan:proof}]));
   assert.deepEqual(purposes(m),['simulated-ai-ifr-request','simulated-ai-ifr-standby']);noFake(m);
  }
  assert.equal(speak(setup(()=>now,[a,{...a,objectId:2}])).length,0,'ambiguous callsign');
  assert.equal(speak(setup(()=>now,[a],'fr','clearance',{...airport,freqs:[]})).length,0,'no unverified radio frequency');
  assert.equal(speak(setup(()=>now,[a],'fr','ground')).length,0,'no IFR clearance on apron frequency');
  assert.equal(speak(setup(()=>now,[a],'fr','tower')).length,0);
  assert.equal(speak(Object.assign(setup(()=>now,[a]),{expect:{required:['1234']}})).length,0,'player readback priority');
  assert.equal(speak(Object.assign(setup(()=>now,[a]),{lastUserTx:now-2000})).length,0,'player transmission priority');
  assert.equal(speak(Object.assign(setup(()=>now,[a]),{settings:{hearOthers:false}})).length,0);
  assert.equal(speak(setup(()=>now,[{...a,source:'adsb-ground'}])).length,0,'live ADS-B ground never receives a simulated IFR clearance');
  const live=speak(setup(()=>now,[{...a,source:'adsb',historical:false,nativeHistory:false}]));
  assert.equal(live.length,2);assert.match(live[1].text,/attendez/);noFake(live);
  // The actual native engine now assigns its plan as previously (not radio-
  // dependent). Even if the player tunes back into preflight, no late clearance.
  now=base+7*60000;await tick();assert.deepEqual(commands,['create-dep','plan']);
  const requested=h.aircraft()[0];assert.equal(requested.nativeStage,'requested');assert(!requested.historyIfrPlan);
  assert.equal(speak(setup(()=>now,[requested])).length,0);
  await h.clear();
  console.log('PASS historique IA : mêmes extrémités observées, plan IFR local réel, demande/autorisation/collationnement FR-EN uniquement au prévol, attente si plan absent, aucun inventaire de route, priorité joueur et repoussage inchangé.');
  return msgs;
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
if(require.main===module)run().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={run};
