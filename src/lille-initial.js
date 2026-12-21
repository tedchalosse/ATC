'use strict';
// MSFS only. SIA eAIP AIRAC 12/26: LFQQ INA RNAV ILS Z RWY26 (19 FEB 2026),
// final ILS Y/Z (14 MAY 2026), ENR 4.4 and AD2 DATA 01.
// https://www.sia.aviation-civile.gouv.fr/media/dvd/eAIP_26_NOV_2026/FRANCE/AIRAC-2026-11-26/pdf/FR-AD-2.LFQQ-fr-FR.pdf
// https://www.sia.aviation-civile.gouv.fr/media/dvd/eAIP_26_NOV_2026/FRANCE/AIRAC-2026-11-26/pdf/FR-ENR-4.4-fr-FR.pdf
const geo=require('./geo'),RW=require('./runways'),nav=require('./approach-navdata');
const dms=(d,m,s)=>d+m/60+s/3600;
const points=[
 {ident:'ASBAR',lat:dms(50,23,36),lon:dms(3,21,53)},
 {ident:'OSLID',lat:dms(50,30,20),lon:dms(3,24,6.8)},
 {ident:'OLBUS',lat:dms(50,36,11.3),lon:dms(3,22,6)}
];
const threshold={lat:dms(50,34,4.34),lon:dms(3,7,5.16)};
const ci={lat:dms(50,35,44.7),lon:dms(3,18,56)},fi={lat:dms(50,35,18.6),lon:dms(3,15,50)};
const valid=p=>Number.isFinite(p?.lat)&&Number.isFinite(p?.lon)&&Math.abs(p.lat)<=90&&Math.abs(p.lon)<=180;
function compatible(end){
 if(end?.name!=='26'||!valid(end.threshold)||geo.nm(end.threshold,threshold)>.35||!Number.isFinite(end.hdg)||geo.angle(end.hdg,257)>2)return false;
 return [[ci,7.7],[fi,5.7]].every(([p,dist])=>{const q=RW.project(end,p);return Math.abs(-q.along/1852-dist)<.4&&Math.abs(q.cross/1852)<.3});
}
function profile(airport,runway,raw){
 if(airport?.icao!=='LFQQ'||runway!=='26'||!Number.isFinite(airport.alt)||Math.abs(airport.alt-157)>100)return null;
 const end=RW.ends(airport.runways).find(e=>e.name==='26');
 if(!compatible(end))return null;
 const v=nav.plannedVariant(raw,'26');
 if(v!==undefined&&!['Y','Z',''].includes(v))return null;
 // Both published finals use 2000 ft; without an explicit variant apply the
 // earlier reference of the two, never label the procedure Y or Z by guess.
 return {ft:2000,fafNm:5.7,...(v==='Y'?{}:{ifNm:7.7}),variant:['Y','Z'].includes(v)?v:null,source:'SIA-LFQQ-12/26'};
}
function corridor(plan,end,user){
 if(plan?.dest?.icao!=='LFQQ'||plan.dest.runway!=='26'||nav.plannedVariant(plan.dest.approach,'26')!=='Z'||!compatible(end)||
  user?.onGround!==false||!valid(user)||!Number.isFinite(user.ialt))return null;
 const heading=user.track??user.hdg;
 if(!Number.isFinite(heading))return null;
 const fixes=plan.fixes||[];
 // A STAR/plan must contain ASBAR, or the exact OSLID/OLBUS transition.
 // Do not infer the RNAV initial when the OFP has chosen ILS Y or is ambiguous.
 const matched=points.map(pt=>fixes.filter(x=>x.ident===pt.ident));
 if(!matched.some(x=>x.length===1)||matched.some((rows,i)=>rows.length>1||rows.some(x=>!valid(x)||geo.nm(x,points[i])>.15)))return null;
 for(let i=0;i<points.length-1;i++){
  const a=points[i],b=points[i+1],len=geo.nm(a,b),bearing=geo.bearing(a,b);
  const from=geo.nm(a,user)*Math.cos(geo.angle(bearing,geo.bearing(a,user))*Math.PI/180);
  if(from<.35||from>len-.15||geo.angle(heading,bearing)>27)continue;
  const gap=geo.nm(user,geo.along(a,b,from/len));
  if(gap<=.65)return {leg:i,remaining:len-from};
 }
 return null;
}
function target(plan,end,user,clearedFt){
 const c=corridor(plan,end,user);
 if(!c||!Number.isFinite(clearedFt)||clearedFt<=2000||Math.abs(user.ialt-clearedFt)>650||user.ialt<2050||user.ialt>4650||c.remaining<1.2)return null;
 if(user.ialt-2000>(c.remaining-.6)*400)return null;
 return {fl:20,unit:'alt',published:true,min:20,ident:points[c.leg+1].ident,distance:c.remaining,basis:'LFQQ INA RNAV ILS Z · SIA 12/26'};
}
module.exports={points,threshold,ci,fi,compatible,profile,corridor,target};
