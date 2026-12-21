'use strict';
// Prototype de guidage pour MSFS, pas une procédure réelle. Uniquement dans
// le couloir extérieur documenté de la 27R ; le palier existant ne change pas.
const geo=require('./geo');
const RW=require('./runways');
const {aligned,sceneAxes}=require('./arrival-sequence');
const tracking=(p,now)=>p?.onGround===false && [p.lat,p.lon,p.alt,p.at ?? p.seenAt].every(Number.isFinite) &&
  now-(p.at ?? p.seenAt)>=0 && now-(p.at ?? p.seenAt)<=5000;
const wrap=a=>(a+720)%360;
const mag=(hdg,u)=>String(Math.round(wrap(hdg+u.magHdg-u.hdg))%360||360).padStart(3,'0');
const nm=n=>n/geo.M_PER_NM;
function safeSegment(u,to,contacts,now,lead) {
  const bearing=geo.bearing(u,to), length=geo.nm(u,to);
  for(const a of contacts||[]) {
    if (!a || a.onGround===true || ![a.lat,a.lon].every(Number.isFinite) || geo.nm(u,a)>12) continue;
    if (Number.isFinite(a.alt) && Math.abs(a.alt-u.alt)>1800) continue;
    // Un contact voisin incertain ne devient pas un espace libre.
    if (!tracking(a,now)) return false;
    const hdg=a.track??a.hdg, gs=a.gs;
    if(![hdg,gs].every(Number.isFinite)||gs<0||gs>500)return false;
    const leadContact=a.objectId===lead;
    for(const seconds of Array.from({length:13},(_,i)=>i*5)) {
      const my=geo.dest(u,bearing,Math.min(length,u.gs*seconds/3600));
      const other=geo.dest(a,hdg,gs*seconds/3600);
      if(geo.nm(my,other)<(leadContact?3.5:5))return false;
    }
  }
  return true;
}
function vector({user:u,airport,runway:r,contacts,now,current,leadKey,clearedFt,profile,starMin}) {
  if(airport?.icao!=='LFPG'||r?.name!=='27R'||profile?.ifNm!==16.7||
    !tracking(u,now)||![u.hdg,u.magHdg,u.gs,u.ialt,clearedFt].every(Number.isFinite)||u.gs<165||u.gs>265||
    u.ialt<profile.ft||u.ialt>profile.ft+450||clearedFt<profile.ft||clearedFt>profile.ft+450||
    (starMin!=null&&starMin>clearedFt))return null;
  const axes=sceneAxes(airport,r);
  if (!axes) return null;
  const ray=RW.project(r,u), back=-nm(ray.along), cross=nm(ray.cross);
  const parallels=RW.ends(airport.runways).filter(x=>x.name!==r.name&&geo.angle(x.hdg,r.hdg)<15);
  if(!parallels.length)return null;
  const lateral=parallels.map(a=>nm(RW.project(r,a.threshold).cross));
  const side=lateral.every(x=>x>.18)?-1:lateral.every(x=>x<-.18)?1:0;
  if(!side)return null;
  if(!current) {
    if(back<22.5||back>27||Math.abs(cross)>.35||geo.angle(u.track??u.hdg,r.hdg)>12)return null;
    const lead=(contacts||[]).find(a=>a.objectId===leadKey&&a.to===airport.icao&&tracking(a,now)&&aligned(a,r,.4,axes)!=null);
    if(!lead||!Number.isFinite(lead.gs)||u.gs-lead.gs<15)return null;
    const projection=RW.project(r,lead), gap=nm(projection.along-ray.along);
    if(gap<4.5||gap>8.5||Math.abs(nm(projection.cross))>.4||-nm(projection.along)<10)return null;
    const h=wrap(r.hdg+side*22), to=geo.dest(u,h,2.4);
    if(!safeSegment(u,to,contacts,now,leadKey))return null;
    return {stage:'offset',at:now,heading:mag(h,u),rwy:r.name,side,leadKey};
  }
  if(current.stage!=='offset'||current.rwy!==r.name||current.side!==side||back<20||back>27||
     Math.abs(cross)>.95||cross*side<-.25)return null;
  if (!(contacts||[]).some(a=>a.objectId===current.leadKey&&a.to===airport.icao&&tracking(a,now)&&aligned(a,r,.4,axes)!=null)) return null;
  const aim=geo.dest(r.threshold,wrap(r.hdg+180),Math.max(19,back-2.0));
  const h=geo.bearing(u,aim);
  if(geo.angle(h,r.hdg)>30||!safeSegment(u,aim,contacts,now,current.leadKey))return null;
  return {stage:'join',heading:mag(h,u)};
}
module.exports={vector};
