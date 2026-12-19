'use strict';
const STATUS=['detected','missing_model','refused','awaiting_telemetry','confirmed','no_telemetry','stale','removed'];
const issues=new Set(['missing_model','refused','no_telemetry','stale']);
const pending=new Set(['detected','awaiting_telemetry']);
const strip=(s,n)=>typeof s==='string'?s.replace(/[\x00-\x1f\x7f]+/g,' ').slice(0,n):'';
function summary(diagGroups,{enabled,connected,models,now=Date.now()}){
  const valid=[];
  for(const rows of diagGroups){
    if(!Array.isArray(rows))continue;
    for(const x of rows.slice(0,150)){
      if(!STATUS.includes(x?.status)||!Number.isFinite(x.at)||x.at>now+5000)continue;
      if(x.status!=='confirmed'&&now-x.at>1800000)continue;
      const callsign=strip(x.callsign,24);
      if(!callsign)continue;
      valid.push({callsign,source:strip(x.source,24),status:x.status,reason:strip(x.reason,175),at:x.at,
        distanceNm:Number.isFinite(x.distanceNm)&&x.distanceNm>=0?Math.round(x.distanceNm*10)/10:null,
        verticalStatus:strip(x.verticalStatus,32),verticalReason:strip(x.verticalReason,175),
        targetFl:Number.isInteger(x.targetFl)&&x.targetFl>0&&x.targetFl<=650?x.targetFl:null});
    }
  }
  const weights=(x)=>issues.has(x.status)?0:x.status==='confirmed'?1:pending.has(x.status)?2:3;
  const last=new Map();
  for(const x of valid){
    const key=x.source+'/'+x.callsign;
    const prev=last.get(key);
    if(!prev||x.at>prev.at||(x.at===prev.at&&x.status==='confirmed'))last.set(key,x);
  }
  const rows=[...last.values()].sort((a,b)=>weights(a)-weights(b)||(a.status==='confirmed'&&b.status==='confirmed'?
    (a.distanceNm??Infinity)-(b.distanceNm??Infinity):b.at-a.at));
  const closest=rows.filter(x=>x.status==='confirmed'&&x.distanceNm!=null).map(x=>x.distanceNm);
  return {enabled:!!enabled,connected:!!connected,models:!!models,
    totals:{confirmed:rows.filter(x=>x.status==='confirmed').length,problem:rows.filter(x=>issues.has(x.status)).length,
      pending:rows.filter(x=>pending.has(x.status)).length},
    nearestNm:closest.length?Math.min(...closest):null,rows:rows.slice(0,80)};
}
module.exports={summary};
