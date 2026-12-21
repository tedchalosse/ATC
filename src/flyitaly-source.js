'use strict';
// Optional, user-supplied key. Civil flight simulation only, not real aviation.
// https://flyitalyadsb.com/data/api/docs/endpoints/ — CC BY-SA 4.0
const HOST='https://api.flyitalyadsb.com/v2';
const DATE=/^\d{4}-\d{2}-\d{2}$/;
const DAY=86400000;
const validDate=d=>typeof d==='string'&&DATE.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(Date.parse(d+'T00:00:00Z')).toISOString().slice(0,10)===d;
function referenceDay(now=Date.now()){return new Date(Math.floor(now/DAY)*DAY-7*DAY).toISOString().slice(0,10);}
async function bodyJSON(r,limit=4*1024*1024){
 if(!r.body?.getReader)throw Error('response');
 if(Number(r.headers.get('content-length'))>limit)throw Error('size');
 const reader=r.body.getReader(),chunks=[];let n=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>limit){await reader.cancel();throw Error('size');}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
class FlyItalySource {
 constructor({key=()=>'',fetcher=globalThis.fetch,now=Date.now}={}){Object.assign(this,{key,fetcher,now});this.cache=new Map();this.next=0;this.blockedUntil=0;this.revision=0;}
 hasKey(){return !!this.key();}
 reset(){this.revision++;this.cache.clear();this.next=0;this.blockedUntil=0;}
 async get(path){
  const key=this.key(),now=this.now(),revision=this.revision;if(typeof key!=='string'||!key.trim())return {status:'key-required'};
  if(now<this.blockedUntil)return {status:'rate-limited'};
  // Combined budget is tiny relative to the free plan, and honors Retry-After.
  if(now<this.next)return {status:'cooldown'};this.next=now+1200;
  try{
   const r=await this.fetcher(HOST+path,{headers:{'X-Api-Key':key,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(6000)});
   if(revision!==this.revision)return {status:'unavailable'};
   if(r.status===429){const wait=Number(r.headers.get('retry-after'));this.blockedUntil=this.now()+Math.max(60000,Number.isFinite(wait)&&wait>0?wait*1000:300000);return {status:'rate-limited'};}
   if(r.status===401||r.status===403){this.blockedUntil=this.now()+60000;return {status:'key-refused'};}
   if(!r.ok)return {status:'unavailable'};
   const payload=await bodyJSON(r);return revision===this.revision?{status:'ok',payload}:{status:'unavailable'};
  }catch{return {status:'unavailable'};}
 }
 async history(icao,date=referenceDay(this.now())){
  if(!/^[A-Z0-9]{4}$/.test(icao)||!validDate(date))return {status:'unavailable',flights:[]};
  const key=icao+'/'+date, old=this.cache.get(key),now=this.now();
  if(old&&now-old.at<30*60000)return old.value;

  // Respect key's rate limit and avoid concurrent calls. No auto retries.
  const dep=await this.get('/flights/airport/'+icao+'?type=departures&date='+date);
  if(dep.status!=='ok')return {...dep,flights:[]};
  // Separate requests across traffic engine cycles; hold valid results until next poll.
  if(!Array.isArray(dep.payload?.flights))return {status:'unavailable',flights:[]};
  const partial={status:'ok',flights:dep.payload.flights,date};
  this.cache.set(key,{at:now,value:partial});
  // Request arrivals on the subsequent cycle, not while a network call is active.
  return partial;
 }
 async arrivals(icao,date=referenceDay(this.now())){
  if(!/^[A-Z0-9]{4}$/.test(icao)||!validDate(date))return {status:'unavailable',flights:[]};
  const key=icao+'/'+date+'/arr',old=this.cache.get(key),now=this.now();if(old&&now-old.at<30*60000)return old.value;
  const r=await this.get('/flights/airport/'+icao+'?type=arrivals&date='+date);
  if(r.status!=='ok')return {...r,flights:[]};
  if(!Array.isArray(r.payload?.flights))return {status:'unavailable',flights:[]};
  const value={status:'ok',flights:r.payload.flights,date};this.cache.set(key,{at:now,value});return value;
 }
 // Live ground observations only; same provider may have different coverage.
 async ground(airport){
  if(!/^[A-Z0-9]{4}$/.test(airport?.icao||'')||!Number.isFinite(airport.lat)||!Number.isFinite(airport.lon))return {status:'unavailable',aircraft:[]};
  const r=await this.get('/lat/'+airport.lat.toFixed(5)+'/lon/'+airport.lon.toFixed(5)+'/dist/10');
  if(r.status!=='ok')return {...r,aircraft:[]};
  const p=r.payload,now=this.now(),stamp=Number(p?.now),at=stamp<1e11?stamp*1000:stamp;
  if(!Array.isArray(p?.ac)||p.ac.length>4096||!Number.isFinite(at)||at<now-17000||at>now+3000)return {status:'unavailable',aircraft:[]};
  const presentHex=[],aircraft=[];
  for(const a of p.ac){
   if(!/^[0-9a-f]{6}$/i.test(a?.hex||''))continue;
   presentHex.push(a.hex.toLowerCase());
   if((Number(a.dbFlags)&13)!==0||a.alt_baro!=='ground'||!Number.isFinite(a.lat)||!Number.isFinite(a.lon)||!Number.isFinite(a.seen_pos))continue;
   aircraft.push({hex:a.hex.toLowerCase(),flight:String(a.flight||'').trim().toUpperCase(),t:String(a.t||'').trim().toUpperCase(),alt_baro:'ground',lat:a.lat,lon:a.lon,gs:a.gs,track:a.track,true_heading:a.true_heading,seen_pos:a.seen_pos,rc:a.rc,provider:'FlyItalyADSB'});
  }
  return {status:'ok',observedAt:at,aircraft,presentHex,groundReceived:p.ac.filter(a=>a.alt_baro==='ground').length,provider:'FlyItalyADSB'};
 }
}
module.exports={FlyItalySource,referenceDay,validDate};
