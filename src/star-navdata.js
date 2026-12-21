'use strict';
// MSFS 2024 SimConnect airport arrival records; separate optional request.
// https://docs.flightsimulator.com/msfs2024/flighting/programming-apis/simconnect/api-reference/facilities/simconnect_addtofacilitydefinition/
// Simulation altitude (metres), not certified AIRAC or operational FL/altimeter guidance.
const geo = require('./geo');
const R = require('./simbrief');
const legFields = ['OPEN APPROACH_LEG','TYPE','FIX_ICAO','FIX_LATITUDE','FIX_LONGITUDE','APPROACH_ALT_DESC','ALTITUDE1','ALTITUDE2','CLOSE APPROACH_LEG'];
const fields=['OPEN AIRPORT','N_ARRIVALS','OPEN ARRIVAL','NAME','IS_RNPAR','N_RUNWAY_TRANSITIONS','N_ENROUTE_TRANSITIONS','N_APPROACH_LEGS',
  'OPEN RUNWAY_TRANSITION','RUNWAY_NUMBER','RUNWAY_DESIGNATOR','N_APPROACH_LEGS',...legFields,'CLOSE RUNWAY_TRANSITION',
  'OPEN ENROUTE_TRANSITION','NAME','N_APPROACH_LEGS',...legFields,'CLOSE ENROUTE_TRANSITION',
  ...legFields,'CLOSE ARRIVAL','CLOSE AIRPORT'];
