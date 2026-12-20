'use strict';
const geo=require('./geo');
const RECENT=300000, MAX=40;
const valid=p=>Number.isFinite(p?.lat)&&Math.abs(p.lat)<=90&&Number.isFinite(p?.lon)&&Math.abs(p.lon)<=180;
function positionState(sample,user,now,createdAt,lastSeenAt,maxAge=10000){
  const at=Number.isFinite(sample?.at)?sample.at:null;
  if(valid(sample)&&at!=null&&now-at>=-1000&&now-at<=maxAge){
    return {status:'confirmed',reason:'Position SimConnect reçue ; rendu non vérifié',distanceNm:valid(user)?Math.round(geo.nm(user,sample)*10)/10:null,at};
  }
  if(Number.isFinite(lastSeenAt)||valid(sample)&&at!=null){
    return {status:'stale',reason:'Dernière position SimConnect trop ancienne',distanceNm:null,at:at??lastSeenAt};
  }
  const timedOut=Number.isFinite(createdAt)&&now-createdAt>=15000;
  return {status:timedOut?'no_telemetry':'awaiting_telemetry',
    reason:timedOut?'Objet attribué, aucune position SimConnect reçue':'En attente de la première position SimConnect',
    distanceNm:null,at:createdAt??now};
}
class Diagnostics {
  constructor(){this.recent=new Map();}
  record(row){
    if(!row?.id||!Number.isFinite(row.at))return;
    this.recent.delete(row.id);this.recent.set(row.id,row);
    while(this.recent.size>MAX)this.recent.delete(this.recent.keys().next().value);
  }
  forget(id){this.recent.delete(id);}
  clear(){this.recent.clear();}
  view(current,now){
    const rows=new Map();
    for(const r of current)if(r.callsign&&(r.status!=='detected'||now-r.at<=105000))rows.set(r.id,r);
    for(const [id,r] of this.recent){
      if(now-r.at>RECENT){this.recent.delete(id);continue;}
      if(!rows.has(id)||rows.get(id).status==='detected')rows.set(id,r);
    }
    const rank={confirmed:0,awaiting_telemetry:1,no_telemetry:2,stale:3,missing_model:4,refused:5,removed:6,detected:7};
    return [...rows.values()].sort((a,b)=>(rank[a.status]??9)-(rank[b.status]??9)||
      (a.distanceNm??Infinity)-(b.distanceNm??Infinity)||b.at-a.at).slice(0,MAX).map(r=>({
        callsign:r.callsign,source:r.source,status:r.status,
        airport:/^[A-Z0-9]{4}$/.test(r.airport||'')?r.airport:null,
        reason:String(r.reason||'').replace(/[\r\n]/g,' ').slice(0,180),distanceNm:r.distanceNm??null,at:r.at
    }));
  }
}
// Mesure ce que SimConnect confirme au sol près du joueur, pas le rendu
// 3D ni la totalité du trafic externe à ATC.
function airportGroundStatus({user,airport,positions=[],diagnostics=[],enabled,connected,models,airportEnabled,hasPlan,density,maxAi,occupied,now=Date.now()}){
  const sourceCounts={simulated:0,scheduled:0,observed:0};
  const empty={icao:airport?.icao||null,ground:0,rolling:0,nearestNm:null,sourceCounts};
  const result=(code,value=empty)=>({...value,code});
  if(!connected)return result('disconnected');
  if(!enabled)return result('disabled');
  if(!user?.onGround)return result('not_ground');
  if(!hasPlan)return result('no_plan');
  if(!airport)return result('outside');
  const local=new Map();
  for(const a of positions){
    if(a?.onGround!==true || !a.callsign || typeof a.source!=='string') continue;
    const distance=positionState(a,user,now);
    if(distance.status!=='confirmed'||distance.distanceNm==null||geo.nm(user,a)>3)continue;
    const old=local.get(a.callsign);
    if(!old||a.at>old.a.at)local.set(a.callsign,{a,dist:distance.distanceNm});
  }
  let rolling=0,nearestNm=null;
  for(const {a,dist} of local.values()){
    if(Number.isFinite(a.gs)&&a.gs>3)rolling++;
    nearestNm=nearestNm==null?dist:Math.min(nearestNm,dist);
    if(a.source==='airport-sim')sourceCounts.simulated++;
    else if(a.source==='adsb-terminal'||a.source==='adsb'||a.source==='adsb-ground')sourceCounts.observed++;
    else sourceCounts.scheduled++;
  }
  if(local.size) return result('confirmed',{...empty,ground:local.size,rolling,nearestNm});
  const relevant=diagnostics.filter(d=>d.airport===airport.icao && Number.isFinite(d.at) && now-d.at<=300000 && now-d.at>=-1000);
  if(!models||relevant.some(d=>d.status==='missing_model'))return result('missing_model');
  if(relevant.some(d=>d.status==='refused'))return result('refused');
  if(relevant.some(d=>d.status==='no_telemetry'||d.status==='stale'))return result('no_telemetry');
  if(relevant.some(d=>d.status==='awaiting_telemetry'))return result('awaiting_telemetry');
  if(!airportEnabled)return result('renfort_off');
  if(density<=0||maxAi<=0)return result('zero');
  if(occupied>=maxAi)return result('cap');
  if(maxAi<2)return result('no_reserve');
  return result('no_ground');
}
module.exports={Diagnostics,positionState,airportGroundStatus};