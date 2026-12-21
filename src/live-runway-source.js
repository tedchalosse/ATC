'use strict';
// Observations civiles pour la simulation uniquement. Source publique :
// https://www.adsb.lol/docs/open-data/api (ODbL 1.0, pas de clé).
const HOST = 'https://api.adsb.lol';
const RADIUS_NM = 10;
const MAX_BYTES = 192 * 1024;
const MAX_AIRCRAFT = 128;
const AIRPORT_INTERVAL = 90_000;
const MIN_INTERVAL = 2_000;
const FAILURE_INTERVAL = 15_000;
const DAY_MS = 86_400_000;
const LOCAL_DAILY_MAX = 400;
const TIMEOUT = 8_000;
const empty = status => ({status,aircraft:[],observedAt:null});
const finite = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
const FIELDS = Object.freeze({alt_geom:[-2000,65000],gs:[0,850],track:[0,360],baro_rate:[-20000,20000],geom_rate:[-20000,20000],seen_pos:[0,30],rc:[0,50000]});
function sanitize(a) {
  if (!a || typeof a.hex !== 'string' || !/^[0-9a-f]{6}$/i.test(a.hex) ||
      (Number(a.dbFlags) & 1) !== 0 || !finite(a.lat,-90,90) || !finite(a.lon,-180,180) ||
      !finite(a.seen_pos,0,30)) return null;
  const r={hex:a.hex.toLowerCase(),lat:a.lat,lon:a.lon};
  if(a.alt_baro==='ground' || finite(a.alt_baro,-2000,65000))r.alt_baro=a.alt_baro;
  for(const [key,[min,max]] of Object.entries(FIELDS))if(finite(a[key],min,max))r[key]=a[key];
  return r;
}
function retryDelay(value, at) {
  if(typeof value==='string' && /^\d+$/.test(value.trim())) {
    const n=Number(value)*1000;
    return Number.isFinite(n) ? Math.max(AIRPORT_INTERVAL,n) : DAY_MS;
  }
  const date=Date.parse(value||'');
  return Number.isFinite(date) ? Math.max(AIRPORT_INTERVAL,date-at) : 900_000;
}
async function boundedJSON(response, maxBytes=MAX_BYTES) {
  const size=Number(response.headers.get('content-length'));
  if(Number.isFinite(size) && size>maxBytes)throw Error('response too large');
  const type=response.headers.get('content-type')||'';
  if(!/^application\/json(?:\s*;|$)/i.test(type) || !response.body?.getReader)throw Error('unexpected response');
  const reader=response.body.getReader(), chunks=[];
  let bytes=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>maxBytes)throw Error('response too large');
      chunks.push(Buffer.from(value));
    }
  } catch(e) { void reader.cancel().catch(()=>{}); throw e; }
  finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
