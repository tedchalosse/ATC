'use strict';
// MSFS 2024 SimConnect read-only missed approach facilities. No route synthesis.
// https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/api-reference/facilities/simconnect_addtofacilitydefinition/
// Narrow corroboration, not an embedded chart database. No live cycle asserted.
const geo=require('./geo');
const fields=['OPEN AIRPORT','N_APPROACHES','OPEN APPROACH','TYPE','SUFFIX','RUNWAY_NUMBER','RUNWAY_DESIGNATOR','MISSED_ALTITUDE','IS_RNPAR_MISSED','N_MISSED_APPROACH_LEGS',
  'OPEN MISSED_APPROACH_LEG','TYPE','FIX_ICAO','FIX_REGION','FIX_TYPE','FIX_LATITUDE','FIX_LONGITUDE','ORIGIN_ICAO','ORIGIN_REGION','ORIGIN_TYPE','ORIGIN_LATITUDE','ORIGIN_LONGITUDE','COURSE','TRUE_DEGREE','TURN_DIRECTION','THETA','RHO','DISTANCE_MINUTE','ROUTE_DISTANCE','APPROACH_ALT_DESC','ALTITUDE1','ALTITUDE2','APPROACH_SPEED_DESC','SPEED_LIMIT','CLOSE MISSED_APPROACH_LEG','CLOSE APPROACH','CLOSE AIRPORT'];
