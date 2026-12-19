'use strict';
// Renfort fictif, local et borné. Ne transforme jamais un horaire en observation ADS-B.
const geo = require('./geo');
const MIN = 60000;
const ARRIVAL_WINDOW_NM = 48;
const TYPES = ['A320','A20N','B738','E190','A321'];
const CARRIERS = {LFPG:['AFR','EZY','DLH','SWR','KLM'], LFPO:['AFR','TVF','EZY'], RJTT:['ANA','JAL','SKY']};
const VALID = a => a && /^[A-Z0-9]{4}$/.test(a.icao || '') &&
  Number.isFinite(a.lat) && Number.isFinite(a.lon) && Math.abs(a.lat) <= 90 && Math.abs(a.lon) <= 180;

function localAirport(user, candidates) {
  if (!VALID({...user,icao:'USER'}) || typeof user.onGround !== 'boolean') return null;
  if (!user.onGround && !Number.isFinite(user.alt)) return null;
  return candidates.filter(VALID).map(a => ({a, d:geo.nm(user,a)}))
    .filter(({a,d}) => d <= (user.onGround ? 5 : 15) &&
      (user.onGround || (Number.isFinite(a.alt) && user.alt-a.alt <= 5500 && user.alt-a.alt >= -500)))
    .sort((a,b)=>a.d-b.d)[0]?.a || null;
}

function supplementalPhase(f, now) {
  if (now >= f.expires) return 'termine';
  if (f.airportRole === 'stand') return 'parking';
  if (f.airportRole === 'arrival' && now < f.spawnAfter) return 'programme';
  if (f.airportRole === 'departure') {
    if (now < f.dep - 3*MIN) return 'parking';
    if (now < f.dep) return 'embarquement';
    return now < f.arr ? 'vol' : 'arrive';
  }
  return now < f.arr ? 'vol' : 'arrive';
}

class AirportTraffic {
  constructor() { this.serial = 0; this.reset(); }
  reset() { this.icao = null; this.rows = []; this.previous = null; this.tryAfter = 0; }
  nextSerial(blocked) {
    for (let i=0;i<8000;i++) {
      this.serial = this.serial%8000+1;
      if (!blocked.has('ZQA'+(1000+this.serial))) return this.serial;
    }
    return null;
  }
  update({enabled, now, realNow, user, candidates, airports, contacts=[], scheduled=[], active=new Set(), density, maxAi, radiusNm=80, blocked=new Set()}) {
    const airport = enabled && Number.isFinite(now) && localAirport(user,candidates || []);
    if (!airport) { this.reset(); return []; }
    if (this.icao !== airport.icao || (this.previous != null && (now < this.previous-2*MIN || now > this.previous+20*MIN))) {
      this.reset(); this.icao = airport.icao;
    }
    this.previous = now;
    const target = Math.min(7, Math.floor(maxAi/2), Math.round(7*density/100));
    if (!(target > 0)) { this.rows=[]; return []; }
    this.rows = this.rows.filter(f => now < f.expires || active.has(f.id));
    if (this.rows.length > target) this.rows = this.rows.slice(0,target);
    // Les lignes d'horaires et les vols en croisière ne remplissent pas le terminal.
    const local = contacts.filter(o => Number.isFinite(o.lat) && Number.isFinite(o.lon) &&
      (!Number.isFinite(realNow) || Number.isFinite(o.at) && realNow-o.at>=-1000 && realNow-o.at<=10000) &&
      geo.nm(o,airport) <= (o.onGround ? 5 : 26) &&
      (o.onGround || (Number.isFinite(o.alt) && Number.isFinite(airport.alt) && o.alt-airport.alt < 11500)));
    const extras = new Set(this.rows.map(f=>f.callsign));
    const actualBase = local.filter(x=>!extras.has(x.callsign));
    const baseCallsigns = new Set(actualBase.map(x=>x.callsign));
    const counts = {
      departure:actualBase.filter(x=>x.from===airport.icao && x.onGround && x.gs>3 && !x.arrived).length,
      arrival:actualBase.filter(x=>x.to===airport.icao && !x.onGround).length,
      stand:actualBase.filter(x=>x.onGround && x.gs<=3).length
    };
    // Au plus une place réservée aux prochains mouvements réels dans chaque sens.
    if (scheduled.some(f=>!baseCallsigns.has(f.callsign) && f.from===airport.icao && f.dep>=now-2*MIN && f.dep<=now+7*MIN)) counts.departure++;
    if (scheduled.some(f=>!baseCallsigns.has(f.callsign) && f.to===airport.icao && f.arr>=now && f.arr<=now+8*MIN)) counts.arrival++;
    const fill = target-this.rows.length;
    if (fill <= 0 || now < this.tryAfter) return this.rows;
    const near = Object.values(airports || {}).filter(a => VALID(a) && a.icao!==airport.icao)
      .map(a=>({a,d:geo.nm(a,airport)})).filter(({d})=>d>=110 && d<=600).sort((a,b)=>a.d-b.d).slice(0,12);
    const pool = new Set([...blocked,...scheduled.map(f=>f.callsign),...extras,...local.map(f=>f.callsign)]);
    const pattern = user.onGround
      ? ['departure','stand','arrival','departure','arrival','stand','departure']
      : ['departure','arrival','stand','departure','arrival','stand','departure'];
    for (let i=0; i<fill; i++) {
      const role = pattern.slice(0,target).find((r,j) => (r==='stand' || (near.length && (r!=='arrival' || radiusNm>=30))) &&
        counts[r]+this.rows.filter(f=>f.airportRole===r).length <= pattern.slice(0,j).filter(v=>v===r).length);
      if (!role) break;
      const n = this.nextSerial(pool);
      if (n == null) break;
      const callsign = 'ZQA'+(1000+n); pool.add(callsign);
      const other = near.length ? near[(n*5)%near.length] : {a:airport,d:0};
      const duration = Math.round(other.d/5 + 13)*MIN;
      const latestDep = Math.max(now, ...this.rows.filter(f=>f.airportRole==='departure').map(f=>f.dep));
      const latestArrival = Math.max(now-4*MIN, ...this.rows.filter(f=>f.airportRole==='arrival').map(f=>f.spawnAfter));
      const spawnAfter = latestArrival+4*MIN;
      const arrOffset = Math.min(ARRIVAL_WINDOW_NM,Math.max(28,radiusNm-3))/other.d*duration;
      const dep = role==='departure' ? latestDep+(latestDep===now ? 3.5 : 6)*MIN : role==='arrival' ? spawnAfter+arrOffset-duration : now;
      const arr = role==='stand' ? now : dep+duration;
      const carrier = CARRIERS[airport.icao] || ['',''];
      this.rows.push({id:'airport:'+airport.icao+':'+now+':'+n, callsign, num:1000+n, airline:carrier[n%carrier.length],
        from:role==='arrival' ? other.a.icao : airport.icao, to:role==='departure' ? other.a.icao : airport.icao,
        type:TYPES[n%TYPES.length], dep, arr, spawnAfter, expires:role==='stand' ? now+38*MIN : role==='departure' ? dep+34*MIN : arr+9*MIN,
        lat:false, source:'airport-sim', airportRole:role, baseAirport:airport.icao});
    }
    this.tryAfter = now+2*MIN;
    return this.rows;
  }
}

module.exports = { AirportTraffic, localAirport, supplementalPhase, ARRIVAL_WINDOW_NM };
