'use strict';
// Manual, opt-in AeroDataBox FIDS diagnostic only. This module never injects
// aircraft, supplies observations, or creates a flight plan. No raw-data disk
// storage. Only short-lived, minimized results are returned to this PC.
const HOST='aerodatabox.p.rapidapi.com';
const DAILY=4,TTL=15*60*1000,GAP=90*1000,MAX=10*1024*1024;
const keyValid=k=>typeof k==='string'&&/^[A-Za-z0-9._~+\/=-]{8,256}$/.test(k);
const airportCode=c=>typeof c==='string'&&/^[A-Z]{4}$/.test(c);
const simple=(v,re)=>typeof v==='string'&&re.test(v.trim().toUpperCase())?v.trim().toUpperCase():null;
const CODES=new Set('A318 A319 A320 A321 A19N A20N A21N A332 A333 A338 A339 A359 A35K A388 B736 B737 B738 B739 B38M B39M B37M B3XM B744 B748 B752 B753 B762 B763 B764 B772 B773 B77W B77L B77F B788 B789 B78X BCS1 BCS3 E170 E175 E190 E195 E290 E295 CRJ2 CRJ7 CRJ9 CRJX AT72 AT75 AT76 DH8D MD11'.split(' '));
function aircraftType(text){
 if(typeof text!=='string')return null;
 const s=text.toUpperCase().trim().replace(/\s+/g,' ');
 if(CODES.has(s))return s;
 // Match explicit variants only; generic families and ambiguous model names
 // are not mapped by guesswork. The installed-model check is separate.
 const map=[
  [/^(?:AIRBUS )?A220[- ]100$/,'BCS1'],[/^(?:AIRBUS )?A220[- ]300$/,'BCS3'],
  [/^(?:AIRBUS )?A319(?:[- ](?:100|1\d\d))?$/,'A319'],[/^(?:AIRBUS )?A320(?:[- ](?:200|2\d\d))?$/,'A320'],[/^(?:AIRBUS )?A321(?:[- ](?:100|200|[12]\d\d))?$/,'A321'],
  [/^(?:AIRBUS )?A319(?: |-)?NEO$/,'A19N'],[/^(?:AIRBUS )?A320(?: |-)?NEO$/,'A20N'],[/^(?:AIRBUS )?A321(?: |-)?NEO$/,'A21N'],
  [/^(?:AIRBUS )?A330[- ]2\d\d$/,'A332'],[/^(?:AIRBUS )?A330[- ]3\d\d$/,'A333'],[/^(?:AIRBUS )?A330[- ]8\d\d(?:NEO)?$/,'A338'],[/^(?:AIRBUS )?A330[- ]9\d\d(?:NEO)?$/,'A339'],
  [/^(?:AIRBUS )?A350[- ]900$/,'A359'],[/^(?:AIRBUS )?A350[- ]1000$/,'A35K'],[/^(?:AIRBUS )?A380[- ]800$/,'A388'],
  [/^(?:BOEING )?737[- ]600$/,'B736'],[/^(?:BOEING )?737[- ]700$/,'B737'],[/^(?:BOEING )?737[- ]800$/,'B738'],[/^(?:BOEING )?737[- ]900(?:ER)?$/,'B739'],
  [/^(?:BOEING )?737 MAX 8$/,'B38M'],[/^(?:BOEING )?737 MAX 9$/,'B39M'],
  [/^(?:BOEING )?777[- ]200ER$/,'B772'],[/^(?:BOEING )?777[- ]200LR$/,'B77L'],[/^(?:BOEING )?777[- ]300ER$/,'B77W'],[/^(?:BOEING )?777[- ]F$/,'B77F'],
  [/^(?:BOEING )?787[- ]8$/,'B788'],[/^(?:BOEING )?787[- ]9$/,'B789'],[/^(?:BOEING )?787[- ]10$/,'B78X'],
  [/^(?:EMBRAER )?E?170$/,'E170'],[/^(?:EMBRAER )?E?175$/,'E175'],[/^(?:EMBRAER )?E?190$/,'E190'],[/^(?:EMBRAER )?E?195$/,'E195'],
  [/^(?:EMBRAER )?E190-E2$/,'E290'],[/^(?:EMBRAER )?E195-E2$/,'E295'],[/^(?:ATR[- ]?)72[- ]600$/,'AT76'],[/^(?:ATR[- ]?)72[- ]500$/,'AT75'],
  [/^(?:BOMBARDIER )?CRJ[- ]900$/,'CRJ9'],[/^(?:BOMBARDIER )?CRJ[- ]700$/,'CRJ7'],[/^(?:DE HAVILLAND CANADA |BOMBARDIER )?DASH 8[- ]Q?400$/,'DH8D']
 ];
 return map.find(([re])=>re.test(s))?.[1]||null;
}
function utc(v){
 if(typeof v!=='string')return null;
 const s=v.trim().replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/,'$1T$2').replace(/ (Z|[+-]\d\d:\d\d)$/,'$1');
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]00:00)$/.test(s))return null;
 const at=Date.parse(s);return Number.isFinite(at)?at:null;
}
const ACTIVE=new Set(['Expected','EnRoute','CheckIn','Boarding','GateClosed','Departed','Delayed','Approaching','Arrived']);
function summarize(body,icao,now,model=()=>false){
 if(!body||(!Array.isArray(body.departures)&&!Array.isArray(body.arrivals)))throw Error('format');
 const counts={departures:0,arrivals:0,operators:0,codeshared:0,unknownCodeshare:0,cancelled:0,unknownStatus:0,modelReported:0,knownType:0,callsign:0,liveQuality:0,duplicates:0,eligible:0,installed:0,near:0};
 const chosen=new Map(),ambiguous=new Set();
 for(const [role,list] of [['dep',body.departures||[]],['arr',body.arrivals||[]]]){
  if(!Array.isArray(list)||list.length>10000)throw Error('format');
  counts[role==='dep'?'departures':'arrivals']=list.length;
  for(const f of list){
   if(!f||typeof f!=='object')continue;
   const move=role==='dep'?f.departure:f.arrival,opposite=role==='dep'?f.arrival:f.departure;
   if(f.codeshareStatus==='IsOperator')counts.operators++;
   else if(f.codeshareStatus==='IsCodeshared')counts.codeshared++;
   else counts.unknownCodeshare++;
   if(typeof f.aircraft?.model==='string'&&f.aircraft.model.trim())counts.modelReported++;
   const type=aircraftType(f.aircraft?.model),cs=simple(f.callSign,/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/);
   if(type)counts.knownType++;if(cs)counts.callsign++;
   if(Array.isArray(move?.quality)&&move.quality.includes('Live'))counts.liveQuality++;
   if(['Canceled','Cancelled','Diverted','CanceledUncertain'].includes(f.status)){counts.cancelled++;continue;}
   if(!ACTIVE.has(f.status)){counts.unknownStatus++;continue;}
   // Unknown operator/actual identity never becomes an injection candidate.
   // FIDS flight number does not create an ATC callsign.
   if(f.codeshareStatus!=='IsOperator')continue;
   const here=move?.airport==null?icao:simple(move?.airport?.icao,/^[A-Z]{4}$/),other=simple(opposite?.airport?.icao,/^[A-Z]{4}$/);
   const airline=simple(f.airline?.icao,/^[A-Z]{3}$/),time=utc(move?.scheduledTime?.utc),revised=utc(move?.revisedTime?.utc);
   // FIDS omits the queried airport on that side. The fixed, authenticated
   // endpoint supplies it, but a conflicting explicit airport is rejected.
   const inWindow=t=>t!==null&&t>=now-2*3600000&&t<=now+10*3600000;
   if(here!==icao||!other||other===icao||time===null||!inWindow(time)&&!inWindow(revised))continue;
   const number=simple(f.number?.replace(/\s+/g,''),/^[A-Z0-9]{2,3}[0-9]{1,5}[A-Z]?$/);
   if(!number)continue;
   const id=role+'|'+number+'|'+here+'|'+other+'|'+time;
   const r={role,number,airport:icao,other,time,revised,status:f.status,type,cs,airline,modeS:simple(f.aircraft?.modeS,/^[0-9A-F]{6}$/)};
   if(chosen.has(id)){
    counts.duplicates++;
    const old=chosen.get(id);
    if(['cs','type','airline','modeS'].some(k=>old[k]&&r[k]&&old[k]!==r[k]))ambiguous.add(id);
    else if(!old.cs&&r.cs)chosen.set(id,r);
    continue;
   }
   chosen.set(id,r);
  }
 }
 const unique=[...chosen].filter(([id])=>!ambiguous.has(id)).map(([,r])=>r);
 // Duplicate communications identifiers at overlapping times cannot be
 // treated as independent traffic. No synthetic hex or callsign is generated.
 const collisions=new Set(),groups=new Map();
 for(const r of unique)for(const id of [r.cs&&'cs:'+r.cs,r.modeS&&'hex:'+r.modeS].filter(Boolean)){
  const k=r.role+'|'+id;if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r);
 }
 for(const items of groups.values()){
  items.sort((a,b)=>a.time-b.time);
  for(let i=1;i<items.length;i++)if(items[i].time-items[i-1].time<2*3600000){collisions.add(items[i]);collisions.add(items[i-1]);}
 }
 const preview=unique.filter(r=>!collisions.has(r)).sort((a,b)=>Math.abs((a.revised??a.time)-now)-Math.abs((b.revised??b.time)-now));
 counts.duplicates+=collisions.size;
 // This is a feasibility count, NOT a permission to inject: no position,
 // runway geometry or actual movement confirmation is provided by FIDS.
 for(const r of preview){
  if(!r.type||!r.cs||!r.airline||r.cs.slice(0,3)!==r.airline)continue;
  counts.eligible++;
  if(model(r))counts.installed++;
  if(Math.abs((r.revised??r.time)-now)<=60*60*1000)counts.near++;
 }
 return {counts,rows:preview.slice(0,12).map(({modeS,airline,...r})=>r),airport:icao,requestedAt:now,expiresAt:now+TTL,source:'AeroDataBox FIDS · horaires déclarés, pas de positions'};
}
async function boundedJSON(res){
 if(!res.body?.getReader)throw Error('format');
 const length=Number(res.headers.get('content-length'));if(length>MAX)throw Error('size');
 const reader=res.body.getReader(),chunks=[];let total=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>MAX){await reader.cancel();throw Error('size');}chunks.push(Buffer.from(value));}}
 finally{reader.releaseLock();}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
