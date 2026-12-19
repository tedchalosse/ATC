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
        reason:String(r.reason||'').replace(/[\r\n]/g,' ').slice(0,180),distanceNm:r.distanceNm??null,at:r.at
    }));
  }
}
module.exports={Diagnostics,positionState};