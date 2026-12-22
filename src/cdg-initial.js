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
 if(app&&!/^(?:ILS|I)(?:RWY)?26L(?:[A-Z])?$/.test(app)&&!/^(LORNI|LOR)(1W|3Y)$/.test(app))return false;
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
   if(!best||gap<best.gap)best={leg:i,remaining:Math.max(0,len-from),from,gap};
 }
 return best;
}
// A LORNI STAR establishes only the shared initial leg, not the Fenix VIA.
// Night is a plan reference, never an ATC-issued night authorization.
const norm=v=>String(v||'').toUpperCase().replace(/[\s_-]/g,'');
function intent(plan){
 const values=[plan?.dest?.approach,plan?.dest?.via,...(plan?.fixes||[]).map(f=>f.via)].map(norm);
 const day=values.some(x=>/^(LORNI|LOR)1W$/.test(x)),night=values.some(x=>/^(LORNI|LOR)3Y$/.test(x));
 if(plan?.dest?.viaConflict||day&&night)return 'conflict';
 if(day)return 'day';if(night)return 'night';
 const fixes=(plan?.fixes||[]),seq=points.map(p=>fixes.findIndex(f=>f.ident===p.ident&&valid(f)&&geo.nm(f,p)<.4));
 return seq.every((v,i)=>v>=0&&(!i||v>seq[i-1]))?'night':'unknown';
}
const fresh=(u,now)=>valid(u)&&u.onGround===false&&Number.isFinite(u.at)&&Number.isFinite(now)&&u.at<=now+1000&&now-u.at<=4000;
function nightTime(user){
 if(user?.simTimeValid!==true||!Number.isFinite(user.simTime))return null;
 try{const fields=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Paris',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(user.simTime));
  const minute=+fields.find(x=>x.type==='hour')?.value*60 + +fields.find(x=>x.type==='minute')?.value;
  return Number.isFinite(minute)?minute>=30&&minute<300:null;
 }catch{return null;}
}
function routeKey(plan,end){
 return JSON.stringify([plan?.callsign,plan?.generatedAt,plan?.route,plan?.star,plan?.dest?.runway,plan?.dest?.approach,plan?.dest?.via,plan?.dest?.viaConflict,end?.name,end?.threshold,end?.hdg,(plan?.fixes||[]).map(f=>[f.ident,f.lat,f.lon,f.via])]);
}
function observe(previous,plan,end,user,now){
 if(!compatible(plan,end)||!fresh(user,now))return null;
 const key=routeKey(plan,end),p=corridor(plan,end,user);
 const same=previous?.key===key,prev=same?previous:null;
 if(prev&&prev.at===user.at&&geo.nm(prev.user,user)<.001)return prev;
 const dt=prev?(user.at-prev.at)/1000:0,dist=prev?geo.nm(prev.user,user):Infinity;
 const continuity=!!prev&&dt>0&&dt<=7&&Number.isFinite(user.gs)&&user.gs>=90&&user.gs<=500&&dist<=user.gs*dt/3600*1.6+.12;
 const atIaf=geo.nm(user,points[0])<1.0?nightTime(user):null;
 const nightAtIaf=atIaf!==null?atIaf:continuity?prev.nightAtIaf:null;
 // Two fresh, distinct positions on the AFTER-PG562 segment, actual
 // forward displacement in a tight corridor. This is not a recorded
 // crossing of PG562 and never claims the FMS flew that waypoint.
 const a=prev?.p,after=continuity&&p?.leg===2&&a?.leg===2&&p.gap<.65&&a.gap<.65&&p.from-a.from>=.025&&dist>=.025;
 // Preserve a previously verified after-segment only while continuous;
 // old / jumped / changed-plan positions cannot release the guard.
 const afterSeen=!!after||!!(continuity&&prev.afterSeen&&(!p||p.leg===2&&(!a||p.from>=a.from-.01)));
 const wasBefore=!!(p&&p.leg<2||continuity&&prev.wasBefore&&!afterSeen);
 const q=RW.project(end,user),heading=user.track??user.hdg;
 const ahead=-q.along/geo.M_PER_NM,extensionMin=continuity?prev.extensionMin:null;
 const vectorAxis=Number.isFinite(heading)&&geo.angle(heading,end.hdg)<=25&&Math.abs(q.cross)<1.25*geo.M_PER_NM&&ahead>=(extensionMin||24);
 return {key,at:user.at,user:{lat:user.lat,lon:user.lon},p,nightAtIaf,afterSeen,after,wasBefore,extensionMin,ahead,vectorAxis:!!(continuity&&prev.vectorAxisSample&&vectorAxis&&dist>=.025&&prev.ahead-ahead>=.025),vectorAxisSample:vectorAxis};
}
function verifiedState(state,plan,end,user,now){return fresh(user,now)&&state?.key===routeKey(plan,end)&&state.at===user.at&&geo.nm(state.user,user)<.001?state:null;}
function target(plan,end,user,currentClearance,state=null,now=Date.now()){
 const p=corridor(plan,end,user),v=verifiedState(state,plan,end,user,now);
 if(!p||!fresh(user,now)||!Number.isFinite(currentClearance)||Math.abs(user.ialt-currentClearance)>650)return null;
 const ceiling=Math.min(user.ialt,currentClearance);
 if(p.leg<2){
   if(ceiling<7100)return null;
   // For an uncertain VIA this is a conservative simulation level, not
   // a clearance on NIGHT 3Y. Never infer the next waypoint from heading.
   const named=p.leg===0?'PG520':intent(plan)==='night'&&v?.nightAtIaf===true?'PG562':null;
   if(!named)return null; // Do not turn the unknown radar leg into a descent authority.
   return {fl:70,unit:'fl',published:true,min:70,ident:named,distance:p.remaining,
     basis:p.leg===0?'CDG INA commune LORNI / PG520':'CDG LORNI 3Y prévue · contrainte PG562'};
 }
 if(!v?.after||ceiling<4100||user.ialt>7400||p.remaining<1.4)return null;
 const high=Math.max(user.ialt,Number.isFinite(user.alt)?user.alt:user.ialt);
 if(high-4000>Math.max(0,p.remaining-0.8)*420)return null;
 return {fl:40,unit:'alt',published:true,min:40,exact:true,ident:'IG26L',distance:p.remaining,
   cdgBridge:true,basis:'CDG · progression confirmée sur segment après PG562 vers IG26L (VIA non attestée)'};
}
function floor(plan,end,user,state=null,now=Date.now()){
 if(!compatible(plan,end)||user?.onGround!==false||!valid(user))return null;
 const p=corridor(plan,end,user),v=verifiedState(state,plan,end,user,now),mode=intent(plan);
 if(p&&p.leg<2||p?.leg===2&&!v?.afterSeen)return 7000;
 if(v?.afterSeen||v?.extensionMin&&v.vectorAxis)return null;
 // An explicit NIGHT plan off its verified path retains the published
 // restriction until a safe, confirmed segment returns. Uncertain/day
 // routing after a previously observed initial leg similarly retains the
 // conservative floor until a distinct extended-axis observation.
 if(mode==='night'||mode==='conflict'||v?.wasBefore&&!v?.vectorAxis)return 7000;
 return null;
}
function hold(plan,end,user,clearedFt,state=null,now=Date.now()){
 if(!fresh(user,now)||!compatible(plan,end)||!Number.isFinite(clearedFt)||clearedFt<7000||Math.abs(user.ialt-clearedFt)>=650)return null;
 const p=corridor(plan,end,user),v=verifiedState(state,plan,end,user,now),mode=intent(plan);
 if(p?.leg===0)return null;
 const blocked=floor(plan,end,user,state,now)===7000;
 const high=Math.max(user.ialt,Number.isFinite(user.alt)?user.alt:user.ialt);
 const finalRoom=geo.nm(points[2],points[3]),need=(high-4000)/420+.8;
 // Anticipate uncertainty before getting close to the IF. This is an
 // advisory rejoin distance, not a heading or lower altitude clearance.
 const near=geo.nm(user,points[3])<=16;
 const early=blocked&&p?.leg===1&&p.remaining<=4&&(mode!=='night'||v?.nightAtIaf!==true||need>finalRoom-1.2)||
   p?.leg===2&&p.remaining<=need||blocked&&!p&&near;
 if(early){
  const minRejoin=Math.ceil(14+Math.max(2.5,(high-4000)/350+1));
  if(minRejoin<=45)return {code:'via-extension',ident:String(minRejoin)};
 }
 if(!blocked)return null;
 if(clearedFt===7000&&p?.leg===1&&mode==='night'&&v?.nightAtIaf===true)return {code:'night-plan',ident:'PG562'};
 return {code:'via-unconfirmed'};
}
module.exports={points,compatible,routeKey,corridor,intent,nightTime,observe,target,floor,hold};