class LiveRunwaySource {
  constructor({fetcher=globalThis.fetch,now=Date.now}={}) {
    this.fetcher=fetcher;
    this.now=now;
    this.airports=new Map();
    this.nextRequest=0;
    this.limitedUntil=0;
    this.inFlight=false;
    this.bucket=-1;
    this.count=0;
  }
  async sampleCruise(pos,radius) {
    if(!pos || !finite(pos.lat,-90,90) || !finite(pos.lon,-180,180)) return empty('unavailable');
    const coarse = n => Number(n.toFixed(1)); // pas de coordonnées exactes du pilote dans la requête
    return this.sample({icao:'CRUZ',lat:coarse(pos.lat),lon:coarse(pos.lon)}, {
      cruise:true, radius:Math.min(70,Math.max(20,Math.ceil(radius)+6))
    });
  }
  async sampleGround(apt) {
    return this.sample(apt,{ground:true,radius:5});
  }
  async sampleTerminal(apt) {
    return this.sample(apt,{terminal:true,radius:29,elevation:finite(apt?.alt,-500,15000)?apt.alt:0});
  }
  async sample(apt, mode={}) {
    if(!apt || typeof apt.icao!=='string' || !/^[A-Z0-9]{4}$/.test(apt.icao) ||
       !finite(apt.lat,-90,90) || !finite(apt.lon,-180,180))return empty('unavailable');
    const t=this.now(), key=mode.cruise ? 'cruise' : mode.ground ? 'ground:'+apt.icao : mode.terminal ? 'terminal:'+apt.icao : apt.icao;
    const day=Math.floor(t/DAY_MS);
    if(day!==this.bucket){this.bucket=day;this.count=0;}
    if(t<this.limitedUntil || this.count>=LOCAL_DAILY_MAX)return empty('rate-limited');
    if(this.inFlight || t<this.nextRequest || t<(this.airports.get(key)||0))return empty('cooldown');
    for(const [k,until] of this.airports)if(until<=t)this.airports.delete(k);
    this.airports.set(key,t+(mode.cruise ? 120_000 : mode.ground ? 45_000 : AIRPORT_INTERVAL));
    this.inFlight=true;
    this.nextRequest=t+MIN_INTERVAL;
    this.count++;
    const ctl=new AbortController();
    const timeout=setTimeout(()=>ctl.abort(),TIMEOUT);
    try {
      const url=HOST+'/v2/point/'+apt.lat.toFixed(5)+'/'+apt.lon.toFixed(5)+'/'+(mode.cruise || mode.terminal || mode.ground ? mode.radius : RADIUS_NM);
      const response=await this.fetcher(url,{signal:ctl.signal,redirect:'error',headers:{Accept:'application/json','User-Agent':'Les-Ailes-Tricolores-ATC (MSFS runway observations)'}});
      if(response.status===429) {
        this.limitedUntil=this.now()+retryDelay(response.headers.get('retry-after'),this.now());
        if(response.body)void response.body.cancel().catch(()=>{});
        return empty('rate-limited');
      }
      if(!response.ok) {
        if(response.body)void response.body.cancel().catch(()=>{});
        throw Error('ADS-B unavailable');
      }
      const raw=await boundedJSON(response,mode.cruise || mode.terminal || mode.ground ? 1024*1024 : MAX_BYTES);
      if(!raw || !Array.isArray(raw.ac) || raw.ac.length>4096)throw Error('ADS-B invalid');
      const received=this.now(), n=raw.now??raw.ctime;
      const observedAt=Number.isFinite(n) ? Math.round(n<100_000_000_000?n*1000:n) : received;
      if(!finite(observedAt,received-60_000,received+10_000))throw Error('ADS-B stale');
      const aircraft=[];
      const seen=new Set();
      for(const row of raw.ac) {
        const a=sanitize(row);
        if(!a || seen.has(a.hex))continue;
        if(mode.cruise || mode.terminal || mode.ground){
          if((Number(row.dbFlags)&13)!==0 || typeof row.flight!=='string' || row.flight.length>16 ||
             !(mode.ground ? a.alt_baro==='ground' : mode.terminal ? finite(a.alt_baro-mode.elevation,2600,10000) : finite(a.alt_baro,18000,46000)))continue;
          a.flight=row.flight.trim().toUpperCase();
          if(mode.ground && finite(row.true_heading,0,360))a.true_heading=row.true_heading;
          if(typeof row.t==='string' && /^[A-Z0-9]{2,4}$/.test(row.t))a.t=row.t;
        }
        seen.add(a.hex); aircraft.push(a);
        if(aircraft.length>=(mode.cruise || mode.terminal || mode.ground ? 300 : MAX_AIRCRAFT))break;
      }
      return {status:'ok',aircraft,observedAt,...(mode.ground?{groundReceived:raw.ac.filter(a=>a?.alt_baro==='ground').length, presentHex:raw.ac.filter(a=>/^[0-9a-f]{6}$/i.test(a?.hex||'')).map(a=>a.hex.toLowerCase())}:{})};
    } catch(e) {
      this.nextRequest=Math.max(this.nextRequest,this.now()+FAILURE_INTERVAL);
      return empty('unavailable');
    } finally {clearTimeout(timeout);this.inFlight=false;}
  }
}
module.exports={LiveRunwaySource};
