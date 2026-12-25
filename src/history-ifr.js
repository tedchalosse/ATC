'use strict';
// A same-record pair of observed historical endpoints is not a real IFR clearance.
// Only a matching IFR plan created locally for the native MSFS aircraft can support
// the simulated, abbreviated clearance. No SID, altitude, squawk or real route is inferred.
const DAY=86400000;
const icao=v=>typeof v==='string'&&/^[A-Z]{4}$/.test(v);
const callsign=v=>typeof v==='string'&&/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(v);
const hex=v=>typeof v==='string'&&/^[0-9a-f]{6}$/.test(v);
const type=v=>typeof v==='string'&&/^[A-Z0-9]{2,4}$/.test(v);
const validDate=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(Date.parse(d+'T00:00:00Z')).toISOString().slice(0,10)===d;
function valid(e){
  if(e?.source!=='adsb-history-endpoints'||!icao(e.from)||!icao(e.to)||e.from===e.to||!callsign(e.callsign)||!hex(e.hex)||!type(e.type)||!validDate(e.date)||
    !Number.isSafeInteger(e.eventAt)||!Number.isSafeInteger(e.arrivalAt)||e.arrivalAt<=e.eventAt||e.arrivalAt-e.eventAt>DAY)return false;
  const base=Date.parse(e.date+'T00:00:00Z');
  return e.eventAt>=base&&e.eventAt<base+DAY;
}
function observedDeparture(row,f){
  const from=row?.from,to=row?.to;
  if(f.role!=='dep'||from?.airport!==f.airport||!['ground','low'].includes(from?.seen)||!['ground','low'].includes(to?.seen)||
    !Number.isFinite(from?.time)||from.time*1000!==f.eventAt||!Number.isFinite(to?.time))return null;
  const e={source:'adsb-history-endpoints',callsign:f.callsign,hex:f.hex,type:f.type,date:f.date,eventAt:f.eventAt,arrivalAt:to.time*1000,from:f.from,to:f.to};
  return valid(e)?e:null;
}
function same(a,b){
  return valid(a)&&valid(b)&&['source','callsign','hex','type','date','eventAt','arrivalAt','from','to'].every(k=>a[k]===b[k]);
}
function boundToFlight(f,e=f?.historyDeparture){
  return valid(e)&&f?.role==='dep'&&f.callsign===e.callsign&&f.hex===e.hex&&f.type===e.type&&f.date===e.date&&f.eventAt===e.eventAt&&f.airport===e.from&&f.from===e.from&&f.to===e.to;
}
function nativePlan(f,p){
  const e=f?.historyDeparture;
  if(!boundToFlight(f,e)||f.fromA?.icao!==e.from||f.toA?.icao!==e.to||!p?.path||typeof p.xml!=='string')return null;
  if(!p.xml.includes('<FPType>IFR</FPType>')||!p.xml.includes('<DepartureID>'+e.from+'</DepartureID>')||!p.xml.includes('<DestinationID>'+e.to+'</DestinationID>'))return null;
  return {source:'lat-msfs-native-ifr-plan',departure:{...e},rules:'IFR'};
}
function contactDeparture(a,apt,now){
  const e=a?.historyDeparture;
  if(!valid(e)||a.source!=='adsb-history'||a.historical!==true||a.airport!==apt?.icao||a.airport!==e.from||a.callsign!==e.callsign||a.type!==e.type||
    (a.nativeHistory?a.hex:a.historyHex)!==e.hex||a.referenceDate!==e.date||a.referenceAt!==e.eventAt||!Number.isInteger(a.objectId)||a.objectId<=0||
    a.onGround!==true||!Number.isFinite(a.gs)||a.gs<0||a.gs>2||!Number.isFinite(a.seenAt)||now-a.seenAt<0||now-a.seenAt>5000)return null;
  // Only a confirmed stationary departure at its stand. Never replay a
  // clearance during/after pushback, taxi, arrival or retained parking.
  if(a.nativeHistory===true){
    if(a.nativeStage!=='parking'||a.nativeOutbound||a.from!==e.from||a.to!==e.to)return null;
  }else if(a.nativeHistory||a.retained||a.motion||a.departureAt!==e.eventAt||a.historyReadyAtStand!==true)return null;
  return e;
}
function hasNativePlan(a,e){
  const plan=a?.historyIfrPlan;
  return !!e&&a.nativeHistory===true&&plan?.source==='lat-msfs-native-ifr-plan'&&plan.rules==='IFR'&&same(plan.departure,e);
}
module.exports={observedDeparture,valid,same,boundToFlight,nativePlan,contactDeparture,hasNativePlan};
