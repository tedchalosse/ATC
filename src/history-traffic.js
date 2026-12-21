'use strict';
// Historical observed flights; the simulated stand is assigned by LAT from
// the MSFS scene, NOT a report of current occupation. No fabricated flights.
const geo=require('./geo');
const RW=require('./runways');
const {parkingRadius}=require('./taxi');
const {referenceDay}=require('./flyitaly-source');
const {Diagnostics,positionState}=require('./traffic-diagnostics');
const DAY=86400000,MIN=60000,CAP=20;
const goodPos=p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&Math.abs(p.lat)<=90&&Math.abs(p.lon)<=180;
const meters=(a,b)=>geo.nm(a,b)*1852;
// The daily fallback means actual observed identities, NOT a reconstruction
// of their current hour. Rank realistic temporal matches first, then longer
// parking windows and finally the day's other observed flights.
function localHistoryRows(rows,icao,date,simTime,existing=new Set()){
 const base=Date.parse(date+'T00:00:00Z'),time=base+((simTime%DAY)+DAY)%DAY;
 const unique=new Map();
 for(const x of rows||[]){
  const hex=String(x?.icao||'').toLowerCase(),cs=String(x?.callsign||'').trim().toUpperCase(),type=String(x?.t||'').trim().toUpperCase();
  // Exact observed identity and recognized civil airliner sizing; no guesses.
  if(!/^[0-9a-f]{6}$/.test(hex)||!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(cs)||!parkingRadius(type)||(Number(x.dbFlags)&13)!==0)continue;
  const events=[['dep',x.from],['arr',x.to]];
  for(const [role,e] of events){
   if(e?.airport!==icao||!['ground','low'].includes(e.seen)||!Number.isFinite(e.time))continue;
   const at=e.time*1000;
   if(at<base||at>=base+DAY)continue;
   const minutes=(at-time)/MIN;
   const close=role==='dep'?minutes>=5&&minutes<=100:minutes<=-8&&minutes>=-80;
   const extended=role==='dep'?minutes>=0&&minutes<=360:minutes<=0&&minutes>=-360;
   const tier=close?0:extended?1:2;
   const row={hex,callsign:cs,airline:cs.slice(0,3),type,airport:icao,date,role,eventAt:at,minutes,tier,from:x.from?.airport||null,to:x.to?.airport||null};
   const key=hex+'|'+cs;
   const prev=unique.get(key);
   if(!prev||tier<prev.tier||tier===prev.tier&&Math.abs(minutes)<Math.abs(prev.minutes))unique.set(key,row);
  }
 }
 // Never seed two flights of one aircraft, or duplicate the callsign.
 const out=[],hexes=new Set(),calls=new Set();
 const present=r=>existing.has(r.hex+'|'+r.callsign)?0:1;
 for(const row of [...unique.values()].sort((a,b)=>present(a)-present(b)||a.tier-b.tier||Math.abs(a.minutes)-Math.abs(b.minutes)||a.callsign.localeCompare(b.callsign))){
  if(hexes.has(row.hex)||calls.has(row.callsign))continue;hexes.add(row.hex);calls.add(row.callsign);out.push(row);
 }
 return out;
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
 constructor({sim,source,model,clock=Date.now,log=()=>{}}){Object.assign(this,{sim,source,model,clock,log});this.units=new Map();this.d=new Diagnostics();this.epoch=0;this.next=0;this.airport=null;this.raw=[];this.depRaw=[];this.arrRaw=[];this.date=null;this.status='off';this.eligible=0;this.stats=null;this.failed=new Map();}
 count(){return this.units.size;}
 claimed(){return new Set(this.units.keys());}
 reset(){this.epoch++;this.units.clear();this.raw=[];this.depRaw=[];this.arrRaw=[];this.airport=null;this.date=null;this.next=0;this.status='off';this.eligible=0;this.stats=null;this.d.clear();this.failed.clear();}
 async remove(u,reason){u.bad=true;try{await this.sim.remove(u.id);if(this.units.get(u.f.callsign)===u)this.units.delete(u.f.callsign);}catch{this.log('Historique : retrait à réessayer');}
  if(reason)this.d.record({id:u.f.callsign,callsign:u.f.callsign,airport:u.f.airport,source:'adsb-history',status:'removed',reason,at:this.clock()});
 }
 async clear(){this.epoch++;for(const u of this.units.values())await this.remove(u);this.raw=[];this.depRaw=[];this.arrRaw=[];this.next=0;this.airport=null;this.date=null;this.status='off';this.eligible=0;this.stats=null;this.failed.clear();}
 live(u,now=this.clock()){
  const a=this.sim.objects().get(u.id);
  return !u.bad&&goodPos(a)&&a.onGround===true&&Number.isFinite(a.gs)&&a.gs<=2&&Number.isFinite(a.at)&&a.at>=now-10000&&a.at<=now+1000&&meters(a,u.stand)<=30?a:null;
 }
 aircraft(now=this.clock()){return [...this.units.values()].flatMap(u=>{const p=this.live(u,now);return p?[{...p,objectId:u.id,callsign:u.f.callsign,type:u.f.type,to:u.f.airport,airport:u.f.airport,source:'adsb-history',historical:true,referenceDate:u.f.date,referenceAt:u.f.eventAt,historyTier:u.f.tier,isLat:false,seenAt:p.at}]:[]});}
 rows(now=this.clock()){return this.aircraft(now).map(a=>({id:'history-'+a.callsign,callsign:a.callsign,to:a.to,type:a.type,source:a.source,historical:true,kind:'ai',status:'Historique '+a.referenceDate+' '+new Date(a.referenceAt).toISOString().slice(11,16)+'Z · parking simulé'+(a.historyTier===2?' · horaire décalé':'')}));}
 diagnostics(user,now=this.clock()){
  return this.d.view([...this.units.values()].filter(u=>!u.bad).map(u=>{const st=positionState(this.live(u,now),user,now,u.created,u.lastSeen);return {id:u.f.callsign,callsign:u.f.callsign,airport:u.f.airport,source:'adsb-history',...st,reason:st.status==='confirmed'?'Poste simulé · '+u.f.date+' '+new Date(u.f.eventAt).toISOString().slice(11,16)+'Z'+(u.f.tier===2?' · horaire décalé':''):st.reason};}),now);
 }
 async tick({enabled,airport,user,geometry=()=>null,maxAi,scheduled=0,density=100,blocked=new Set(),blockedHex=new Set(),contacts=[],isCurrent=()=>true,currentUser=()=>user,now=this.clock()}){
  for(const [cs,until] of this.failed)if(until<=now)this.failed.delete(cs);
  const cap=Math.max(0,Math.min(CAP,Math.ceil(CAP*density/100),maxAi-scheduled));
  const ready=enabled&&airport&&goodPos(airport)&&goodPos(user)&&Number.isFinite(user.at)&&now-user.at>=-1000&&now-user.at<9000&&
   Number.isFinite(user.simTime)&&geo.nm(user,airport)<=10&&(user.onGround||user.alt-airport.alt<4500)&&isCurrent()&&cap>0;
  if(!ready){if(this.units.size||this.airport)await this.clear();this.status=enabled?(cap?'off':'cap'):'off';return;}
  if(this.airport!==airport.icao||this.revision!==this.source.revision){await this.clear();this.airport=airport.icao;this.revision=this.source.revision;}
  if(this.source.hasKey&&!this.source.hasKey()){if(this.units.size)await this.clear();this.airport=airport.icao;this.status='key-required';return;}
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
  const eligible=localHistoryRows(this.raw,airport.icao,date,own.simTime,existing);
  this.eligible=eligible.length;
  const active=new Set(eligible.map(f=>f.callsign+'|'+f.hex));
  this.stats={departures:this.depRaw.length,arrivals:this.arrRaw.length,near:eligible.filter(f=>f.tier===0).length,extended:eligible.filter(f=>f.tier===1).length,day:eligible.filter(f=>f.tier===2).length,stands:0,cap};
  const safe=(p,f)=>!blocked.has(f.callsign)&&!blockedHex.has(f.hex)&&meters(own,p)>Math.max(70,parkingRadius(f.type)+45)&&
   !contacts.some(a=>a.callsign===f.callsign||goodPos(a)&&a.onGround===true&&meters(a,p)<(a.gs<=2&&parkingRadius(a.type)?Math.max(55,parkingRadius(a.type)+parkingRadius(f.type)+12):110));
  for(const u of this.units.values()){
   const p=this.live(u,clock);if(p)u.lastSeen=p.at;
   if(u.bad||u.f.date!==date||!active.has(u.f.callsign+'|'+u.f.hex)||!safe(u.stand,u.f)||this.units.size>cap||!p&&clock-(u.lastSeen||u.created)>18000){
    this.failed.set(u.f.callsign,clock+90*1000);
    await this.remove(u,'Trafic historique terminé, priorité live ou position non confirmée');
   }
  }
  const stands=standPool(geometry(),airport);this.stats.stands=stands.length;
  const candidates=eligible.filter(f=>!this.units.has(f.callsign)&&!blocked.has(f.callsign)&&!blockedHex.has(f.hex));
  let admits=0;
  for(const f of candidates){
   if(!isCurrent()||this.revision!==this.source.revision||this.units.size>=cap||admits>=3)break;
   const freshOwn=currentUser();if(!goodPos(freshOwn)||!Number.isFinite(freshOwn.at)||this.clock()-freshOwn.at>9000)break;
   if(this.failed.get(f.callsign)>clock||[...this.units.values()].some(u=>u.f.hex===f.hex))continue;
   const model=this.model(f);
   if(!model||model.type!==f.type||!model.livery){this.failed.set(f.callsign,clock+90*1000);this.d.record({id:f.callsign,callsign:f.callsign,airport:f.airport,source:'adsb-history',status:'missing_model',reason:'Modèle exact de la compagnie indisponible',at:clock});continue;}
   const min=parkingRadius(f.type);
   const fit=stands.filter(s=>s.radius>=min&&safe(s,f)&&meters(freshOwn,s)>150&&![...this.units.values()].some(u=>meters(u.stand,s)<Math.max(55,u.stand.radius+s.radius+12)));
   fit.sort((a,b)=>Number((b.airlines||[]).includes(f.airline))-Number((a.airlines||[]).includes(f.airline))||Math.abs(a.radius-min)-Math.abs(b.radius-min)||meters(own,a)-meters(own,b));
   const stand=fit[0];if(!stand)continue;
   admits++;
   try{const id=await this.sim.createGroundObserved(model.title,{...f,lat:stand.lat,lon:stand.lon,alt:airport.alt,track:stand.hdg});
    const u={id,f,stand,created:this.clock(),bad:false};
    if(epoch!==this.epoch||this.revision!==this.source.revision||!isCurrent()||!goodPos(currentUser())||meters(currentUser(),stand)<=Math.max(70,parkingRadius(f.type)+45)){try{await this.sim.remove(id);}catch{u.bad=true;if(epoch===this.epoch)this.units.set(f.callsign,u);}continue;}
    this.units.set(f.callsign,u);this.d.forget(f.callsign);
   }catch{this.failed.set(f.callsign,clock+90*1000);this.d.record({id:f.callsign,callsign:f.callsign,airport:f.airport,source:'adsb-history',status:'refused',reason:'Création historique refusée dans MSFS',at:clock});}
  }
 }
}
module.exports={HistoryTraffic,localHistoryRows,standPool};