const id=s=>String(s||'').replace(/\0/g,'').trim().toUpperCase();
const count=n=>Number.isInteger(n)&&n>=0&&n<=250;
const idx=n=>Number.isInteger(n)&&n>=0&&n<250;
const finitePos=p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&Math.abs(p.lat)<=90&&Math.abs(p.lon)<=180&&(p.lat!==0||p.lon!==0);
const valid=(n,min,max)=>Number.isFinite(n)&&n>=min&&n<=max;
const flag=n=>n===0||n===1;
function init(){return {approaches:new Map(),legs:new Map()};}
function collect(d,p,rwyName){
  const b=p.data;
  if(p.type===0){if(d.expected!==undefined||b.remaining()!==4){d.invalid=true;return;}d.expected=b.readInt32();return;}
  if(p.isListItem!==true||!idx(p.itemIndex)){d.invalid=true;return;}
  if(p.type===5&&b.remaining()===28){
    const type=b.readInt32(),suffix=b.readInt32(),runway=rwyName(b.readInt32(),b.readInt32()),initialFt=b.readFloat32(),rnp=b.readInt32(),n=b.readInt32();
    if(d.approaches.has(p.uniqueRequestId)||!count(n)||!flag(rnp)){d.invalid=true;return;}
    d.approaches.set(p.uniqueRequestId,{index:p.itemIndex,type,suffix:suffix===0||suffix===32?'':suffix>=65&&suffix<=90?String.fromCharCode(suffix):null,runway,initialFt,rnp,n});
  }else if(p.type===9&&b.remaining()===124){
    const type=b.readInt32(),fix=id(b.readString8()),fixRegion=id(b.readString8()),fixType=b.readInt32(),lat=b.readFloat64(),lon=b.readFloat64();
    const origin=id(b.readString8()),region=id(b.readString8()),originType=b.readInt32(),originLat=b.readFloat64(),originLon=b.readFloat64();
    const course=b.readFloat32(),trueDegree=b.readInt32(),turn=b.readInt32(),theta=b.readFloat32(),rho=b.readFloat32(),minutes=b.readInt32(),distance=b.readFloat32(),desc=b.readInt32(),m=b.readFloat32(),m2=b.readFloat32(),speedDesc=b.readInt32(),speed=b.readFloat32();
    if(!d.legs.has(p.parentUniqueRequestId))d.legs.set(p.parentUniqueRequestId,new Map());
    const rows=d.legs.get(p.parentUniqueRequestId);
    if(rows.has(p.itemIndex)){d.invalid=true;return;}
    rows.set(p.itemIndex,{type,fix,fixRegion,fixType,lat,lon,origin,region,originType,originLat,originLon,course,trueDegree,turn,theta,rho,minutes,distance,desc,m,m2,speedDesc,speed});
  }else d.invalid=true;
}
function complete(d){
  if(d.invalid||!count(d.expected)||d.expected!==d.approaches.size||[...d.legs.keys()].some(k=>!d.approaches.has(k)))return null;
  const seen=new Set(),rows=[];
  for(const [key,a] of d.approaches){
    if(seen.has(a.index)||a.index>=d.expected)return null;
    seen.add(a.index);
    const legs=d.legs.get(key)||new Map();
    if(legs.size!==a.n)return null;
    const ordered=Array.from({length:a.n},(_,i)=>legs.get(i));
    if(!ordered.every(Boolean))return null;
    rows.push({...a,legs:ordered});
  }
  return rows;
}
function selection(raw,rwy){
  const s=id(raw).replace(/[\s_-]/g,'');
  const m=s.match(/^(ILS|LOC|I|L)([A-Z]?)(?:RWY)?(\d{2}[LRC]?)([A-Z]?)$/);
  if(!m||m[3]!==rwy||Boolean(m[2])===Boolean(m[4]))return null;
  return {type:['ILS','I'].includes(m[1])?4:5,runway:rwy,suffix:m[2]||m[4]};
}
const label=p=>(p.type===4?'ILS':'LOC')+' '+p.suffix+' '+p.runway;
const key=p=>p&&[p.type,p.runway,p.suffix].join('/');
const source='Avinor AD 2 ENGM 5-41 (14 MAY 2026), AIP 26 NOV 2026';
const sourceUrl='https://aim-prod.avinor.no/no/AIP/View/Index/156/2026-11-26-AIRAC/graphics/623566.pdf';
// AIP Y19R initial climb 5000ft and terminal BAVAD. Corroboration checks
// local coded course-to-DME legs; no geometry inferred for DME/turns.
// Deliberately rejects unsupported encodings, true-course variants and holds.
function profile(airport,plan,rwy,explicit=null){
  const raw=plan?.dest?.approach,planned=selection(raw,rwy);
  // A missing or generic OFP is not a confirmation. It may offer the
  // pilot a precise FMC report; any explicit variant conflict is rejected.
  const generic=id(raw).replace(/[\s_-]/g,'').match(/^(ILS|LOC|I|L)(?:RWY)?(\d{2}[LRC]?)$/);
  let picked=planned;
  if(explicit){
    const type=explicit==='4/19R/Y'?4:explicit==='5/19R/Y'?5:null;
    if(!type||planned&&key(planned)!==explicit||
      raw&&!planned&&(!generic||generic[2]!==rwy||(['ILS','I'].includes(generic[1])?4:5)!==type))return null;
    picked={type,runway:rwy,suffix:'Y'};
  }
  if(airport?.icao!=='ENGM'||plan?.dest?.icao!=='ENGM'||rwy!=='19R'||picked?.suffix!=='Y')return null;
  const data=airport.navMissed;
  if(!data||data.source!=='MSFS-navdata'||!Number.isFinite(data.at)||!Array.isArray(data.rows))return null;
  const candidates=data.rows.filter(a=>key(a)===key(picked));
  if(candidates.length!==1)return null;
  const a=candidates[0],ls=a.legs;
  if(a.rnp!==0||a.initialFt!==5000||!Array.isArray(ls)||ls.length!==a.n||ls.length!==3)return null;
  const [first,second,last]=ls;
  const all=ls.every(l=>[3,7,18].includes(l.type)&&flag(l.trueDegree)&&flag(l.minutes)&&valid(l.turn,0,3)&&Number.isInteger(l.turn)&&
    valid(l.desc,0,2)&&Number.isInteger(l.desc)&&(!l.desc||Math.abs(l.m/0.3048-a.initialFt)<1)&&valid(l.speedDesc,0,3)&&Number.isInteger(l.speedDesc)&&(!l.speedDesc||valid(l.speed,80,400)));
  const cd=(l,course,nm,turn)=>l.type===3&&l.origin==='GSW'&&finitePos({lat:l.originLat,lon:l.originLon})&&
    l.trueDegree===0&&Math.abs(l.course-course)<=0.25&&l.minutes===0&&Math.abs(l.distance/1852-nm)<=0.05&&l.turn===turn;
  if(!all||!cd(first,192,2.5,0)||!cd(second,223,20,2)||![7,18].includes(last.type)||last.turn!==2||last.fix!=='BAVAD'||
    !finitePos(last)||geo.nm(last,{lat:60.46611111111111,lon:11.084444444444445})>.1)return null;
  if(geo.nm({lat:first.originLat,lon:first.originLon},{lat:second.originLat,lon:second.originLon})>.05)return null;
  return {identity:key(picked),label:label(picked),initialFt:a.initialFt,terminal:{ident:last.fix,lat:last.lat,lon:last.lon},source,sourceUrl,cycle:'MSFS cycle unknown',dataAt:data.at};
}
function profiles(airport,plan,rwy){return ['4/19R/Y','5/19R/Y'].map(k=>profile(airport,plan,rwy,k)).filter(Boolean);}
module.exports={fields,init,collect,complete,selection,key,label,profile,profiles};