const id=s=>String(s||'').replace(/\0/g,'').trim().toUpperCase();
const countOk=n=>Number.isInteger(n)&&n>=0&&n<=250;
const idxOk=n=>Number.isInteger(n)&&n>=0&&n<250;
function put(map, parent, index, item) {
  if(!map.has(parent)) map.set(parent,new Map());
  const list=map.get(parent);
  if(!idxOk(index)||list.has(index))return false;
  list.set(index,item);
  return true;
}
function collect(d,p,rwyName) {
  const b=p.data;
  if(p.type===0) {
    if(d.expected!==undefined||b.remaining()!==4){d.invalid=true;return;}
    d.expected=b.readInt32();return;
  }
  if(p.isListItem!==true||!idxOk(p.itemIndex)){d.invalid=true;return;}
  if(p.type===11&&b.remaining()===24){
    const row={name:id(b.readString8()),rnp:b.readInt32()!==0,rw:b.readInt32(),en:b.readInt32(),count:b.readInt32(),index:p.itemIndex};
    if(d.arrivals.has(p.uniqueRequestId))d.invalid=true;
    else d.arrivals.set(p.uniqueRequestId,row);
  } else if(p.type===12&&b.remaining()===12) {
    const row={runway:rwyName(b.readInt32(),b.readInt32()),count:b.readInt32(),key:p.uniqueRequestId};
    if(!put(d.runways,p.parentUniqueRequestId,p.itemIndex,row))d.invalid=true;
  } else if(p.type===13&&b.remaining()===12) {
    const row={name:id(b.readString8()),count:b.readInt32(),key:p.uniqueRequestId};
    if(!put(d.enroute,p.parentUniqueRequestId,p.itemIndex,row))d.invalid=true;
  } else if(p.type===7&&b.remaining()===40) {
    const row={type:b.readInt32(),ident:id(b.readString8()),lat:b.readFloat64(),lon:b.readFloat64(),desc:b.readInt32(),metres:b.readFloat32(),metres2:b.readFloat32()};
    if(!put(d.legs,p.parentUniqueRequestId,p.itemIndex,row))d.invalid=true;
  } else d.invalid=true;
}
function init(){return {arrivals:new Map(),runways:new Map(),enroute:new Map(),legs:new Map()};}
function ordered(map,key,n){
  if(!countOk(n)) return null;
  const list=map.get(key)||new Map();
  if(list.size!==n)return null;
  const out=Array.from({length:n},(_,i)=>list.get(i));
  return out.every(Boolean)?out:null;
}
function complete(d){
  if(d.invalid||!countOk(d.expected)||d.expected!==d.arrivals.size)return null;
  const seen=new Set(),out=[];
  for(const [key,a] of d.arrivals) {
    if(seen.has(a.index))return null;
    seen.add(a.index);
    const common=ordered(d.legs,key,a.count),rt=ordered(d.runways,key,a.rw),et=ordered(d.enroute,key,a.en);
    if(!common||!rt||!et||!a.name||a.rnp)continue;
    const runways=rt.map(t=>({...t,legs:ordered(d.legs,t.key,t.count)}));
    const enroute=et.map(t=>({...t,legs:ordered(d.legs,t.key,t.count)}));
    if([...runways,...enroute].some(t=>!t.legs))continue;
    out.push({name:a.name,common,runways,enroute});
  }
  return out;
}
const finitePos=f=>f&&Number.isFinite(f.lat)&&Number.isFinite(f.lon)&&Math.abs(f.lat)<=90&&Math.abs(f.lon)<=180&&(f.lat!==0||f.lon!==0);
const validFix=f=>finitePos(f)&&/^[A-Z0-9]{2,5}$/.test(f.ident)&&[15,18,7].includes(f.type);
function feet(m){
  if(!Number.isFinite(m))return null;
  const v=m/.3048, rounded=Math.round(v/10)*10;
  return Math.abs(v-rounded)<=.3&&rounded>=0&&rounded<=45000?rounded:null;
}
function limits(l){
  if(l.desc===0)return {min:null,max:null};
  const a=feet(l.metres);
  if(a===null)return null;
  if(l.desc===1)return {min:a,max:a};
  if(l.desc===2)return {min:a,max:null};
  if(l.desc===3)return {min:null,max:a};
  if(l.desc===4){const b=feet(l.metres2);return b!==null&&b>=a?{min:a,max:b}:null;}
  return null;
}
function path(parts) {
  const out=[];
  for(const group of parts) {
    for(const l of group){
      const lim=limits(l);
      if(!validFix(l)||!lim)return null;
      const prev=out.at(-1),same=prev&&prev.ident===l.ident&&geo.nm(prev,l)<.05;
      if(same){
        // Some MSFS transition boundaries repeat a fix. Intersect the
        // explicitly coded windows rather than silently discarding either.
        const min=prev.min===null?lim.min:lim.min===null?prev.min:Math.max(prev.min,lim.min);
        const max=prev.max===null?lim.max:lim.max===null?prev.max:Math.min(prev.max,lim.max);
        if(min!==null&&max!==null&&min>max)return null;
        prev.min=min;prev.max=max;continue;
      }
      // A new IF after previous legs denotes a gap, not an implied leg.
      if(prev&&(l.type===15||geo.nm(prev,l)<.05||geo.nm(prev,l)>160))return null;
      out.push({...l,...lim});
    }
  }
  if(out.length<2||new Set(out.map(x=>x.ident)).size!==out.length)return null;
  // Do not command a level under a higher subsequent crossing minimum.
  let ceiling=Infinity;
  for(const l of out){
    if(l.min!==null&&l.min>ceiling)return null;
    if(l.max!==null)ceiling=Math.min(ceiling,l.max);
  }
  return out;
}
function match(plan,points,airport) {
  const star=R.procedure(plan?.star),rwy=R.runway(plan?.dest?.runway);
  if(!star||!rwy||airport?.icao!==plan.dest.icao||!Number.isFinite(airport.alt))return null;
  const candidates=(airport.navStars||[]).filter(s=>s.name===star);
  if(candidates.length!==1)return null;
  const row=candidates[0];
  const end=row.runways.filter(t=>R.runway(t.runway)===rwy);
  // No implicit runway compatibility, including a missing transition.
  if(end.length!==1)return null;
  const route=points.filter(p=>!['TOD','TOC'].includes(p.ident));
  const options=[];
  for(const start of row.enroute.length?row.enroute:[{legs:[]}]){
    const legs=path([start.legs,row.common,end[0].legs]);
    if(!legs)continue;
    const matches=route.flatMap((p,i)=>p.ident===legs[0].ident?[i]:[]);
    if(matches.length!==1)continue;
    const section=route.slice(matches[0],matches[0]+legs.length);
    if(section.length!==legs.length||!legs.every((l,j)=>section[j].ident===l.ident&&finitePos(section[j])&&geo.nm(section[j],l)<=.35))continue;
    const explicit=section.some(p=>p.sidstar&&R.procedure(p.via)===star);
    if(!explicit)continue;
    const matched=legs.flatMap((l,j)=>{
      if(l.min===null&&l.max===null)return [];
      if(Math.min(l.min??Infinity,l.max??Infinity)<airport.alt+800)return [{invalid:true}];
      return [{...section[j],min:l.min===null?null:l.min/100,max:l.max===null?null:l.max/100,
        exact:l.min!==null&&l.min===l.max,unit:'alt',source:'MSFS STAR '+star}];
    });
    if(matched.some(l=>l.invalid))continue;
    options.push({legs:section,restrictions:matched,signature:JSON.stringify(matched.map(x=>[x.ident,x.min,x.max,x.at]))});
  }
  if(!options.length||options.some(o=>o.signature!==options[0].signature))return null;
  return options[0];
}
module.exports={fields,init,collect,complete,match};