class AeroDataBox{
 constructor({enabled=()=>false,key=()=>'',reserve=()=>false,model=()=>false,clock=Date.now,fetcher=globalThis.fetch}={}){Object.assign(this,{enabled,key,reserve,model,clock,fetcher});this.cache=null;this.expiry=null;this.inflight=false;this.next=0;this.epoch=0;}
 reset(){clearTimeout(this.expiry);this.cache=null;this.epoch++;}
 remember(v){clearTimeout(this.expiry);this.cache=v;this.expiry=setTimeout(()=>{if(this.cache===v)this.cache=null;},Math.max(0,v.expiresAt-this.clock()));this.expiry.unref?.();return v;}
 async test(icao){
  const at=this.clock(),epoch=this.epoch;
  if(!this.enabled())return {status:'disabled'};
  const key=this.key();if(!keyValid(key))return {status:'key-required'};
  if(!airportCode(icao))return {status:'airport'};
  if(this.inflight)return {status:'busy'};
  if(this.cache?.airport===icao&&at<this.cache.expiresAt)return {status:'ok',cached:true,...this.cache};
  if(at<this.next)return {status:'cooldown',retryAt:this.next};
  // Durable quota is reserved BEFORE HTTP; a failed/ambiguous transfer can
  // still be billed by the marketplace. No retries, no background polling.
  if(!this.reserve(at))return {status:'budget'};
  this.inflight=true;this.next=at+GAP;
  try{
   const url=new URL('https://'+HOST+'/flights/airports/icao/'+icao);
   Object.entries({offsetMinutes:'-120',durationMinutes:'720',direction:'Both',withLeg:'true',withCancelled:'false',withCodeshared:'false',withCargo:'true',withPrivate:'false',withLocation:'false'}).forEach(([k,v])=>url.searchParams.set(k,v));
   const res=await this.fetcher(url.toString(),{headers:{'X-RapidAPI-Key':key,'X-RapidAPI-Host':HOST,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15000)});
   if(res.status===429){
    const raw=res.headers.get('retry-after');const sec=raw&&/^\d+$/.test(raw)?Number(raw)*1000:Date.parse(raw||'')-at;
    this.next=Math.max(this.next,at+(Number.isFinite(sec)?Math.max(GAP,sec):GAP));return {status:'rate-limited',retryAt:this.next};
   }
   if([401,403].includes(res.status))return {status:'key-refused'};
   if(res.status===204){if(epoch!==this.epoch||!this.enabled()||this.key()!==key)return {status:'disabled'};return {status:'ok',cached:false,...this.remember(summarize({departures:[],arrivals:[]},icao,at,this.model))};}
   if(!res.ok)return {status:'unavailable'};
   const body=await boundedJSON(res);
   if(epoch!==this.epoch||!this.enabled()||this.key()!==key)return {status:'disabled'};
   return {status:'ok',cached:false,...this.remember(summarize(body,icao,at,this.model))};
  }catch{return {status:'unavailable'};}finally{this.inflight=false;}
 }
}
module.exports={AeroDataBox,summarize,aircraftType,keyValid,DAILY};
