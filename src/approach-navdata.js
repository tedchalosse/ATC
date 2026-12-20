'use strict';
// MSFS 2024 SimConnect facility definitions: final legs, no inferred altitude.
// https://docs.flightsimulator.com/msfs2024/flighting/programming-apis/simconnect/api-reference/facilities/simconnect_addtofacilitydefinition/
const geo=require('./geo');
const RW=require('./runways');
const fields=['OPEN AIRPORT','N_APPROACHES','OPEN APPROACH','TYPE','SUFFIX','RUNWAY_NUMBER','RUNWAY_DESIGNATOR','FAF_ICAO','N_FINAL_APPROACH_LEGS',
  'OPEN FINAL_APPROACH_LEG','FIX_ICAO','FIX_LATITUDE','FIX_LONGITUDE','APPROACH_ALT_DESC','ALTITUDE1','IS_IF','IS_FAF','CLOSE FINAL_APPROACH_LEG','CLOSE APPROACH','CLOSE AIRPORT'];
// Correlation by parent ID, never by order of delivery.
const clean=s=>String(s||'').replace(/\0/g,'').trim().toUpperCase();
const variant=n=>n===0||n===32?'':n>=65&&n<=90?String.fromCharCode(n):null;
function consume(data,d,rwyName) {
  const b=d.data;
  if(d.type===0){ data.expected=b.readInt32(); } else if(d.type===5){
    const type=b.readInt32(),suffix=variant(b.readInt32()),runway=rwyName(b.readInt32(),b.readInt32()),faf=clean(b.readString8()),count=b.readInt32();
    if(data.approaches.has(d.uniqueRequestId)) { data.invalid=true; return; }
    data.approaches.set(d.uniqueRequestId,{type,suffix,runway,faf,count});
  } else if(d.type===8){
    const leg={ident:clean(b.readString8()),lat:b.readFloat64(),lon:b.readFloat64(),desc:b.readInt32(),metres:b.readFloat32(),isIF:b.readInt32()===1,isFAF:b.readInt32()===1,index:d.itemIndex};
    if(!data.legs.has(d.parentUniqueRequestId)) data.legs.set(d.parentUniqueRequestId,[]);
    data.legs.get(d.parentUniqueRequestId).push(leg);
  }
}
function complete(data){
  if(data.invalid||!Number.isInteger(data.expected)||data.expected<0||data.expected!==data.approaches.size)return [];
  return [...data.approaches].map(([id,a])=>({...a,legs:(data.legs.get(id)||[]).sort((a,b)=>a.index-b.index)}));
}
function plannedVariant(raw,runway) {
  const s=clean(raw).replace(/[\s_-]/g,'');
  if(!s)return undefined;
  const m=s.match(/^(?:ILS|I)([A-Z]?)(?:RWY)?(\d{2}[LRC]?)([A-Z]?)$/);
  if(!m||m[2]!==runway||m[1]&&m[3])return null;
  return m[1]||m[3];
}
function profile(airport,runway,rawApproach) {
  if(!airport||!Number.isFinite(airport.alt))return null;
  const selected=plannedVariant(rawApproach,runway);
  if(selected===null)return null;
  const options=(airport.navApproaches||[]).filter(a=>a.type===4&&a.runway===runway&&a.suffix!==null&&(selected===undefined||a.suffix===selected));
  if(options.length!==1)return null;
  const p=options[0], e=RW.ends(airport.runways).find(r=>r.name===runway);
  if(!e||!p.faf||p.count<2||p.count>80||p.legs.length!==p.count||!p.legs.every((l,i)=>l.index===i))return null;
  const fafs=p.legs.filter(l=>l.isFAF&&l.ident===p.faf);
  if(fafs.length!==1)return null;
  const faf=fafs[0];
  const anchor=p.legs.filter(l=>l.index<faf.index&&l.isIF);
  if(anchor.length>1||(!anchor.length&&faf.index!==0))return null;
  const fix=anchor[0]||faf;
  // Use only an explicitly exact IF (or first-leg FAF) altitude, not a waypoint's elevation or
  // a computed SimBrief altitude. Require a coherent straight final to the FAF.
  if(fix.desc!==1||!Number.isFinite(fix.metres))return null;
  const ftRaw=fix.metres*3.280839895, ft=Math.round(ftRaw/10)*10;
  if(Math.abs(ftRaw-ft)>0.3||ft<airport.alt+800||ft>airport.alt+6500||ft>17000)return null;
  const straight=l=>{
    if(![l.lat,l.lon].every(Number.isFinite)||(!l.lat&&!l.lon)||Math.abs(l.lat)>90||Math.abs(l.lon)>180)return null;
    const pos=RW.project(e,l);
    return {ahead:-pos.along/geo.M_PER_NM,cross:Math.abs(pos.cross)/geo.M_PER_NM};
  };
  const f=straight(fix), g=straight(faf);
  if(!f||!g||f.cross>0.5||g.cross>0.5||g.ahead<3||g.ahead>22||
     (fix!==faf&&(f.ahead<7||f.ahead>22||g.ahead>=f.ahead-0.5)))return null;
  // Do not skip any higher restriction on the intermediate/final segment.
  for(const l of p.legs.slice(fix.index+1,faf.index+1)){
    const pos=straight(l);
    if(!pos||pos.cross>0.5||pos.ahead>f.ahead||pos.ahead<g.ahead-0.1)return null;
    if([1,2,4].includes(l.desc)&&(!Number.isFinite(l.metres)||l.metres*3.280839895>ft+5))return null;
  }
  return {ft,...(fix!==faf?{ifNm:f.ahead}:{}),fafNm:g.ahead,variant:p.suffix,source:'MSFS-navdata',fix:fix.ident};
}
module.exports={fields,consume,complete,profile,plannedVariant};
