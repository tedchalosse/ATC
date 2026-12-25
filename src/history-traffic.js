'use strict';
// Historical observed flights; the simulated stand is assigned by LAT from
// the MSFS scene, NOT a report of current occupation. No fabricated flights.
const geo=require('./geo');
const RW=require('./runways');
const {parkingRadius}=require('./taxi');
const {referenceDay}=require('./flyitaly-source');
const {Diagnostics,positionState}=require('./traffic-diagnostics');
const Motion=require('./history-motion');
const HistoricalIfr=require('./history-ifr');
const {HistoryNativeTraffic,candidates:nativeCandidates}=require('./history-native');
const {withinMotion,distanceToSegment}=require('./ground-motion');
const DAY=86400000,MIN=60000,CAP=20;
const goodPos=p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&Math.abs(p.lat)<=90&&Math.abs(p.lon)<=180;
const meters=(a,b)=>geo.nm(a,b)*1852;
// The daily fallback means actual observed identities, NOT a reconstruction
// of their current hour. Rank realistic temporal matches first, then longer
// parking windows and finally the day's other observed flights.
function historyEvents(rows,icao,date){
 const base=Date.parse(date+'T00:00:00Z'),events=new Map(),ambiguousIfr=new Set();
 for(const x of rows||[]){
  const hex=String(x?.icao||'').toLowerCase(),cs=String(x?.callsign||'').trim().toUpperCase(),type=String(x?.t||'').trim().toUpperCase();
  if(!/^[0-9a-f]{6}$/.test(hex)||!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(cs)||!parkingRadius(type)||(Number(x.dbFlags)&13)!==0)continue;
  for(const [role,e] of [['dep',x.from],['arr',x.to]]){
   if(e?.airport!==icao||!['ground','low'].includes(e.seen)||!Number.isFinite(e.time))continue;
   const at=e.time*1000;if(at<base||at>=base+DAY)continue;
   const row={hex,callsign:cs,airline:cs.slice(0,3),type,airport:icao,date,role,eventAt:at,from:x.from?.airport||null,to:x.to?.airport||null};
   const key=hex+'|'+cs+'|'+role+'|'+at,previous=events.get(key);
   const historicalIfr=HistoricalIfr.observedDeparture(x,row);
   // Contradictory duplicates must not confer a simulated IFR destination;
   // preserve the existing movement selection independently.
   if(previous&&role==='dep'&&!HistoricalIfr.same(previous.historyDeparture,historicalIfr))ambiguousIfr.add(key);
   if(historicalIfr&&!ambiguousIfr.has(key))row.historyDeparture=historicalIfr;
   events.set(key,row);
  }
 }
 return [...events.values()];
}
const refTime=(date,time)=>Date.parse(date+'T00:00:00Z')+((time%DAY)+DAY)%DAY;
function localHistoryRows(rows,icao,date,simTime,existing=new Set()){
 const time=refTime(date,simTime),unique=new Map();
 for(const e of historyEvents(rows,icao,date)){
   const minutes=(e.eventAt-time)/MIN;
   const close=e.role==='dep'?minutes>=5&&minutes<=100:minutes<=-8&&minutes>=-80;
   const extended=e.role==='dep'?minutes>=0&&minutes<=360:minutes<=0&&minutes>=-360;
   const tier=close?0:extended?1:2;
   const row={...e,minutes,tier};
   const key=e.hex+'|'+e.callsign,prev=unique.get(key);
   if(!prev||tier<prev.tier||tier===prev.tier&&Math.abs(minutes)<Math.abs(prev.minutes))unique.set(key,row);
 }
 const out=[],hexes=new Set(),calls=new Set();
 const present=r=>existing.has(r.hex+'|'+r.callsign)?0:1;
 for(const row of [...unique.values()].sort((a,b)=>present(a)-present(b)||a.tier-b.tier||Math.abs(a.minutes)-Math.abs(b.minutes)||a.callsign.localeCompare(b.callsign))){
  if(hexes.has(row.hex)||calls.has(row.callsign))continue;hexes.add(row.hex);calls.add(row.callsign);out.push(row);
 }
 return out;
}
// "Heure réelle" is a reconstruction of parking intervals on the reference
// day, not the current occupancy of the real airport. Strongest evidence
// is an observed arrival followed by a departure of the SAME aircraft hex.
// If the history has only one endpoint, make a bounded, labelled estimate.
function plausibleParkingRows(rows,icao,date,time,existing=new Set()){
 const at=refTime(date,time),byHex=new Map();
 for(const e of historyEvents(rows,icao,date)){
  if(!byHex.has(e.hex))byHex.set(e.hex,[]);byHex.get(e.hex).push(e);
 }
 const out=[];
 for(const events of byHex.values()){
  events.sort((a,b)=>a.eventAt-b.eventAt||a.role.localeCompare(b.role));
  // Conflicting event identities at the same time are ambiguous.
  if(events.some((e,i)=>i&&e.eventAt===events[i-1].eventAt&&e.role!==events[i-1].role))continue;
  const previous=events.filter(e=>e.eventAt<=at).at(-1),next=events.find(e=>e.eventAt>at);
  let base=null,estimate=null,arrivalAt=null,departureAt=null,rotationDeparture=null;
  if(previous?.role==='dep')continue; // a departure is evidence of leaving
  if(previous?.role==='arr'&&next?.role==='dep'&&previous.type===next.type&&next.eventAt-previous.eventAt<=18*60*MIN){
   base=existing.has(previous.hex+'|'+previous.callsign)?previous:next;
   estimate='rotation observée';arrivalAt=previous.eventAt;departureAt=next.eventAt;rotationDeparture=next;
  }else if(previous?.role==='arr'&&at-previous.eventAt<=120*MIN&&(!next||next.role==='dep')){
   base=previous;estimate='arrivée récente';arrivalAt=previous.eventAt;
  }else if(!previous&&next?.role==='dep'&&next.eventAt-at<=90*MIN){
   base=next;estimate='départ proche';departureAt=next.eventAt;
  }
  if(base)out.push({...base,minutes:(base.eventAt-at)/MIN,tier:0,estimate,arrivalAt,departureAt,departureCallsign:departureAt?next.callsign:null,rotationDeparture});
 }
 const calls=new Set();
 return out.sort((a,b)=>Number(b.estimate==='rotation observée')-Number(a.estimate==='rotation observée')||
  Number(existing.has(b.hex+'|'+b.callsign))-Number(existing.has(a.hex+'|'+a.callsign))||Math.abs(a.minutes)-Math.abs(b.minutes))
  .filter(e=>{if(calls.has(e.callsign))return false;calls.add(e.callsign);return true;});
}
function standPool(geometry,airport){
 const stands=geometry?.stands||[],counts=new Map();
 for(const s of stands)counts.set(s.name,(counts.get(s.name)||0)+1);
 const r=RW.ends(airport.runways);
 return stands.filter(s=>goodPos(s)&&/^[A-Z]?\d+$/.test(s.name||'')&&counts.get(s.name)===1&&s.linked===true&&s.commercial===true&&
  Number.isFinite(s.radius)&&s.radius>=15&&s.radius<=100&&Number.isFinite(s.hdg)&&s.hdg>=0&&s.hdg<=360&&
  meters(s,airport)<7500&&r.length&&!r.some(e=>{const p=RW.project(e,s);return p.along>=-80&&p.along<=e.lengthM+80&&Math.abs(p.cross)<=e.widthM/2+70;}));
}
class HistoryTraffic{
 constructor({sim,source,model,nativePlan,clock=Date.now,log=()=>{}}){Object.assign(this,{sim,source,model,clock,log});this.units=new Map();this.d=new Diagnostics();this.epoch=0;this.next=0;this.airport=null;this.raw=[];this.depRaw=[];this.arrRaw=[];this.date=null;this.status='off';this.eligible=0;this.stats=null;this.failed=new Map();this.airportStarted=0;this.continuityKey=null;this.native=new HistoryNativeTraffic({sim,model,plan:nativePlan,clock,log});}
 count(){return this.units.size+this.native.count();}
 claimed(){return new Set([...this.units.keys(),...this.native.claimed()]);}
 reservation(){return this.native.reservation();}
 reset(){this.native.reset();this.continuityKey=null;this.epoch++;this.units.clear();this.raw=[];this.depRaw=[];this.arrRaw=[];this.airport=null;this.date=null;this.next=0;this.status='off';this.eligible=0;this.stats=null;this.d.clear();this.failed.clear();}
 async remove(u,reason){u.bad=true;try{await this.sim.remove(u.id);if(this.units.get(u.f.callsign)===u)this.units.delete(u.f.callsign);}catch{this.log('Historique : retrait à réessayer');}
  if(reason)this.d.record({id:u.f.callsign,callsign:u.f.callsign,airport:u.f.airport,source:'adsb-history',status:'removed',reason,at:this.clock()});
 }
 async clear({keepOutbound=false}={}){await this.native.clear({keepOutbound});if(!keepOutbound)this.continuityKey=null;this.epoch++;for(const u of this.units.values())await this.remove(u);this.raw=[];this.depRaw=[];this.arrRaw=[];this.next=0;this.airport=null;this.date=null;this.status='off';this.eligible=0;this.stats=null;this.failed.clear();}
 live(u,now=this.clock()){
  const a=this.sim.objects().get(u.id);
  if(u.bad||!goodPos(a)||a.onGround!==true||!Number.isFinite(a.gs)||!Number.isFinite(a.at)||a.at<now-10000||a.at>now+1000)return null;
  if(u.motion)return u.motion.verified&&a.gs<=15&&withinMotion(a,u.motion)?a:null;
  return a.gs<=2&&meters(a,u.held||u.stand)<=(u.held?12:30)?a:null;
 }
 staticAircraft(now=this.clock()){return [...this.units.values()].flatMap(u=>{const p=this.live(u,now);return p?[{...p,objectId:u.id,callsign:u.f.callsign,type:u.f.type,to:u.f.airport,airport:u.f.airport,source:'adsb-history',historical:true,referenceDate:u.f.date,referenceAt:u.f.eventAt,historyTier:u.f.tier,parkingEstimate:u.f.estimate||null,motion:u.motion?.pause?.confirmed?'held':u.motion?.verified?u.motion.kind:u.held?'held':null,retained:!!u.retained,arrivalAt:u.f.arrivalAt||null,departureAt:u.f.departureAt||null,...(HistoricalIfr.boundToFlight(u.f)&&!u.motion&&!u.held&&!u.retained&&!u.nativeParked&&u.f.departureAt===u.f.eventAt?{historyDeparture:u.f.historyDeparture,historyHex:u.f.hex,historyReadyAtStand:true}:{}),isLat:false,seenAt:p.at}]:[]});}
 aircraft(now=this.clock()){return [...this.staticAircraft(now),...this.native.aircraft(now)];}
 rows(now=this.clock()){return this.staticAircraft(now).map(a=>({id:'history-'+a.callsign,callsign:a.callsign,to:a.to,type:a.type,source:a.source,historical:true,kind:'ai',status:'Historique '+a.referenceDate+' '+new Date(a.referenceAt).toISOString().slice(11,16)+'Z · '+(a.motion==='pushback'?'repoussage simulé confirmé':a.motion==='taxi'?'roulage simulé confirmé':a.motion==='held'?'arrêt simulé sur voie':a.retained?'parking historique prolongé':'parking simulé')+(a.parkingEstimate?' · '+a.parkingEstimate:a.historyTier===2?' · horaire décalé':'')})).concat(this.native.rows(now));}
 diagnostics(user,now=this.clock()){
  return this.d.view([...this.units.values()].filter(u=>!u.bad).map(u=>{const st=positionState(this.live(u,now),user,now,u.created,u.lastSeen);return {id:u.f.callsign,callsign:u.f.callsign,airport:u.f.airport,source:'adsb-history',...st,reason:u.motion?.pause?(u.motion.pause.confirmed?'Arrêt confirmé · priorité au trafic, reprise en attente':'Arrêt demandé · confirmation MSFS attendue'):u.motion&&!u.motion.verified?'Mouvement simulé demandé, confirmation MSFS attendue':st.status==='confirmed'?(u.motion?.verified?'Mouvement simulé confirmé':u.held?(u.holdReason||'Arrêt simulé sur voie'):u.retained?'Poste historique prolongé':'Poste simulé')+' · '+u.f.date+' '+new Date(u.f.eventAt).toISOString().slice(11,16)+'Z'+(u.f.estimate?' · '+u.f.estimate:u.f.tier===2?' · horaire décalé':''):st.reason};}),now).concat(this.native.diagnostics(user,now));
 }
 async tick({enabled,airport,user,geometry=()=>null,taxiRoute=()=>null,maxAi,scheduled=0,density=100,blocked=new Set(),blockedHex=new Set(),contacts=[],mode='density',motionEnabled=false,movementCurrent=()=>motionEnabled,nativeEnabled=false,nativeCurrent=()=>nativeEnabled,nativeAdmit=true,nativeAdmitNow=()=>nativeAdmit,nativeTaxiAdmit=()=>false,nativeContacts=[],nativeHolds=()=>[],airportDb={},nativeEnds={},closed=[],isCurrent=()=>true,currentUser=()=>user,continuityCurrent=()=>isCurrent(),continuityKey=null,now=this.clock()}){
  for(const [cs,until] of this.failed)if(until<=now)this.failed.delete(cs);
  const cap=Math.max(0,Math.min(CAP,Math.ceil(CAP*density/100),maxAi-scheduled));
  if(this.continuityKey!==null&&this.continuityKey!==continuityKey)await this.clear();this.continuityKey=continuityKey;
  const keepOutbound=enabled&&nativeEnabled&&mode!=='density'&&continuityCurrent()&&cap>0&&(!this.source.hasKey||this.source.hasKey());
  await this.native.tickRetained({enabled:keepOutbound,user:currentUser(),blocked,blockedHex,cap,now});

  const ready=enabled&&airport&&goodPos(airport)&&goodPos(user)&&Number.isFinite(user.at)&&now-user.at>=-1000&&now-user.at<9000&&
   Number.isFinite(user.simTime)&&geo.nm(user,airport)<=12&&(user.onGround||user.alt-airport.alt<5500)&&isCurrent()&&cap>0;
  if(!ready){if(enabled&&cap>0&&airport?.icao===this.airport&&goodPos(user)&&Number.isFinite(user.at)&&now-user.at<=20000&&now-user.at>9000&&isCurrent()){this.status='waiting';return;}if(this.units.size||this.native.unit||this.native.queued||this.airport)await this.clear({keepOutbound});this.status=enabled?(this.native.outbound.size?'outbound':cap?'off':'cap'):'off';return;}
  if(this.airport!==airport.icao||this.revision!==this.source.revision){await this.clear({keepOutbound:this.revision===this.source.revision&&keepOutbound});this.continuityKey=continuityKey;this.airport=airport.icao;this.airportStarted=now;this.revision=this.source.revision;}
  if(this.source.hasKey&&!this.source.hasKey()){if(this.count())await this.clear();this.airport=airport.icao;this.status='key-required';return;}
  const epoch=this.epoch, date=referenceDay(now);
  if(this.date!==date){this.raw=[];this.depRaw=[];this.arrRaw=[];this.next=0;this.date=date;}
  // Keep the last valid arrivals and departures independently. A polling
  // cooldown must not drop previously confirmed historical aircraft.
  if(now>=this.next){
   this.next=now+30000;const dep=await this.source.history(airport.icao,date);
   if(epoch!==this.epoch||this.revision!==this.source.revision||!isCurrent())return;
   this.status=dep.status;
   if(dep.status==='ok'){
    this.depRaw=dep.flights;const arr=await this.source.arrivals(airport.icao,date);
    if(epoch!==this.epoch||this.revision!==this.source.revision||!isCurrent())return;
    if(arr.status==='ok'){this.arrRaw=arr.flights;this.next=now+5*MIN;}
    else if(arr.status==='cooldown')this.next=now+5000;
    else if(arr.status==='key-refused'||arr.status==='key-required'){this.depRaw=[];this.arrRaw=[];this.status=arr.status;}
    else this.status=arr.status;
   }else if(dep.status==='cooldown')this.next=now+5000;
   else if(dep.status==='key-required'||dep.status==='key-refused'){this.depRaw=[];this.arrRaw=[];}
   this.raw=[...this.depRaw,...this.arrRaw];
  }
  const clock=this.clock(),own=currentUser();
  if(epoch!==this.epoch||this.revision!==this.source.revision||!isCurrent()||!goodPos(own)||!Number.isFinite(own.at)||!Number.isFinite(own.simTime)||clock-own.at>9000||own.at>clock+1000)return;
  const existing=new Set([...this.units.values()].map(u=>u.f.hex+'|'+u.f.callsign));
  const referenceTime=mode==='sim'?own.simTime:clock;
  const eligible=mode==='density'?localHistoryRows(this.raw,airport.icao,date,referenceTime,existing):plausibleParkingRows(this.raw,airport.icao,date,referenceTime,existing);
  const byIdentity=new Map(eligible.map(f=>[f.callsign+'|'+f.hex,f]));
  this.eligible=eligible.length;
  this.stats={mode,clockUTC:new Date(referenceTime).toISOString().slice(11,16)+'Z',paired:eligible.filter(f=>f.estimate==='rotation observée').length,departures:this.depRaw.length,arrivals:this.arrRaw.length,near:eligible.filter(f=>f.tier===0).length,extended:eligible.filter(f=>f.tier===1).length,day:eligible.filter(f=>f.tier===2).length,stands:0,cap};
  const identitySafe=f=>!this.native.claimed().has(f.callsign)&&!this.native.claimedHex().has(f.hex)&&!blocked.has(f.callsign)&&!blockedHex.has(f.hex)&&!contacts.some(a=>a.callsign===f.callsign||a.hex===f.hex);
  const safe=(p,f,existing=false)=>identitySafe(f)&&(!own.onGround||meters(own,p)>(existing?Math.max(52,parkingRadius(f.type)+30):Math.max(70,parkingRadius(f.type)+45)))&&
   ![...contacts,...this.native.aircraft(this.clock())].some(a=>a.callsign===f.callsign||goodPos(a)&&a.onGround===true&&meters(a,p)<(a.gs<=2&&parkingRadius(a.type)?Math.max(55,parkingRadius(a.type)+parkingRadius(f.type)+12):110));
  const scene=geometry();
  const standsForReuse=s=>standPool(scene,airport).some(q=>q.name===s.name&&meters(q,s)<2);
  // Reserve two prospective slots for a departure plus an arrival. Existing
  // confirmed parking is not removed for this reservation alone.
  const nativeActive=nativeEnabled===true&&nativeCurrent()&&mode!=='density';
  const nativeTraffic=()=>[...contacts,...nativeContacts,...this.staticAircraft(this.clock())];
  await this.native.tick({enabled:nativeActive,airport,user:currentUser(),reference:refTime(date,referenceTime),events:historyEvents(this.raw,airport.icao,date),airports:airportDb,ends:nativeEnds,closed,stands:standPool(scene,airport),holds:nativeHolds(),traffic:nativeTraffic(),blocked,blockedHex,cap:Math.max(0,cap-this.units.size),canAdmit:nativeAdmit,canAdmitNow:nativeAdmitNow,canTaxiAdmit:nativeTaxiAdmit,
   currentUser,isCurrent:()=>isCurrent()&&nativeCurrent(),now:this.clock(),reuseParked:f=>{
    // Reuse only a tracked ATS aircraft with the same bound callsign, an
    // observed rotation, and a fresh stationary position at its verified stand.
    const u=this.units.get(f.callsign),t=this.clock(),p=u&&this.live(u,t),next=u&&byIdentity.get(f.callsign+'|'+f.hex);
    const step=next?.rotationDeparture;
    if(!u?.nativeParked||u.bad||u.f.hex!==f.hex||u.f.type!==f.type||u.f.date!==f.date||
       !step||step.eventAt!==f.eventAt||step.callsign!==f.callsign||step.to!==f.to||
       !p||p.onGround!==true||p.gs>2||t-p.at>4000||meters(u.stand,p)>25||
       !standsForReuse(u.stand)||!safe(p,f,true)||!isCurrent()||!nativeCurrent())return null;
    this.units.delete(f.callsign);this.d.forget(f.callsign);
    return {id:u.id};
   },releaseParked:async f=>{
    const duplicates=[...this.units.values()].filter(u=>u.f.hex===f.hex||u.f.callsign===f.callsign);
    if(duplicates.length&&(f.role!=='dep'||duplicates.some(u=>u.motion||u.held||u.bad||u.nativeParked||meters(currentUser(),u.stand)<2200)))return false;
    for(const u of duplicates){await this.remove(u,'Remplacé par un départ ATS historique');if(this.units.get(u.f.callsign)===u)return false;}
    return this.units.size<cap;
   },adoptParked:(u,p)=>{
    const matching=standPool(scene,airport).filter(q=>q.radius>=parkingRadius(u.f.type)&&meters(q,p)<25);
    if(matching.length!==1||this.units.size>=Math.max(0,cap-this.native.count()+1)||this.units.has(u.f.callsign)||[...this.units.values()].some(v=>v.f.hex===u.f.hex))return false;
    this.units.set(u.f.callsign,{id:u.id,f:{...u.f,estimate:'poste natif confirmé',arrivalAt:u.f.role==='arr'?u.f.eventAt:null},stand:matching[0],created:u.created,lastSeen:p.at,bad:false,nativeParked:true,retainedUntil:this.clock()+20*MIN});
    return true;
   }});
  if(epoch!==this.epoch||!isCurrent())return;
  const nativeHexes=this.native.claimedHex();
  // A transfer from native arrival to static parking is occupancy-neutral.
  // Reserve for future actors, not for abruptly deleting current ones.
  const nativeCount=this.native.count(),reserve=nativeActive?Math.min(cap,2+this.native.outbound.size):0;
  const staticRemovalCap=Math.max(0,cap-nativeCount);
  const staticAdmissionCap=Math.max(0,cap-Math.max(reserve,nativeCount));
  this.stats.native=this.native.count();this.stats.nativeStage=this.native.unit?.stage||null;this.stats.nativeStatus=this.native.status;this.stats.nativeQueued=this.native.queued?.f.callsign||null;this.stats.nativeOutbound=this.native.outbound.size;
  Object.assign(this.stats,{nativeReserve:reserve,staticAdmissionCap,staticRemovalCap,nativeSlots:Math.max(0,cap-this.units.size),nativeAvailable:Math.max(0,cap-this.units.size-nativeCount),nativeDemand:this.native.demand,staticCount:this.units.size});
  const confirmedStop=(u,p)=>p&&goodPos(p)&&p.onGround===true&&Number.isFinite(p.gs)&&p.gs<=2&&Number.isFinite(p.at)&&this.clock()-p.at<5000&&
    !RW.ends(airport.runways).some(e=>RW.onRunway(e,p))&&scene?.paths?.some(e=>goodPos(e.a)&&goodPos(e.b)&&distanceToSegment(p,e.a,e.b)<8);
  const canMove=motionEnabled===true&&mode!=='density'&&movementCurrent()&&typeof this.sim.setGroundObservedWaypoint==='function';
  const traffic=u=>[...contacts,...[...this.sim.objects()].filter(([id])=>id!==u.id).map(([,p])=>p),...[...this.units.values()].filter(v=>v!==u&&!this.live(v,this.clock())&&!v.motion).map(v=>({...(v.held||v.stand),onGround:true}))];
  const reservedMotion=v=>v.motion?.verified&&!v.motion.pause?Motion.remaining(v.motion,this.sim.objects().get(v.id),airport,this.clock())||v.motion:v.motion;
  const corridor=(u,m)=>Motion.clear(m,currentUser(),traffic(u),this.clock(),parkingRadius(u.f.type))&&!Motion.conflicts(m,[...this.units.values()].filter(v=>v!==u&&v.motion).map(reservedMotion));
  const wait=(u,reason)=>{u.holdSince??=this.clock();u.holdReason=reason;};
  const hardConflict=(u,p)=>goodPos(p)&&[currentUser(),...traffic(u)].some(q=>goodPos(q)&&q.onGround===true&&meters(p,q)<Math.max(75,parkingRadius(u.f.type)+35));
  const cooldown=u=>this.failed.set(u.f.callsign,this.clock()+Math.max(90000,Math.min(18*MIN,(u.f.departureAt||0)-refTime(date,referenceTime))));
  const command=async(u,m)=>{
   if(!m||!isCurrent()||!movementCurrent()||!corridor(u,m))return false;
   try{
    await this.sim.setGroundObservedWaypoint(u.id,m.to,m.kt,m.kind==='pushback');
    if(epoch!==this.epoch||!isCurrent()||!movementCurrent()||!corridor(u,m))throw Error('Contexte modifié');
    const t=this.clock();u.motion={...m,started:t,deadline:t+m.durationMs,verified:false};u.held=null;return true;
   }catch{const pos=this.sim.objects().get(u.id);if(!u.bad&&confirmedStop(u,pos)&&!u.motion&&u.held){u.motionBlocked=true;u.holdReason='Commande MSFS non confirmée, avion maintenu à l’arrêt';return false;}await this.remove(u,'Mouvement historique refusé / interrompu');cooldown(u);return false;}
  };
  // Two independent apron movements at most. A pending command reserves its whole corridor.
  const movementSlot=u=>[...this.units.values()].filter(v=>v!==u&&v.motion).length<2;
  const continueTaxi=async(u,p)=>{
   if(!movementSlot(u)||!u.previousMotion||u.motionBlocked||(u.taxiLegs||0)>=15||(u.taxiMeters||0)>=2000||clock-(u.lastTaxiTry||0)<7000)return false;
   u.lastTaxiTry=clock;
   const route=taxiRoute(p,u.previousMotion,u.stand),hasRoute=!!route?.holdingConfirmed;
    if(route?.atHold){wait(u,'Point d’arrêt de la piste atteint · attente ATS');return false;}
   if(!hasRoute&&u.taxiAttempted){u.holdReason='Point d’arrêt atteint ou voie suivante non confirmée';return false;}
   const m=Motion.taxiMove(p,u.previousMotion,scene,airport,hasRoute?route:null,u.stand);
   u.taxiAttempted=true;
   if(!m){u.holdReason=hasRoute?'Premier segment confirmé mais inexécutable à ce cap':'Aucun trajet compatible avec le cap et le point d’arrêt';return false;}
   if(!corridor(u,m)){wait(u,'Roulage en file : voie ou intersection occupée');return false;}
   if(await command(u,m)){u.taxiLegs=(u.taxiLegs||0)+1;u.taxiMeters=(u.taxiMeters||0)+m.distance;u.holdReason=null;u.holdSince=null;return true;}
   return false;
  };
  for(const u of [...this.units.values()].sort((a,b)=>Number(!!b.motion)-Number(!!a.motion)||Number(!!b.held)-Number(!!a.held)||(a.holdSince??Infinity)-(b.holdSince??Infinity)||meters(own,b.held||b.stand)-meters(own,a.held||a.stand))){
   const next=byIdentity.get(u.f.callsign+'|'+u.f.hex),raw=this.sim.objects().get(u.id);
   const p=this.live(u,clock);if(p)u.lastSeen=p.at;
   // Expired estimated parking does not teleport a confirmed, stationary model in front of the player.
   // Stay only a bounded time, with an explicit prolonged-history label, never if live conflicts.
   if(!next&&!u.retainedUntil)u.retainedUntil=clock+(u.held?4:10)*MIN;
   if(next&&!u.nativeParked)u.retainedUntil=null;
   if(next)u.motionExpiredAt=null;else if(u.motion)u.motionExpiredAt??=clock;
   const finishMotion=!next&&u.motion&&clock-u.motionExpiredAt<=5*MIN;
   const keep=!next&&!u.motion&&(!u.held||confirmedStop(u,p))&&p&&p.gs<=2&&u.f.date===date&&clock<=u.retainedUntil&&meters(own,p)<2200;
   u.retained=!!keep;
   if(u.bad||u.f.date!==date||!next&&!keep&&!finishMotion||!identitySafe(u.f)||(!u.motion&&!u.held&&!safe(u.stand,u.f,!!p&&p.gs<=2))||(u.held||u.motion)&&hardConflict(u,raw)||this.units.size>staticRemovalCap||
     (!u.motion&&!p&&clock-(u.lastSeen||u.created)>18000)||(u.motion||u.held)&&!canMove){
    if(u.motion||u.held)cooldown(u);else this.failed.set(u.f.callsign,clock+90*1000);
    await this.remove(u,'Trafic historique terminé, priorité live ou position non confirmée');continue;
   }
   if(next)u.f=next;
   if(keep||u.nativeParked)continue;
   if(u.motion){
    const previous=u.motion;
    const remaining=Motion.remaining(previous,raw,airport,clock);
    if(previous.pause){
     const pause=previous.pause;
     if(!remaining||clock-pause.started>5*MIN){await this.remove(u,'Arrêt IA non confirmé ou délai dépassé');cooldown(u);continue;}
     if(raw.at>pause.sampleAt){
      pause.sampleAt=raw.at;
      if(pause.confirmed&&pause.stopped&&meters(raw,pause.stopped)>8){await this.remove(u,'Arrêt IA quitté sans autorisation');cooldown(u);continue;}
      if(raw.gs<=2&&(!pause.stopped||meters(raw,pause.stopped)<=4)){pause.samples++;pause.stopped={lat:raw.lat,lon:raw.lon};}
      else {pause.samples=0;pause.stopped=null;}
      if(pause.samples>=2)pause.confirmed=true;
     }
     if(!pause.confirmed&&clock-pause.started>12000||pause.confirmed&&raw.gs>2){await this.remove(u,'MSFS n’a pas tenu l’arrêt IA');cooldown(u);continue;}
     if(!pause.confirmed)continue;
     if(remaining.distance<=5&&meters(raw,previous.to)<=8){u.motion=null;u.held=previous.to;u.previousMotion=previous;u.holdSince=clock;if(next)await continueTaxi(u,raw);continue;}
     if(!corridor(u,remaining)){pause.clearAt=null;pause.clearFrame=null;continue;}
     const frame=currentUser().at;
     if(pause.clearAt==null){pause.clearAt=clock;pause.clearFrame=frame;continue;}
     if(frame<=pause.clearFrame||clock-pause.clearAt<2500)continue;
     // Keep the same object and corridor; never reposition or recreate.
     if(!movementCurrent()||!isCurrent())continue;
     try{
      await this.sim.setGroundObservedWaypoint(u.id,remaining.to,remaining.kt,false);
      if(!isCurrent()||!movementCurrent()||!corridor(u,remaining))throw Error('Contexte changé');
      const started=this.clock();delete remaining.pause;
      u.motion={...remaining,started,deadline:started+remaining.durationMs,verified:false};
      u.holdReason=null;u.holdSince=null;
      this.log('Historique '+u.f.callsign+' : reprise du roulage');
     }catch{await this.remove(u,'Reprise IA non confirmée');cooldown(u);}
     continue;
    }
    const state=Motion.update(previous,raw,clock);
    if(state!=='lost'&&state!=='done'&&remaining&&!corridor(u,remaining)&&typeof this.sim.stopGroundObserved==='function'){
     const target=Motion.stopPoint(previous,raw,airport,clock);
     if(target&&isCurrent()&&movementCurrent()&&raw.gs<=12&&goodPos(currentUser())&&meters(raw,currentUser())>Math.max(85,parkingRadius(u.f.type)+50)){
      try{
       await this.sim.stopGroundObserved(u.id,target);
       if(!isCurrent()||!movementCurrent())throw Error('Contexte changé');
       previous.pause={started:this.clock(),sampleAt:raw.at,samples:0,confirmed:false};
       this.log('Historique '+u.f.callsign+' : arrêt demandé, priorité au trafic');
       continue;
      }catch{await this.remove(u,'Arrêt IA refusé');cooldown(u);continue;}
     }
    }
    if(state==='done'){
     u.motion=null;u.held=previous.to;u.previousMotion=previous;u.holdSince=clock;
     if(next)await continueTaxi(u,raw);continue;
    }
    if(state==='lost'||!corridor(u,remaining||previous)){
     // A model that has stopped on a verified apron link can stay visible.
     // Never preserve a moving or off-scene object after a conflict.
     if(confirmedStop(u,raw)&&corridor(u,previous)){u.motion=null;u.held={lat:raw.lat,lon:raw.lon};u.motionBlocked=true;u.holdReason='Arrêt sur voie confirmé, mouvement interrompu';continue;}
     await this.remove(u,'Mouvement historique hors couloir ou non confirmé');cooldown(u);continue;
    }
    continue;
   }
   if(u.held){if(canMove&&movementSlot(u)&&p&&next)await continueTaxi(u,p);continue;}
   const until=(next.departureAt-refTime(date,referenceTime))/MIN;
   if(canMove&&movementSlot(u)&&Number.isFinite(next.departureAt)&&until>=5&&until<=15&&p&&
      Number.isFinite(p.hdg)&&clock-p.at<=4000&&clock-u.created>=5000){
    const same=next.departureCallsign===u.f.callsign;
    const d=next.rotationDeparture;
    const handoff=!same&&d&&d.hex===u.f.hex&&d.type===u.f.type&&d.airline===u.f.airline&&
      d.callsign===next.departureCallsign&&!this.units.has(d.callsign)&&!this.native.claimed().has(d.callsign)&&!this.native.claimedHex().has(d.hex)&&
      !blocked.has(d.callsign)&&!blockedHex.has(d.hex)&&!contacts.some(a=>a.callsign===d.callsign);
    if(!same&&!handoff)continue;
    const m=Motion.exitMove(u.stand,p,scene,airport);
    if(m&&await command(u,m)){
      if(handoff){
        const prior=u.f.callsign;
        this.units.delete(prior);this.d.forget(prior);
        u.f={...next,...d};
        this.units.set(d.callsign,u);this.d.forget(d.callsign);
        this.log('Rotation historique '+prior+' → '+d.callsign+' : même avion MSFS au départ');
      }
    }
   }
  }
  const stands=standPool(scene,airport);this.stats.stands=stands.length;this.stats.moving=[...this.units.values()].filter(u=>u.motion?.verified&&!u.motion.pause).length;this.stats.held=[...this.units.values()].filter(u=>u.held||u.motion?.pause?.confirmed).length;
  // Protect compatible future identities for the existing two prospective native
  // slots. Otherwise the second real historical departure can occupy a non-ATC
  // static stand and block its own native movement until the user leaves.
  // No extra slots, no removal, normal native 24-minute admission unchanged.
  const protectedDepartures=[],protectedHexes=new Set(),protectedCallsigns=new Set();
  if(nativeActive&&cap>0)for(const f of nativeCandidates(historyEvents(this.raw,airport.icao,date),refTime(date,referenceTime),airport,airportDb,nativeEnds,closed,{departureHorizon:90})){
   if(protectedDepartures.length>=Math.min(2,cap))break;
   if(f.role!=='dep'||!HistoricalIfr.boundToFlight(f)||protectedHexes.has(f.hex)||protectedCallsigns.has(f.callsign)||nativeHexes.has(f.hex)||
     this.native.claimed().has(f.callsign)||this.native.used.has(f.hex+'|'+f.callsign+'|'+f.role+'|'+f.eventAt)||
     blocked.has(f.callsign)||blockedHex.has(f.hex)||[...this.units.values()].some(u=>u.f.hex===f.hex||u.f.callsign===f.callsign))continue;
   const model=this.model(f);if(model?.type!==f.type||!model.livery)continue;
   protectedDepartures.push(f);protectedHexes.add(f.hex);protectedCallsigns.add(f.callsign);
  }
  this.stats.nextNativeDeparture=protectedDepartures[0]?.callsign||null;
  this.stats.nativeProtectedDepartures=protectedDepartures.length;
  const candidates=eligible.filter(f=>!protectedHexes.has(f.hex)&&!protectedCallsigns.has(f.callsign)&&!nativeHexes.has(f.hex)&&!this.native.claimed().has(f.callsign)&&!this.units.has(f.callsign)&&!blocked.has(f.callsign)&&!blockedHex.has(f.hex));
  const fun={candidates:candidates.length,protected:eligible.filter(f=>protectedHexes.has(f.hex)||protectedCallsigns.has(f.callsign)).length,
    excluded:0,cap:0,perPass:0,cooldown:0,model:0,standSize:0,standFree:0,created:0,refused:0};
  fun.excluded=Math.max(0,eligible.length-candidates.length-fun.protected);this.stats.staticAdmission=fun;
  let admits=0;
  for(const [index,f] of candidates.entries()){
   if(!isCurrent()||this.revision!==this.source.revision)break;
   if(this.units.size>=staticAdmissionCap){fun.cap=candidates.length-index;break;}
   if(admits>=3){fun.perPass=candidates.length-index;break;}
   const freshOwn=currentUser();if(!goodPos(freshOwn)||!Number.isFinite(freshOwn.at)||this.clock()-freshOwn.at>9000)break;
   if(this.failed.get(f.callsign)>clock||[...this.units.values()].some(u=>u.f.hex===f.hex)){fun.cooldown++;continue;}
   const model=this.model(f);
   if(!model||model.type!==f.type||!model.livery){fun.model++;this.failed.set(f.callsign,clock+90*1000);this.d.record({id:f.callsign,callsign:f.callsign,airport:f.airport,source:'adsb-history',status:'missing_model',reason:'Modèle exact de la compagnie indisponible',at:clock});continue;}
   const min=parkingRadius(f.type);
   const spawnMargin=clock-this.airportStarted<45000?150:450;
   const sized=stands.filter(s=>s.radius>=min);if(!sized.length){fun.standSize++;continue;}
   const fit=sized.filter(s=>safe(s,f)&&meters(freshOwn,s)>spawnMargin&&![...this.units.values()].some(u=>[u.stand,u.held,u.motion?.to].filter(Boolean).some(q=>meters(q,s)<Math.max(55,u.stand.radius+s.radius+12))||(u.motion&&distanceToSegment(s,u.motion.from,u.motion.to)<110)));
   fit.sort((a,b)=>Number((b.airlines||[]).includes(f.airline))-Number((a.airlines||[]).includes(f.airline))||Math.abs(a.radius-min)-Math.abs(b.radius-min)||meters(own,a)-meters(own,b));
   const stand=fit[0];if(!stand){fun.standFree++;continue;}
   admits++;
   try{const id=await this.sim.createGroundObserved(model.title,{...f,lat:stand.lat,lon:stand.lon,alt:airport.alt,track:stand.hdg});
    const u={id,f,stand,created:this.clock(),bad:false};
    if(epoch!==this.epoch||this.revision!==this.source.revision||!isCurrent()||!goodPos(currentUser())||meters(currentUser(),stand)<=Math.max(spawnMargin,parkingRadius(f.type)+45)){try{await this.sim.remove(id);}catch{u.bad=true;if(epoch===this.epoch)this.units.set(f.callsign,u);}continue;}
    this.units.set(f.callsign,u);this.d.forget(f.callsign);fun.created++;
   }catch{fun.refused++;this.failed.set(f.callsign,clock+90*1000);this.d.record({id:f.callsign,callsign:f.callsign,airport:f.airport,source:'adsb-history',status:'refused',reason:'Création historique refusée dans MSFS',at:clock});}
  }
  Object.assign(this.stats,{staticCount:this.units.size,nativeSlots:Math.max(0,cap-this.units.size),nativeAvailable:Math.max(0,cap-this.units.size-this.native.count())});
 }
}
module.exports={HistoryTraffic,localHistoryRows,plausibleParkingRows,historyEvents,standPool};
