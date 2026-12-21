'use strict';
// Simulation only. Derive intersections from the connected scene route and
// runway strips, not from runway number strings or invented taxiway geometry.
const geo=require('./geo');
const RW=require('./runways');
const distance=(a,b)=>geo.nm(a,b)*geo.M_PER_NM;
const pos=p=>[p?.lat,p?.lon].every(Number.isFinite);
function segmentIntersection(r,a,b){
  const p=RW.project(r,a),q=RW.project(r,b);
  let first=0,last=1;
  for(const [x,y,min,max] of [[p.along,q.along,0,r.lengthM],[p.cross,q.cross,-r.widthM/2,r.widthM/2]]){
    const d=y-x;
    if(Math.abs(d)<1e-6){if(x<min||x>max)return null;continue;}
    const f=(min-x)/d,g=(max-x)/d;
    first=Math.max(first,Math.min(f,g));last=Math.min(last,Math.max(f,g));
    if(last<=first)return null;
  }
  return {first,last,entry:geo.along(a,b,first),exit:geo.along(a,b,last)};
}
function crossings(points,runways){
  if(!Array.isArray(points)||points.length<2||!points.every(pos))return [];
  const ends=RW.ends(runways), used=new Set(),out=[];
  for(const rw of ends){
    if(used.has(rw.pair))continue;
    used.add(rw.pair);
    let run=null,prefix=0;
    for(let i=0;i<points.length-1;i++){
      const a=points[i],b=points[i+1],len=distance(a,b),hit=segmentIntersection(rw,a,b);
      if(hit){
        if(!run)run={rwy:rw.name,pair:rw.pair,entry:hit.entry,entryIndex:i,entryM:prefix+len*hit.first,from:a};
        Object.assign(run,{exit:hit.exit,exitIndex:i,to:b,exitM:prefix+len*hit.last});
        if(hit.last<1-1e-6){
          // Already on a runway when joining the taxi graph is a vacating
          // movement; entering it later requires a separate radio clearance.
          if(run.entryM>1)out.push(run);
          run=null;
        }
      }else if(run){if(run.entryM>1)out.push(run);run=null;}
      prefix+=len;
    }
    if(run&&run.entryM>1)out.push(run);
  }
  return out.sort((a,b)=>a.entryM-b.entryM);
}
function progress(points,user){
  if(!pos(user))return null;
  let best=null, traveled=0;
  const candidates=[];
  for(let i=0;i<points.length-1;i++){
    const a=points[i],b=points[i+1],len=distance(a,b);
    if(len<.1)continue;
    const delta=geo.angle(geo.bearing(a,b),geo.bearing(a,user))*Math.PI/180;
    const f=Math.max(0,Math.min(1,distance(a,user)*Math.cos(delta)/len));
    const gap=distance(user,geo.along(a,b,f));
    const candidate={m:traveled+f*len,gap};
    candidates.push(candidate);
    if(!best||gap<best.gap)best=candidate;
    traveled+=len;
  }
  return best&&best.gap<=45&&!candidates.some(c=>c.gap-best.gap<3&&Math.abs(c.m-best.m)>50)?best:null;
}
// Prefer fresh actual simulator contacts. Hold if a previously blocking
// contact is temporarily lost; never infer its runway exit from disappearance.
function contactKey(a){return a.objectId!=null?'obj:'+a.objectId:a.callsign?'cs:'+a.callsign:null;}
function crossingWatch(watch,blocked,contacts,now){
  const current=new Set(contacts.map(contactKey).filter(Boolean));
  const active=new Set();
  for(const a of blocked){const k=contactKey(a);if(k){active.add(k);watch.set(k,{contact:a,at:a.at??a.seenAt??now});}}
  for(const k of watch.keys())if(current.has(k)&&!active.has(k))watch.delete(k);
  return [...watch.values()].map(x=>x.contact);
}
module.exports={crossings,progress,crossingWatch};
