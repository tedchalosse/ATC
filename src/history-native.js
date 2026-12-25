'use strict';
// MSFS entertainment simulation. Historical flight identities are observed;
// scheduled movements, routes and positions are simulated. The native ATS
// engine executes the flight plan; LAT controls admission, strip reservation,
// priority and verification. It cannot force MSFS to accept a runway hint.
const geo=require('./geo'),RW=require('./runways');
const HistoricalIfr=require('./history-ifr');
const {parkingRadius}=require('./taxi');
const {distanceToSegment}=require('./ground-motion');
const {Diagnostics,positionState}=require('./traffic-diagnostics');
const MIN=60000,valid=p=>Number.isFinite(p?.lat)&&Math.abs(p.lat)<=90&&Number.isFinite(p?.lon)&&Math.abs(p.lon)<=180;
const m=(a,b)=>geo.nm(a,b)*1852, fresh=(p,now,max=8000)=>valid(p)&&Number.isFinite(p.at)&&now-p.at>=-1000&&now-p.at<=max;
const apt=a=>valid(a)&&/^[A-Z0-9]{4}$/.test(a.icao||'')&&Number.isFinite(a.alt);
const aligned=(end,p,offset=600)=>Math.abs(RW.project(end,p).cross)<=offset&&Number.isFinite(p.track??p.hdg)&&geo.angle(end.hdg,p.track??p.hdg)<25;
const before=(end,p)=>-RW.project(end,p).along/1852;
function verifiedEnd(airport,end,role,type,closed=[]){
 if(!apt(airport)||!end||!parkingRadius(type))return null;
 const matches=RW.ends(airport.runways).filter(r=>r.name===end.name&&r.pair===end.pair&&valid(end.threshold)&&m(r.threshold,end.threshold)<20);
 const e=matches.length===1?matches[0]:null;
 if(!e||RW.closedSet(closed,RW.ends(airport.runways)).has(e.name)||e.lengthM<(parkingRadius(type)>30?2600:1800)||e.widthM<30)return null;
 if(role==='arr'&&!airport.ilsRunways?.includes(e.name))return null;
 return e;
}
function candidates(events,reference,airport,airports,ends,closed,{departureHorizon=24}={}){
 const eligible=[];
 for(const f of events||[]){
  const delta=(f.eventAt-reference)/MIN,role=f.role;
  if(role==='dep'?(delta<5||delta>departureHorizon):role==='arr'?(delta<4||delta>9):true)continue;
  if(role==='dep'&&f.from!==airport.icao||role==='arr'&&f.to!==airport.icao)continue;
  const from=airports[f.from],to=airports[f.to],end=verifiedEnd(airport,ends[role],role,f.type,closed);
  if(!end||!apt(from)||!apt(to)||from.icao===to.icao||geo.nm(from,to)<65)continue;
  // Do not launch an arrival if that same aircraft has a later arrival
  // with conflicting identity or a prior departure at the local airport
  // inside the selected window; ambiguous records stay static.
  if(events.some(q=>q!==f&&q.hex===f.hex&&q.eventAt===f.eventAt&&(q.role!==f.role||q.callsign!==f.callsign)))continue;
  eligible.push({...f,fromA:from,toA:to,end,delta});
 }
 return eligible.sort((a,b)=>a.delta-b.delta||a.callsign.localeCompare(b.callsign));
}
// Slow taxi admission is only allowed on a known scene taxiway, with fresh
// telemetry, away from every runway strip and every explicit hold point.
// No pending runway crossing, hold, takeoff/landing clearance or unknown scene.
function playerAdmission({phase,flags={},own,airport,net,route,now=Date.now()}){
 if(flags.landingCleared||flags.takeoffCleared||flags.taxiHold||flags.crossingWatch?.authorized)return false;
 if(['gate','cleared','parking','landed'].includes(phase)&&own?.gs<=3)return true;
 if(phase!=='taxi'||!fresh(own,now,4000)||own.onGround!==true||!Number.isFinite(own.gs)||own.gs<0||own.gs>12||!apt(airport)||!net?.ok||route?.source!=='msfs'||route.holdingConfirmed!==true||!Array.isArray(route.crossings))return false;
 // Even a pending crossing well ahead is conservative grounds to wait; do
 // not call the controller’s mutation-prone crossingState from traffic.
 if(route.crossings.length&&(!(flags.crossingWatch?.route===route)||flags.crossingWatch.index<route.crossings.length))return false;
 const axes=RW.ends(airport.runways);
 if(!axes.length||axes.some(e=>{const p=RW.project(e,own);return p.along>-180&&p.along<e.lengthM+180&&Math.abs(p.cross)<e.widthM/2+150;}))return false;
 const holds=(net.points||[]).filter(p=>[2,4,5,6].includes(p.type));
 if(!holds.length||holds.some(p=>!valid(p)||m(p,own)<150))return false;
 const paths=net.mapGeometry()?.paths||[];
 return paths.some(p=>p.type===1&&!p.parking&&valid(p.a)&&valid(p.b)&&distanceToSegment(own,p.a,p.b)<15);
}
function safeStrip(airport,end,own,traffic,now,{admit=false,taxi=false}={}){
 if(!fresh(own,now,4000)||typeof own.onGround!=='boolean')return false;
 // New movement is admitted when stopped, or during independently verified
 // slow taxi, away from runway strips and never into the player's approach.
 if(admit&&(!own.onGround||!Number.isFinite(own.gs)||own.gs>(taxi?12:3)||geo.nm(own,airport)>5))return false;
 const axes=RW.ends(airport.runways),near=(p,strict)=>{
  const q=RW.project(end,p);
  return RW.onRunway(end,p)||RW.crossingRunway(end,p)||
   strict&&p.onGround&&q.along>=-100&&q.along<=end.lengthM+100&&Math.abs(q.cross)<end.widthM/2+110||
   !p.onGround&&Math.abs(q.cross)<850&&(!Number.isFinite(p.track??p.hdg)||aligned(end,p,850))&&before(end,p)>0&&before(end,p)<22&&(!Number.isFinite(p.alt)||p.alt-airport.alt<9000);
 };
 if(near(own,admit)||admit&&axes.some(e=>RW.onRunway(e,own)||RW.crossingRunway(e,own)))return false;
 return !traffic.some(p=>valid(p)&&typeof p.onGround==='boolean'&&near(p,admit));
}
const statusText={creating:'Création ATS',parking:'Poste ATS confirmé',requested:'Plan de vol transmis · attente mouvement',taxi:'Roulage départ confirmé',holding:'Point d’arrêt confirmé · attente décollage ATS',roll:'Course au décollage confirmée',airborne:'Décollage confirmé',approach:'Approche ATS confirmée',final:'Finale confirmée',touch:'Toucher confirmé',vacated:'Dégagement / roulage arrivée confirmé',parked:'Arrivée au parking confirmée'};
class HistoryNativeTraffic {
 constructor({sim,model,plan,clock=Date.now,log=()=>{}}){Object.assign(this,{sim,model,plan,clock,log});this.unit=null;this.queued=null;this.outbound=new Map();this.d=new Diagnostics();this.used=new Map();this.epoch=0;this.status='off';this.demand=null;}
 all(){return [this.unit,this.queued,...this.outbound.values()].filter(Boolean);}
 count(){return this.all().length;}
 claimed(){return new Set(this.all().map(u=>u.f.callsign));}
 claimedHex(){return new Set(this.all().map(u=>u.f.hex));}
 reservation(){const u=this.unit;return u&&u.reserve&&!u.released?{airport:u.f.airport,pair:u.f.end.pair,runway:u.f.end.name,callsign:u.f.callsign,role:u.f.role}:null}
 reset(){this.epoch++;this.unit=null;this.queued=null;this.outbound.clear();this.d.clear();this.used.clear();this.status='off';this.demand=null;}
 remember(f,now){this.used.set(f.hex+'|'+f.callsign+'|'+f.role+'|'+f.eventAt,now);while(this.used.size>512)this.used.delete(this.used.keys().next().value)}
 async removeUnit(u,reason,now=this.clock()){
  if(!u)return;
  u.bad=true;if(u.id!=null){try{await this.sim.remove(u.id)}catch{return;}}
  if(this.unit===u)this.unit=null;if(this.queued===u)this.queued=null;if(this.outbound.get(u.id)===u)this.outbound.delete(u.id);
  this.remember(u.f,now);this.d.record({id:u.f.callsign,callsign:u.f.callsign,airport:u.f.airport,source:'adsb-history',status:'removed',reason,at:now});
 }
 async remove(reason,now=this.clock()){await this.removeUnit(this.unit,reason,now);}
 async clear({keepOutbound=false}={}){this.epoch++;for(const u of [this.unit,this.queued,...(keepOutbound?[]:this.outbound.values())].filter(Boolean))await this.removeUnit(u,'Contexte ATS historique terminé');}
 current(now=this.clock(),u=this.unit){
  const p=u&&this.sim.objects().get(u.id);
  if(!u||u.bad||!fresh(p,now)||typeof p.onGround!=='boolean'||!Number.isFinite(p.gs)||!Number.isFinite(p.alt))return null;
  return p;
 }
 aircraft(now=this.clock()){
  return this.all().flatMap(u=>{const p=this.current(now,u);if(!p||!u.confirmed)return [];
  return [{...p,objectId:u.id,callsign:u.f.callsign,type:u.f.type,hex:u.f.hex,from:u.f.from,to:u.f.to,
   airport:u.f.airport,source:'adsb-history',historical:true,nativeHistory:true,nativeRunway:u.f.end.name,nativeStrip:u.f.end.pair,
   nativeStage:u.stage==='touch'?'rollout':u.stage==='vacated'||u.stage==='parked'?'vacated':u.stage,nativeQueued:this.queued===u,nativeOutbound:this.outbound.get(u.id)===u,
   referenceDate:u.f.date,referenceAt:u.f.eventAt,
   // A local, bound IFR plan is available only while that same departure is
   // confirmed stationary at the stand, before handing it to MSFS.
   ...(u.stage==='parking'&&!u.planAt&&p.onGround&&p.gs<=2&&HistoricalIfr.boundToFlight(u.f)?{historyDeparture:u.f.historyDeparture,
     ...(u.plan.historyIfrPlan&&HistoricalIfr.hasNativePlan({nativeHistory:true,historyIfrPlan:u.plan.historyIfrPlan},u.f.historyDeparture)?{historyIfrPlan:u.plan.historyIfrPlan}:{})}:{}),
   isLat:false,seenAt:p.at}];});
 }
 rows(now=this.clock()){return this.aircraft(now).map(a=>{const u=this.all().find(v=>v.id===a.objectId);return {id:'history-native-'+a.callsign,callsign:a.callsign,to:a.to,type:a.type,source:a.source,historical:true,kind:'ai',status:'Historique '+a.referenceDate+' · '+(a.nativeQueued?'Au poste · priorité arrivée, départ en attente':a.nativeOutbound?'Vol simulé après décollage confirmé':statusText[u.stage]||u.stage)+' · piste prévue '+a.nativeRunway};});}
 diagnostics(user,now=this.clock()){
  return this.d.view(this.all().map(u=>({id:u.f.callsign,callsign:u.f.callsign,airport:u.f.airport,source:'adsb-history',
    ...positionState(u.confirmed?this.current(now,u):null,user,now,u.created,u.lastSeen),reason:u.bad?'Retrait ATS à confirmer':this.queued===u?'Au poste · priorité arrivée, départ en attente':this.outbound.get(u.id)===u?'Même objet MSFS · montée simulée confirmée':(statusText[u.stage]||u.stage)+' · historique simulé · '+u.f.end.name})),now);
 }
 // Let a confirmed departure fly its already assigned native flight plan
 // after strip clearance; keep the exact object, not a fresh ADS-B clone.
 // Bounds are conservative and independently checked even outside the airport.
 async tickRetained({enabled,user,blocked=new Set(),blockedHex=new Set(),cap=0,now=this.clock()}){
  for(const u of [...this.outbound.values()]){const p=this.current(now,u),f=u.f;
   if(enabled&&fresh(user,now,20000)&&!fresh(user,now,9000)&&!u.bad&&!blocked.has(f.callsign)&&!blockedHex.has(f.hex)&&this.outbound.size<=Math.min(2,cap))continue;
   if(!enabled||!fresh(user,now,9000)||u.bad||blocked.has(f.callsign)||blockedHex.has(f.hex)||now-u.releasedAt>8*MIN||this.outbound.size>Math.min(2,cap)||
      p&&(p.onGround||p.alt-f.fromA.alt<100||p.gs<65||geo.nm(p,f.fromA)>25||geo.nm(p,user)>35)||!p&&now-(u.lastSeen||u.releasedAt)>18000){
    await this.removeUnit(u,'Fin de suivi de la montée historique / priorité live',now);continue;}
   if(p&&p.at>u.lastSeen)u.lastSeen=p.at;
  }
 }
 async tick({enabled,airport,user,reference,events,airports,ends,closed=[],stands=[],holds=[],traffic=[],blocked=new Set(),blockedHex=new Set(),cap=0,releaseParked=async()=>true,reuseParked=()=>null,adoptParked=()=>false,isCurrent=()=>true,currentUser=()=>user,now=this.clock(),canAdmit=true,canAdmitNow=()=>canAdmit,canTaxiAdmit=()=>false}){
  const availableEvents=()=>candidates(events,reference,airport,airports,ends,closed).filter(f=>!blocked.has(f.callsign)&&!blockedHex.has(f.hex)&&!this.used.has(f.hex+'|'+f.callsign+'|'+f.role+'|'+f.eventAt)&&!this.claimed().has(f.callsign)&&!this.claimedHex().has(f.hex));
  const pending=enabled&&apt(airport)?availableEvents():[];
  this.demand={departures:pending.filter(f=>f.role==='dep').length,arrivals:pending.filter(f=>f.role==='arr').length,capacity:cap,policy:null};
  await this.tickRetained({enabled,user,blocked,blockedHex,cap,now});
  if(this.count()>cap){for(const v of [...this.outbound.values()].reverse()){if(this.count()<=cap)break;await this.removeUnit(v,'Capacité de trafic réduite',now);}if(this.count()>cap&&this.queued)await this.removeUnit(this.queued,'Capacité de trafic réduite',now);}
  const u=this.unit;
  if(enabled&&apt(airport)&&isCurrent()&&cap>0&&u&&valid(user)&&Number.isFinite(user.at)&&now-user.at<=20000&&now-user.at>4000){this.status='context';return;}
  if(!enabled||!apt(airport)||!fresh(user,now,4000)||!isCurrent()||cap<=0){if(u||this.queued)await this.clear({keepOutbound:enabled});this.status=enabled?(cap<=0?'cap':'context'):'off';return;}
  // A queued departure must remain on its verified stand. Never keep it
  // if MSFS begins moving without clearance, or actual traffic supersedes it.
  if(this.queued){const q=this.queued,p=this.current(now,q);
   if(q.bad||now-q.created>45*MIN||q.f.airport!==airport.icao||blocked.has(q.f.callsign)||blockedHex.has(q.f.hex)||!verifiedEnd(airport,ends.dep,'dep',q.f.type,closed)||ends.dep.name!==q.f.end.name||
      p&&(!p.onGround||p.gs>2||!stands.some(v=>v.radius>=parkingRadius(q.f.type)&&m(v,p)<25)||m(user,p)<Math.max(52,parkingRadius(q.f.type)+30))||!p&&now-(q.lastSeen||q.created)>18000){await this.removeUnit(q,'Départ en file : poste ou contexte non confirmé',now);}
   else if(p)q.lastSeen=p.at;
  }
  if(this.queued?.bad)return;
  const otherNative=this.aircraft(now).filter(p=>!u||p.objectId!==u.id);
  const allTraffic=[...traffic,...otherNative];
  const eligibleList=availableEvents;
  const arrivalReady=()=>eligibleList().find(f=>{if(f.role!=='arr'||typeof this.sim.createTerminalNative!=='function')return false;const model=this.model(f),initial=geo.dest(f.end.threshold,(f.end.hdg+180)%360,18);return model?.type===f.type&&model.livery&&!allTraffic.some(p=>valid(p)&&geo.nm(p,initial)<6)&&safeStrip(airport,f.end,currentUser(),allTraffic,now,{admit:true,taxi:canTaxiAdmit()});});
  if(u){
   this.status='active';
   const f=u.f,e=f.end,p=this.current(now),state=this.sim.terminalNativeState?.(u.id),s=state&&now-state.at>=-1000&&now-state.at<=7000?state:null;
   const targets=allTraffic.filter(p=>p.objectId!==u.id&&p.callsign!==f.callsign);
   const own=currentUser();const still=p?.onGround&&p.gs<=2&&['parking','parked','creating'].includes(u.stage);
   const nearby=p&&valid(own)&&m(own,p)<(still?Math.max(52,(parkingRadius(f.type)||22)+30):120)&&p.onGround&&own.onGround;
   if(u.bad||f.airport!==airport.icao||blocked.has(f.callsign)||blockedHex.has(f.hex)||!verifiedEnd(airport,ends[f.role],f.role,f.type,closed)||
     ends[f.role]?.name!==e.name||nearby||now-u.created>(u.stage==='parked'||u.stage==='parking'?45:30)*MIN||u.reserve&&!u.released&&!safeStrip(airport,e,currentUser(),targets,now)){
    await this.remove('Priorité trafic réel, changement de piste ou conflit ATS historique',now);return;
   }
   if(!p){if(now-(u.lastSeen||u.created)>18000)await this.remove('Position ATS non confirmée',now);return;}
   if(p.at<= (u.lastSeen??-Infinity))return;
   const previous=u.lastPosition;u.lastSeen=p.at;u.lastPosition=p;
   if(s?.runway&&s.runway!==e.name&&(u.reserve||u.stage==='creating')&&!u.released){await this.remove('MSFS a assigné une autre piste',now);return;}
   if(f.role==='dep'){
    if(u.stage==='creating'){
     if(!p.onGround||p.gs>2||!stands.some(q=>q.radius>=parkingRadius(f.type)&&m(q,p)<25)||m(user,p)<Math.max(52,(parkingRadius(f.type)||22)+30)||
       targets.some(t=>t.onGround&&valid(t)&&m(t,p)<110)){await this.remove('Poste natif non confirmé libre et compatible');return;}
     u.stage='parking';u.confirmed=true;
    }
    if(u.stage==='parking'){
     const minutes=(f.eventAt-reference)/MIN;
     // Park the same ATS object early, then give it a flight plan without
     // deleting and recreating it. A parked object does not reserve the strip.
     // A departure is held at the verified stand before any native plan is
     // submitted if a compatible observed historical arrival is due. Only one
     // queued object and one runway reservation; no fabricated arrivals.
     const competingArrival=!this.queued&&canAdmit&&canAdmitNow()&&arrivalReady()?.end.pair===e.pair;
     if(competingArrival&&this.count()>=cap)this.demand.policy='preserve-departure';
     if(competingArrival&&this.count()<cap){this.queued=u;this.unit=null;this.status='arrival-priority';this.log('Historique '+f.callsign+' : départ en file au poste, priorité arrivée');return;}
     if(minutes>14)return;
     if(minutes< -5){if(adoptParked(u,p)){this.unit=null;return;}if(m(own,p)>2200)await this.remove('Départ historique expiré hors champ proche');return;}
     if(!canAdmit||!canAdmitNow()){this.status='player';return;}
     if(!safeStrip(airport,e,currentUser(),targets,now,{admit:true,taxi:canTaxiAdmit()})){this.status='waiting';return;}
     u.reserve=true;
     try{await this.sim.setPlan(u.id,u.plan.path);if(this.unit!==u||!isCurrent())throw Error('Contexte changé');u.stage='requested';u.planAt=this.clock();}
     catch{if(u.reusedParked&&this.unit===u&&adoptParked(u,p)){u.reserve=false;this.unit=null;this.status='parked';}else await this.remove('Plan ATS départ refusé');}
     return;
    }
    if(!u.planAt)return;
    if(!p.onGround){
     if(u.stage==='roll'&&(previous?.onGround||u.liftAt&&p.at-u.liftAt<=8000)&&aligned(e,p,400)&&s?.runway===e.name){
      u.liftAt ||= p.at; if(p.alt-airport.alt>=20){u.stage='airborne';this.log('Historique '+f.callsign+' : décollage '+e.name+' confirmé');}else return;
     }else if(u.stage!=='airborne'){await this.remove('Décollage historique non corroboré');return;}
     if(u.stage==='airborne'&&p.alt-airport.alt>=500&&RW.project(e,p).along>e.lengthM+900){u.released=true;
      if(this.outbound.size<2){u.releasedAt=now;this.outbound.set(u.id,u);this.unit=null;this.status='outbound';this.log('Historique '+f.callsign+' : même objet MSFS conservé en montée');return;}}
     if(geo.nm(p,airport)>8)await this.remove('Départ confirmé, suivi local terminé (capacité)');
     return;
    }
    if(u.stage==='airborne'){await this.remove('Retour au sol inattendu');return;}
    if(RW.onRunway(e,p)){
     if(s?.runway!==e.name||!['takeoff 1','takeoff 2','taxi out'].includes(s.value)||!aligned(e,p,80)){await this.remove('Entrée en piste native non concordante');return;}
     if(u.stage!=='roll'&&p.gs>=30&&['takeoff 1','takeoff 2'].includes(s.value)){u.stage='roll';this.log('Historique '+f.callsign+' : course '+e.name+' confirmée');}
    }else if(p.gs<=2&&s?.value==='taxi out'&&holds.some(q=>valid(q)&&m(q,p)<=18&&!RW.onRunway(e,q))){
     // A stationary plane near an explicitly typed scene hold point isn't a
     // takeoff clearance. Two observed frames are required, not just a hint.
     if(u.holdSample&&p.at-u.holdSample<=8000){u.stage='holding';}u.holdSample=p.at;
    }else if(p.gs>2&&s&&['push back 1','push back 2','pre taxi out','taxi out'].includes(s.value)){u.holdSample=null;u.stage='taxi';}
    else{u.holdSample=null;if(u.stage==='holding')u.stage='taxi';}
    if(u.stage==='requested'&&now-u.planAt>120000)await this.remove('MSFS n’a pas confirmé le départ');
   }else{
    if(!u.confirmed){
     if(p.onGround||geo.nm(p,u.initial)>3.5||Math.abs(p.alt-u.initial.alt)>2200||!aligned(e,p,1100)){
      await this.remove('Position initiale approche non confirmée');return;
     }
     u.confirmed=true;u.stage='approach';
    }
    if(!p.onGround){
     if(u.touched||s?.value==='go around'){await this.remove('Arrivée interrompue / remise de gaz');return;}
     const n=before(e,p);
     if(n< -0.5||n>25||!aligned(e,p,1100)){await this.remove('Approche historique hors axe');return;}
     if(n<=13&&n>=2&&aligned(e,p)&&s?.runway===e.name&&['pattern','landing'].includes(s.value)&&Math.abs(p.alt-airport.alt-n*320)<950&&(!u.lastFinal||n<=u.lastFinal.n+.12)){
      u.samples=(u.lastFinal&&p.at-u.lastFinal.at<=8000?u.samples:0)+1;u.lastFinal={n,at:p.at};
     }
     if(n<=7&&u.stage!=='final'){
      if((u.samples||0)<2||!u.lastFinal||p.at-u.lastFinal.at>2500){await this.remove('Finale historique non confirmée avant 7 NM');return;}
      u.stage='final';this.log('Historique '+f.callsign+' : finale '+e.name+' confirmée');
     }
    }else if(!u.touched){
     const q=RW.project(e,p);
     if(u.stage!=='final'||!previous||previous.onGround||p.at-previous.at>8000||q.along<0||q.along>e.lengthM||Math.abs(q.cross)>e.widthM/2+8||
        s?.runway!==e.name||!['landing','rollout'].includes(s.value)||p.gs<35){await this.remove('Toucher historique non corroboré');return;}
     u.stage='touch';u.touched=true;this.log('Historique '+f.callsign+' : toucher '+e.name+' confirmé');
    }else if(!u.released){
     if(s?.value==='taxi in'&&p.gs<=35&&!RW.onRunway(e,p)&&Math.abs(RW.project(e,p).cross)>e.widthM/2+45){
      if(u.vacateAt&&p.at-u.vacateAt<=8000){u.stage='vacated';u.released=true;this.log('Historique '+f.callsign+' : piste dégagée confirmée');}
      u.vacateAt=p.at;
     }else u.vacateAt=null;
    }else if(p.gs<=2&&stands.some(q=>q.radius>=parkingRadius(f.type)&&m(q,p)<25)){
     if(!u.parkAt){u.parkAt=now;u.stage='parked';this.log('Historique '+f.callsign+' : arrivée au poste confirmée');}
     // Keep the same SimConnect object after arrival; transfer ownership to the
     // historical parking pool after a second stable sample, never respawn it.
     if(now-u.parkAt>=2000&&adoptParked(u,p)){this.unit=null;this.status='parked';return;}
     if(now-u.parkAt>15*MIN&&m(own,p)>2200)await this.remove('Arrivée au poste terminée hors zone proche');
    }
   }
   return;
  }
  const dueArrival=arrivalReady();
  if(this.queued&&(!dueArrival||this.count()>=cap)){
   this.unit=this.queued;this.queued=null;this.status='departure-queue';return;
  }
  if(!canAdmit||!canAdmitNow()){this.status='player';return;}
  if(!this.plan||!stands.length){this.status='scene';return;}
  if(this.count()>=cap){this.status='cap';return;}
  // Prefer a valid arrival to a new departure on the shared strip. A queued
  // departure remains bound to its object, not recreated as a new flight.
  const list=eligibleList().filter(f=>!this.queued||f.role==='arr').sort((a,b)=>Number(b.role==='arr')-Number(a.role==='arr')||a.delta-b.delta);
  this.status=list.length?'waiting':'reference';
  for(const f of list){
   if(blocked.has(f.callsign)||blockedHex.has(f.hex)||this.used.has(f.hex+'|'+f.callsign+'|'+f.role+'|'+f.eventAt)||!safeStrip(airport,f.end,currentUser(),allTraffic,now,{admit:true,taxi:canTaxiAdmit()}))continue;
   const model=this.model(f);if(!model||model.type!==f.type||!model.livery)continue;
   if(f.role==='dep'&&typeof this.sim.createHistoryParkedNative!=='function'||f.role==='arr'&&typeof this.sim.createTerminalNative!=='function')continue;
   const initial=f.role==='arr'?{...geo.dest(f.end.threshold,(f.end.hdg+180)%360,18),n:18,alt:airport.alt+5760,track:f.end.hdg}:null;
   if(initial&&allTraffic.some(p=>valid(p)&&geo.nm(p,initial)<6))continue;
   let plan;try{plan=this.plan(f,initial)}catch{this.remember(f,now);this.d.record({id:f.callsign,callsign:f.callsign,airport:f.airport,source:'adsb-history',status:'refused',reason:'Plan ATS historique indisponible',at:now});continue;}
   if(!plan?.path||f.role==='arr'&&plan.fraction!==1.5)continue;
   // A previous arrival can remain the same MSFS object and get its next
   // departure plan. It remains at the stand until the normal admission checks.
   const reuse=f.role==='dep'&&isCurrent()&&canAdmitNow()?reuseParked(f):null;
   if(reuse&&Number.isInteger(reuse.id)&&reuse.id>0){
    const created=this.clock();
    this.unit={f,initial:null,plan,stage:'parking',created,confirmed:true,reserve:false,released:false,id:reuse.id,reusedParked:true};
    this.status='active';this.remember(f,created);this.log('Historique '+f.callsign+' : même objet ATS repris au poste');return;
   }
   if(!await releaseParked(f)||!isCurrent()||!canAdmitNow()||!safeStrip(airport,f.end,currentUser(),allTraffic,this.clock(),{admit:true,taxi:canTaxiAdmit()}))continue;
   const epoch=this.epoch,stage='creating',created=this.clock();
   const v={f,initial,plan,stage,created,confirmed:false,reserve:f.role==='arr',released:false,id:null};this.unit=v;this.status='active';
   this.remember(f,created);
   try{
    v.id=f.role==='dep'?await this.sim.createHistoryParkedNative(model.title,f.callsign,airport.icao):await this.sim.createTerminalNative(model.title,f.callsign,Number(f.callsign.match(/[0-9]+/)?.[0])||0,plan.path,plan.fraction);
    if(this.unit!==v){try{await this.sim.remove(v.id)}catch{}return;}
    if(epoch!==this.epoch||!isCurrent()||!canAdmitNow()||!safeStrip(airport,f.end,currentUser(),allTraffic,this.clock(),{admit:true,taxi:canTaxiAdmit()})){await this.remove('Contexte ATS modifié après création');return;}
   }catch{await this.remove('Création ATS historique refusée');}
   return;
  }
  if(this.queued){this.unit=this.queued;this.queued=null;this.status='departure-queue';}
 }
}
module.exports={HistoryNativeTraffic,candidates,verifiedEnd,safeStrip,playerAdmission};
