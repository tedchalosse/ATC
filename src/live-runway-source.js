'use strict';
// Observations civiles pour la simulation uniquement. Source publique :
// https://www.adsb.lol/docs/open-data/api (ODbL 1.0, pas de clé).
const geo=require('./geo');
const {DepartureObservation}=require('./departure-observation');
const {TerminalBurst,INTERVAL:BURST_INTERVAL}=require('./terminal-burst');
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
const SHARED_MAX_AGE=15_000, SHARED_INTERVAL=45_000, SHARED_FAILURE_PAUSE=180_000;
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
// Same 29-NM snapshot, independent observation-only view. Never alters the
// existing injection feed or adds a source request. Discard ambiguous identities
// before applying the altitude window (including a contradictory ground echo).
function radarPacket(raw,apt,elevation,hasTime=true) {
  const clean=[],hexCount=new Map(),callCount=new Map();
  for(const row of raw){
    const a=sanitize(row);
    if(!a||(Number(row.dbFlags)&13)!==0)continue;
    hexCount.set(a.hex,(hexCount.get(a.hex)||0)+1);
    if(typeof row.flight!=='string'||row.flight.length>16)continue;
    a.flight=row.flight.trim().toUpperCase();
    if(!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(a.flight))continue;
    if(typeof row.t==='string'&&/^[A-Z0-9]{2,4}$/.test(row.t))a.t=row.t;
    callCount.set(a.flight,(callCount.get(a.flight)||0)+1);clean.push(a);
  }
  const terminalAmbiguousHex=clean.filter(a=>hexCount.get(a.hex)!==1||callCount.get(a.flight)!==1).map(a=>a.hex);
  return {terminalAmbiguousHex:[...new Set(terminalAmbiguousHex)],radarAircraft:hasTime?clean.filter(a=>hexCount.get(a.hex)===1&&callCount.get(a.flight)===1&&
    finite(a.alt_baro-elevation,1000,14000)&&geo.nm(a,apt)<=29).slice(0,300):[]};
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
  constructor({fetcher=globalThis.fetch,now=Date.now,budgetStore=null}={}) {
    this.fetcher=fetcher;
    this.now=now;this.budgetStore=budgetStore;this.budgetWritable=true;
    this.airports=new Map();
    this.nextRequest=0;
    this.limitedUntil=0;
    this.inFlight=false;
    this.bucket=-1;
    this.count=0;
    this.sharedAirport=null;
    this.departureObservation=new DepartureObservation();
    this.sharedEpoch=0;
    this.sharedCache=null;
    this.sharedPauseUntil=0;
    this.sharedRequests=0;
    this.sharedReuses=0;
    this.terminalBurst=new TerminalBurst();
  }
  rollDay(t=this.now()) {
    const day=Math.floor(t/DAY_MS);
    if(day!==this.bucket){if(this.bucket!==-1)this.terminalBurst.stop('day');this.bucket=day;this.count=0;this.sharedRequests=0;this.sharedReuses=0;this.budgetWritable=true;
      if(this.budgetStore)try{const used=this.budgetStore.load(day);if(!Number.isInteger(used)||used<0||used>LOCAL_DAILY_MAX)throw Error('invalid budget');this.count=used;}catch{this.budgetWritable=false;}}
  }
  startTerminalBurst(icao,key){
    const now=this.now();this.rollDay(now);
    if(!this.budgetWritable)return {ok:false,reason:'budget'};
    const previous=this.terminalBurst.session;
    const r=this.terminalBurst.start(icao,key,now,this.count,now<this.limitedUntil);
    if(r.ok&&!previous){for(const k of ['terminal:'+icao,'shared:'+icao])if(this.airports.has(k))this.airports.set(k,Math.min(this.airports.get(k),now+BURST_INTERVAL));}
    return r;
  }
  stopTerminalBurst(reason){this.terminalBurst.stop(reason);}
  syncTerminalBurst(icao,key){
    const now=this.now();this.rollDay(now);
    return this.terminalBurst.sync(icao,key,now,this.count,now<this.limitedUntil);
  }
  terminalBurstStatus(){
    const now=this.now();this.rollDay(now);
    const state=this.terminalBurst.view(now,this.count,now<this.limitedUntil||!this.budgetWritable);
    return this.budgetWritable?state:{...state,active:false,reason:'budget',limited:true};
  }
  burstFor(icao){const now=this.now();this.rollDay(now);return this.terminalBurst.active(icao,now,this.count,now<this.limitedUntil);}
  // Only the main traffic loop may opt in when both local modes are enabled.
  // Change of airport/option invalidates all reusable views immediately.
  setSharedAirport(icao) {
    const next=typeof icao==='string'&&/^[A-Z0-9]{4}$/.test(icao)?icao:null;
    if(next===this.sharedAirport)return;
    this.sharedEpoch++;this.sharedAirport=next;this.sharedCache=null;this.sharedPauseUntil=0;this.departureObservation.reset();
  }
  diagnostics(msfs=[]) {
    const now=this.now();this.rollDay(now);
    return {...(this.budgetStore?{persistentBudget:true,budgetWritable:this.budgetWritable}:{}),sharedAirport:this.sharedAirport,sharedRequests:this.sharedRequests,sharedReuses:this.sharedReuses,
      used:this.count,limit:LOCAL_DAILY_MAX,limited:now<this.limitedUntil||this.count>=LOCAL_DAILY_MAX,
      sharedPaused:!!this.sharedAirport&&now<this.sharedPauseUntil,
      lastSharedAt:this.sharedCache?.observedAt??null,
      departures:this.sharedAirport&&!this.sharedPauseUntil?this.departureObservation.view(now,msfs):null};
  }
  async sharedView(apt,role) {
    const t=this.now();this.rollDay(t);
    if(this.sharedAirport!==apt?.icao||t<this.sharedPauseUntil)return null;
    if(this.sharedPauseUntil)this.sharedPauseUntil=0;
    const cached=this.sharedCache;
    if(cached&&cached.icao===apt.icao&&!cached.used.has(role)&&
      finite(cached.observedAt,t-SHARED_MAX_AGE,t+3000)&&t-cached.receivedAt>=0&&t-cached.receivedAt<=SHARED_MAX_AGE){
      cached.used.add(role);this.sharedReuses++;
      return {...cached.views[role],shared:true,reused:true};
    }
    const epoch=this.sharedEpoch;
    const sample=await this.sample(apt,{shared:true,fast:!!this.burstFor(apt?.icao),radius:29,elevation:finite(apt?.alt,-500,15000)?apt.alt:0});
    if(this.sharedEpoch!==epoch||this.sharedAirport!==apt.icao)return empty('cooldown');
    if(sample.status==='unavailable'){
      // A dense airport can exceed the existing 1 MiB cap. Fall back to the
      // narrow independent modes after the source's ordinary failure delay.
      this.sharedCache=null;this.sharedPauseUntil=this.now()+SHARED_FAILURE_PAUSE;this.departureObservation.reset();
      return {...sample,shared:true};
    }
    if(sample.status!=='ok')return {...sample,shared:true};
    this.departureObservation.ingest(apt,sample.traceRows,sample.observedAt,this.now());
    this.sharedCache={icao:apt.icao,observedAt:sample.observedAt,receivedAt:this.now(),views:sample.views,used:new Set([role])};
    return {...sample.views[role],shared:true,reused:false};
  }
  async sampleCruise(pos,radius) {
    if(!pos || !finite(pos.lat,-90,90) || !finite(pos.lon,-180,180)) return empty('unavailable');
    const coarse = n => Number(n.toFixed(1)); // pas de coordonnées exactes du pilote dans la requête
    return this.sample({icao:'CRUZ',lat:coarse(pos.lat),lon:coarse(pos.lon)}, {
      cruise:true, radius:Math.min(70,Math.max(20,Math.ceil(radius)+6))
    });
  }
  async sampleGround(apt) {
    return await this.sharedView(apt,'ground')??this.sample(apt,{ground:true,radius:5});
  }
  async sampleTerminal(apt) {
    return await this.sharedView(apt,'terminal')??this.sample(apt,{terminal:true,fast:!!this.burstFor(apt?.icao),radius:29,elevation:finite(apt?.alt,-500,15000)?apt.alt:0});
  }
  async sample(apt, mode={}) {
    if(!apt || typeof apt.icao!=='string' || !/^[A-Z0-9]{4}$/.test(apt.icao) ||
       !finite(apt.lat,-90,90) || !finite(apt.lon,-180,180))return empty('unavailable');
    const t=this.now(), key=mode.cruise ? 'cruise' : mode.shared ? 'shared:'+apt.icao : mode.ground ? 'ground:'+apt.icao : mode.terminal ? 'terminal:'+apt.icao : apt.icao;
    this.rollDay(t);
    if(!this.budgetWritable)return empty('unavailable');
    if(t<this.limitedUntil || this.count>=LOCAL_DAILY_MAX)return empty('rate-limited');
    if(this.inFlight || t<this.nextRequest || t<(this.airports.get(key)||0))return empty('cooldown');
    for(const [k,until] of this.airports)if(until<=t)this.airports.delete(k);
    if(mode.fast&&!this.terminalBurst.reserve(apt.icao,t,this.count,t<this.limitedUntil))return empty('cooldown');
    if(this.budgetStore)try{this.budgetStore.save(this.bucket,this.count+1);}catch{this.budgetWritable=false;this.terminalBurst.stop('budget');return empty('unavailable');}
    this.airports.set(key,t+(mode.fast?BURST_INTERVAL:mode.cruise ? 120_000 : mode.shared ? SHARED_INTERVAL : mode.ground ? 45_000 : AIRPORT_INTERVAL));
    this.inFlight=true;
    this.nextRequest=t+MIN_INTERVAL;
    this.count++;
    if(mode.shared)this.sharedRequests++;
    const ctl=new AbortController();
    const timeout=setTimeout(()=>ctl.abort(),TIMEOUT);
    try {
      const url=HOST+'/v2/point/'+apt.lat.toFixed(5)+'/'+apt.lon.toFixed(5)+'/'+(mode.cruise || mode.terminal || mode.ground || mode.shared ? mode.radius : RADIUS_NM);
      const response=await this.fetcher(url,{signal:ctl.signal,redirect:'error',headers:{Accept:'application/json','User-Agent':'Les-Ailes-Tricolores-ATC (MSFS runway observations)'}});
      if(response.status===429) {
        this.limitedUntil=this.now()+retryDelay(response.headers.get('retry-after'),this.now());
        this.terminalBurst.stop('limited');
        if(response.body)void response.body.cancel().catch(()=>{});
        return empty('rate-limited');
      }
      if(!response.ok) {
        if(response.body)void response.body.cancel().catch(()=>{});
        throw Error('ADS-B unavailable');
      }
      const raw=await boundedJSON(response,mode.cruise || mode.terminal || mode.ground || mode.shared ? 1024*1024 : MAX_BYTES);
      if(!raw || !Array.isArray(raw.ac) || raw.ac.length>4096)throw Error('ADS-B invalid');
      const received=this.now(), n=raw.now??raw.ctime;
      if(mode.shared&&!Number.isFinite(n))throw Error('ADS-B shared timestamp missing');
      const observedAt=Number.isFinite(n) ? Math.round(n<100_000_000_000?n*1000:n) : received;
      if(!finite(observedAt,received-60_000,received+10_000))throw Error('ADS-B stale');
      if(mode.shared){
        const ground=[],terminal=[],traceRows=[],presentHex=new Set(),rowsByHex=new Map(),ambiguous=new Set();
        let groundReceived=0;
        for(const row of raw.ac){
          // The broad snapshot must not widen the existing ground coverage.
          // Preserve contrary evidence (same hex now airborne/elsewhere in the
          // 29 NM footprint) for already present ground objects only.
          if(/^[0-9a-f]{6}$/i.test(row?.hex||''))presentHex.add(row.hex.toLowerCase());
          const local=finite(row?.lat,-90,90)&&finite(row?.lon,-180,180)&&geo.nm(row,apt)<=5;
          if(local&&row.alt_baro==='ground')groundReceived++;
          const a=sanitize(row);
          if(!a||(Number(row.dbFlags)&13)!==0||typeof row.flight!=='string'||row.flight.length>16)continue;
          a.flight=row.flight.trim().toUpperCase();
          if(typeof row.t==='string'&&/^[A-Z0-9]{2,4}$/.test(row.t))a.t=row.t;
          if(finite(row.true_heading,0,360))a.true_heading=row.true_heading;
          traceRows.push(a);
          const role=local&&a.alt_baro==='ground'?'ground':finite(a.alt_baro-mode.elevation,2600,10000)&&geo.nm(a,apt)<=29?'terminal':null;
          if(!role)continue;
          if(role==='ground'&&finite(row.true_heading,0,360))a.true_heading=row.true_heading;
          const previous=rowsByHex.get(a.hex);
          if(previous){
            if(previous.role!==role||previous.a.flight!==a.flight||previous.a.t!==a.t||previous.a.alt_baro!==a.alt_baro||
              geo.nm(previous.a,a)>0.02)ambiguous.add(a.hex);
            continue;
          }
          rowsByHex.set(a.hex,{role,a});
        }
        for(const [hex,{role,a}] of rowsByHex){
          if(ambiguous.has(hex))continue;
          const list=role==='ground'?ground:terminal;
          if(list.length<300)list.push(a);
        }
        // Never reconstruct a timestamp. Each view is a literal projection
        // of the same received report; downstream freshness filters remain.
        return {status:'ok',observedAt,traceRows,views:{
          ground:{status:'ok',aircraft:ground,observedAt,groundReceived,presentHex:[...presentHex]},
          terminal:{status:'ok',aircraft:terminal,...radarPacket(raw.ac,apt,mode.elevation),observedAt}
        }};
      }
      const aircraft=[];
      const seen=new Set();
      for(const row of raw.ac) {
        const a=sanitize(row);
        if(!a || seen.has(a.hex))continue;
        if(mode.cruise || mode.terminal || mode.ground || mode.shared){
          if((Number(row.dbFlags)&13)!==0 || typeof row.flight!=='string' || row.flight.length>16 ||
             !(mode.ground ? a.alt_baro==='ground' : mode.terminal ? finite(a.alt_baro-mode.elevation,2600,10000) : finite(a.alt_baro,18000,46000)))continue;
          a.flight=row.flight.trim().toUpperCase();
          if(mode.ground && finite(row.true_heading,0,360))a.true_heading=row.true_heading;
          if(typeof row.t==='string' && /^[A-Z0-9]{2,4}$/.test(row.t))a.t=row.t;
        }
        seen.add(a.hex); aircraft.push(a);
        if(aircraft.length>=(mode.cruise || mode.terminal || mode.ground || mode.shared ? 300 : MAX_AIRCRAFT))break;
      }
      return {status:'ok',aircraft,observedAt,...(mode.terminal?radarPacket(raw.ac,apt,mode.elevation,Number.isFinite(n)):{}),...(mode.ground?{groundReceived:raw.ac.filter(a=>a?.alt_baro==='ground').length, presentHex:raw.ac.filter(a=>/^[0-9a-f]{6}$/i.test(a?.hex||'')).map(a=>a.hex.toLowerCase())}:{})};
    } catch(e) {
      if(mode.fast)this.terminalBurst.stop('failure');
      this.nextRequest=Math.max(this.nextRequest,this.now()+FAILURE_INTERVAL);
      return empty('unavailable');
    } finally {clearTimeout(timeout);this.inFlight=false;}
  }
}
module.exports={LiveRunwaySource};
