'use strict';
// MSFS only. Published CDG initial approach LORNI -> PG520 (1W/3Y),
// and LORNI 3Y continuation PG562 -> IG26L (AIRAC 26 NOV 2026).
// https://www.sia.aviation-civile.gouv.fr/media/dvd/eAIP_26_NOV_2026/FRANCE/AIRAC-2026-11-26/html/eAIP/Cartes/LFPG/AD_2_LFPG_DATA_RWY26L_INA_RNAV_CODE_01.pdf
// LORNI FL070..130; PG562 minimum FL070; IG26L minimum 4000 ft QNH.
// Coordinates: ENR 3.2 Z157, AD 2 LFPG DATA 04 and ILS 26L IF (published, cross-checked against scene).
const geo=require('./geo'),RW=require('./runways');
const dms=(d,m,s)=>d+m/60+s/3600;
const points=[
 {ident:'LORNI',lat:dms(49,25,9.9),lon:dms(3,27,5)},
 {ident:'PG520',lat:dms(49,16,28.2),lon:dms(3,19,33.5)},
 {ident:'PG562',lat:dms(49,6,53.7),lon:dms(3,8,41.3)},
 {ident:'IG26L',lat:dms(49,0,47.5),lon:dms(2,57,23.2)}
];
const valid=p=>Number.isFinite(p?.lat)&&Number.isFinite(p?.lon)&&Math.abs(p.lat)<=90&&Math.abs(p.lon)<=180;
function compatible(plan,end) {
 if(plan?.dest?.icao!=='LFPG'||plan.dest.runway!=='26L'||end?.name!=='26L'||!valid(end.threshold)||!Number.isFinite(end.hdg)||geo.angle(end.hdg,265.4)>3)return false;
 const ifp=RW.project(end,points[3]);
 if(!Number.isFinite(ifp.along)||!Number.isFinite(ifp.cross)||Math.abs(-ifp.along/geo.M_PER_NM-14)>1||Math.abs(ifp.cross/geo.M_PER_NM)>.65)return false;
 const app=String(plan.dest.approach||'').toUpperCase().replace(/[\s_-]/g,'');
 if(app&&!/^(?:ILS|I)(?:RWY)?26L(?:[A-Z])?$/.test(app)&&app!=='LORNI3Y')return false;
 const fixes=plan.fixes||[];
 const lorni=fixes.filter(p=>p.ident==='LORNI');
 // Exact published point in the imported plan, or a STAR explicitly terminating at LORNI.
 const star=String(plan.star||'').toUpperCase().replace(/\s/g,'');
 const lornistar=/^(?:VEDU(?:S)?|MATIX|MOPIL|ENORI|DINAN)9W$/.test(star);
 if(lorni.length!==1&&!lornistar)return false;
 if(lorni.length>1||lorni.some(p=>!valid(p)||geo.nm(p,points[0])>.4))return false;
 for(const pt of points.slice(1)){
   const entries=fixes.filter(p=>p.ident===pt.ident);
   if(entries.length>1||entries.some(p=>!valid(p)||geo.nm(p,pt)>.4))return false;
 }
 return true;
}
function corridor(plan,end,user) {
 if(!compatible(plan,end)||user?.onGround!==false||!valid(user)||!Number.isFinite(user.ialt))return null;
 const heading=user.track??user.hdg;
 if(!Number.isFinite(heading))return null;
 let best=null;
 for(let i=0;i<points.length-1;i++){
   const a=points[i],b=points[i+1],len=geo.nm(a,b),bearing=geo.bearing(a,b);
   const from=geo.nm(a,user)*Math.cos(geo.angle(bearing,geo.bearing(a,user))*Math.PI/180);
   // No extension beyond either endpoint. At the turning fix, keep the earlier minimum.
   if(from<.25||from>len+.15||geo.angle(heading,bearing)>28)continue;
   const gap=geo.nm(user,geo.along(a,b,Math.min(1,from/len)));
   if(gap>1.0)continue;
   if(!best||gap<best.gap)best={leg:i,remaining:Math.max(0,len-from),gap};
 }
 return best;
}
function target(plan,end,user,currentClearance){
 const p=corridor(plan,end,user);
 if(!p||!Number.isFinite(currentClearance)||Math.abs(user.ialt-currentClearance)>650)return null;
 const ceiling=Math.min(user.ialt,currentClearance);
 if(p.leg<2){
   if(ceiling<7100)return null;
   // At LORNI/PG520 corridor, LORNI's published minimum and PG562's
   // minimum are both FL070. No 4000 clearance before the next leg.
   return {fl:70,unit:'fl',published:true,min:70,ident:p.leg===0?'PG520':'PG562',distance:p.remaining,
     basis:p.leg===0?'CDG INA LORNI / PG520':'CDG LORNI 3Y · PG562'};
 }
 if(ceiling<4100||user.ialt>7400||p.remaining<1.4)return null;
 // Only on the distinct published PG562 -> IG26L leg. Check room to descend.
 // Conservative simulator planning budget, not an operational MVA or guidance vector.
 const high=Math.max(user.ialt,Number.isFinite(user.alt)?user.alt:user.ialt);
 if(high-4000>Math.max(0,p.remaining-0.8)*420)return null;
 return {fl:40,unit:'alt',published:true,min:40,exact:true,ident:'IG26L',distance:p.remaining,
   basis:'CDG LORNI 3Y · après PG562 vers IG26L'};
}
function floor(plan,end,user){const p=corridor(plan,end,user);return p&&p.leg<2?7000:null}
function hold(plan,end,user,clearedFt){const p=corridor(plan,end,user);if(p&&p.leg===1&&Number.isFinite(clearedFt)&&clearedFt===7000&&Math.abs(user.ialt-clearedFt)<650)return {code:'star',ident:'PG562'};return null}
module.exports={points,corridor,target,floor,hold};
