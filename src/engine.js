'use strict';
// Le chef d'orchestre : à chaque tour (toutes les quelques secondes), il regarde l'heure du simulateur
// et la position du pilote, décide quels avions doivent exister autour de lui, les crée, leur donne
// leur plan de vol au bon moment, et retire ceux qui sont arrivés, trop loin ou bloqués.
// Il ne parle au simulateur qu'à travers l'objet « sim » (voir sim.js), ce qui permet de le tester sans MSFS.
const geo = require('./geo');
const { Diagnostics, positionState } = require('./traffic-diagnostics');
const { flightKey, claimForms } = require('./flight-identity');
const { phase, progress, PHASE_LABEL } = require('./schedule');
const { supplementalPhase, ARRIVAL_WINDOW_NM } = require('./airport-traffic');
const phaseFor = (f,now,lon) => f.airportRole ? supplementalPhase(f,now) : phase(f,now,lon);

const MAX_CREATE_PER_TICK = 2;
const GONE_AFTER = 45000;         // un avion que le simu ne montre plus depuis 45 s est considéré comme disparu
const ARRIVED_PARKED = 6 * 60000; // arrivé, garé et immobile depuis 6 min : on le retire
const PLAN_GRACE = 10 * 60000;    // après le plan de vol, on laisse 10 min avant de juger un avion bloqué

// Distance minimale prévue à court terme (mètres), en mouvement relatif.
function groundConflict(user, ai, now, horizon = 7) {
  if (!user?.onGround || !ai?.onGround || (ai.at != null && now - ai.at > 3500)) return false;
  if (![user.lat,user.lon,ai.lat,ai.lon].every(Number.isFinite)) return false;
  const d = geo.nm(user,ai) * geo.M_PER_NM;
  if (d < 32) return true;
  if (d > 600) return false;
  const parked = !(ai.gs > 0.5);
  if (parked && !(user.gs > 0.5)) return false;
  if (!parked && !Number.isFinite(ai.track ?? ai.hdg)) return false;
  if (user.gs > 0.5 && !Number.isFinite(user.track ?? user.hdg)) return false;
  const velocity = a => {
    const heading = (a.track ?? a.hdg ?? 0) * Math.PI / 180, speed = (a.gs || 0) * geo.M_PER_NM / 3600;
    return [speed * Math.sin(heading),speed * Math.cos(heading)];
  };
  const b = geo.bearing(user,ai) * Math.PI / 180;
  const [ax,ay] = velocity(ai), [ux,uy] = velocity(user);
  const age = Math.max(0, now - (ai.at ?? now)) / 1000;
  const x = d * Math.sin(b) + ax * age, y = d * Math.cos(b) + ay * age;
  const dx = ax-ux, dy = ay-uy, closing = -(x*dx+y*dy);
  if (closing <= 0) return !parked && d < 40 && dx*dx + dy*dy > 0.25;
  const t = Math.min(horizon, closing / (dx*dx + dy*dy));
  return Math.hypot(x+t*dx,y+t*dy) < (parked ? 36 : 60);
}

class Engine {
  constructor(opts) {
    this.sim = opts.sim;
    this.models = opts.models;          // fsltl.Models
    this.plans = opts.plans;            // (flight, dep, arr) => { path, cruise }
    this.settings = Object.assign({ radiusNm: 80, maxAi: 15, density: 70, others: true, skipBooked: true, stuckMin: 10, latTitles: {} }, opts.settings || {});
    this.airports = opts.airports || {}; // icao → { icao, name, lat, lon, alt }
    this.flights = [];                  // vols de la journée (LAT + autres)
    this.state = new Map();             // id du vol → { objectId, planned, createdAt, planAt, lastMoveAt, status, error, title }
    this.booked = new Set();            // indicatifs LAT pris par de vrais pilotes
    this.pendingAirports = new Set();
    this.holds = new Map();             // aéroport → heure jusqu'à laquelle les départs IA attendent
    this.log = opts.log || (() => {});
    this.extraCount=opts.extraCount || (()=>0);
    this.extraClaimed=opts.extraClaimed || (()=>new Set());
    this.workClock=opts.workClock || (()=>performance.now());
    this.workload={level:0,heavy:0,light:0};
    this.diagnosticLog=new Diagnostics();
    this.diagnosticDetected=[];
    this.airportSlotAt=-Infinity;
  }

  setFlights(list) { this.flights = list || []; }

  diagnostics(user, now=Date.now()) {
    const current=this.diagnosticDetected.slice();
    const live=this.sim.objects?.() || new Map();
    for(const [id, st] of this.state) {
      if(st.objectId==null || !st.flight?.callsign) continue;
      const o=live.get(st.objectId), f=st.flight;
      current.push({id,callsign:f.callsign,source:f.source || (f.lat?'programme':'schedule'),
        airport:o?.onGround===false ? null : st.groundAirport,
        ...positionState(o,user,now,st.createdAt,st.diagnosticSeenAt)});
    }
    return this.diagnosticLog.view(current, now);
  }

  // Retient les deux formes connues d'un indicatif tant que l'objet est détenu
  // par le programme, même avant sa première télémétrie.
  liveClaims() {
    return new Set([...this.state.values()].filter(st=>st.objectId!=null)
      .flatMap(st=>claimForms(st.flight?.callsign)).filter(Boolean));
  }

  reconcileLive(sample, now=Date.now()) {
    if (sample?.status!=='ok' || !Number.isFinite(sample.observedAt) ||
        now-sample.observedAt < -1000 || now-sample.observedAt > 30000) return;
    const live=this.sim.objects?.() || new Map();
    const byKey=new Map();
    for(const a of sample.aircraft || []) {
      const key=flightKey(a?.flight);
      if(!key || ![a.lat,a.lon,a.seen_pos].every(Number.isFinite) || Math.abs(a.lat)>90 ||
         Math.abs(a.lon)>180 || a.seen_pos<0 || a.seen_pos>12) continue;
      byKey.set(key,byKey.has(key)?null:a); // aucune correspondance ambiguë
    }
    for(const st of this.state.values()) {
      if (st.objectId==null || st.flight?.source!=='schedule') continue;
      const o=live.get(st.objectId), a=byKey.get(flightKey(st.flight.callsign));
      const alt=Number.isFinite(a?.alt_geom)?a.alt_geom:a?.alt_baro;
      if (o?.onGround!==false || !a || ![o.lat,o.lon,o.alt,o.at,alt].every(Number.isFinite) ||
          now-o.at<0 || now-o.at>10000 || Math.abs(o.alt-alt)>2200 || geo.nm(o,a)>18) continue;
      if(!st.observedAt || now-st.observedAt>120000) this.log('ADS-B concordant avec le vol programmé '+st.flight.callsign+' (objet MSFS conservé)');
      st.observedAt=sample.observedAt;
    }
  }

  observeWorkload(ms) {
    const w=this.workload, before=w.level;
    if(!this.settings.lowMemory) { w.level=0; w.heavy=0; w.light=0; return; }
    w.heavy=ms>=3200 ? w.heavy+1 : 0;
    w.light=ms<=900 ? w.light+1 : 0;
    if(w.heavy>=3 && w.level<2) { w.level++; w.heavy=0; }
    if(w.light>=6 && w.level>0) { w.level--; w.light=0; }
    if(before!==w.level) this.log('Économie mémoire : charge du trafic '+(w.level ? 'élevée, avions lointains limités ('+w.level+')' : 'revenue à la normale'));
  }
  setSettings(s) { Object.assign(this.settings, s || {}); }
  // le contrôle retient les départs IA d'un aéroport (piste réservée pour vous)
  hold(icao, ms, rt) { this.holds.set(String(icao).toUpperCase(), (rt ?? Date.now()) + ms); }
  held(icao, rt) { return (this.holds.get(icao) || 0) > rt; }

  // avions IA présents dans le simu, avec leur indicatif (pour le contrôle)
  aircraft() {
    const live = this.sim.objects ? this.sim.objects() : new Map();
    const out = [];
    for (const f of this.flights) {
      const st = this.state.get(f.id);
      const o = st && st.objectId != null ? live.get(st.objectId) : null;
      if (o) out.push({ objectId:st.objectId, callsign: f.callsign, lat: o.lat, lon: o.lon, alt: o.alt, gs: o.gs, onGround: o.onGround, hdg: o.hdg, track: o.track, at: o.at, from: f.from, to: f.to, isLat: f.lat, seenAt: o.at, pressureAlt:o.pressureAlt, levelState:o.levelState, cruise: st.cruise, arrived: st.parkedArrival, source:f.source || (f.lat?'programme':'schedule') });
    }
    return out;
  }

  setBooked(list) { this.booked = new Set((list || []).map((s) => String(s).toUpperCase())); }

  airport(icao) {
    const a = this.airports[icao];
    if (a) return a;
    if (!this.pendingAirports.has(icao) && this.sim && this.sim.airport) {
      this.pendingAirports.add(icao);
      Promise.resolve(this.sim.airport(icao)).then((r) => { if (r) this.airports[icao] = r; })
        .catch(() => {}).finally(() => setTimeout(() => this.pendingAirports.delete(icao), 5 * 60000));
    }
    return null;
  }

  // garde une partie des autres vols selon la densité (toujours les mêmes vols pour une densité donnée)
  kept(f) {
    if (f.airportRole) return this.settings.airportTraffic === true;
    if (f.lat) return true;
    if (!this.settings.others) return false;
    const d = Math.max(0, Math.min(100, this.settings.density));
    let h = 0; for (const c of f.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return (h % 100) < d;
  }

  // Où se trouve le vol d'après son horaire ? (position estimée, utile pour savoir s'il est près du pilote)
  where(f, now) {
    const ph = phaseFor(f, now, this.airports[f.from] && this.airports[f.from].lon);
    const A = this.airport(f.from), B = this.airport(f.to);
    if (f.airportRole === 'stand') return {ph, pos:A};
    if (ph === 'parking' || ph === 'embarquement') return A ? { ph, pos: A } : { ph, pos: null };
    if (ph === 'vol') return A && B ? { ph, pos: geo.along(A, B, progress(f, now)) } : { ph, pos: null };
    if (ph === 'arrive') return B ? { ph, pos: B } : { ph, pos: null };
    return { ph, pos: null };
  }

  titleFor(f) {
    this.badTitles = this.badTitles || new Set();
    const own = f.lat && this.settings.latTitles && this.settings.latTitles[f.type];
    if (own && !this.badTitles.has(own)) return { title: own, livery: true, exact: true, type: f.type };
    if (!this.models) return null;
    const type = f.type || this.models.usualType(f.airline) || 'A320';
    return this.models.pick(f.lat ? '' : f.airline, type, f.callsign, this.badTitles, {allowForeign:f.source!=='schedule'});
  }

  // Uniquement les objets créés par ce moteur. Aucun ordre aux autres injecteurs.
  protectGround(user, rt = Date.now()) {
    if (!user?.onGround) return;
    const live = this.sim.objects();
    for (const [id, st] of this.state) {
      if (st.objectId == null || st.removing) continue;
      const ai = live.get(st.objectId);
      if (!groundConflict(user, ai, rt)) continue;
      const f = this.flights.find(item => item.id === id) || {callsign: id};
      this.remove(f, st, 'conflit de trajectoire au sol avec votre avion',rt);
    }
  }

  // Un tour de décision. simNow : heure UTC du simu (ms) ; user : { lat, lon } ; realNow : heure du PC (ms)
  async tick(simNow, user, realNow) {
    const start=this.workClock();
    const now = simNow, rt = realNow ?? Date.now();
    const R = this.settings.radiusNm;
    const live = this.sim.objects ? this.sim.objects() : new Map(); // objectId → { lat, lon, alt, gs, onGround, seen }

    // Retirer les contacts expirés, y compris si le rayon ou la densité a changé.
    const keep = new Set(this.flights.filter(f=>this.kept(f)).map(f=>f.id));
    for (const [id, st] of this.state) {
      if (keep.has(id)) continue;
      if (st.objectId != null) await this.remove(st.flight || {callsign:id}, st, 'hors sélection',rt);
      if (st.objectId == null) this.state.delete(id);
    }
    // 1. évaluer chaque vol
    const rows = [];
    for (const f of this.flights) {
      if (!this.kept(f)) continue;
      const st = this.state.get(f.id);
      const w = this.where(f, now);
      let dist = null;
      if (st && st.objectId != null && live.get(st.objectId)) { const o = live.get(st.objectId); dist = user ? geo.nm(user, o) : null; }
      else if (w.pos && user) dist = geo.nm(user, w.pos);
      rows.push({ f, st, ph: w.ph, pos:w.pos, dist });
    }

    // 2. avions existants : faut-il les retirer ? leur donner le plan de vol ?
    for (const r of rows) {
      const st = r.st;
      if (!st || st.objectId == null) continue;
      const o = live.get(st.objectId);
      if (!o) {
        if (rt - (st.seenAt ?? st.createdAt) > GONE_AFTER) await this.remove(r.f, st, 'disparu du simulateur',rt);
        continue;
      }
      st.seenAt = rt;
      if(positionState(o,null,rt).status==='confirmed') st.diagnosticSeenAt=o.at;
      if (o.gs > 3 || !o.onGround) st.lastMoveAt = rt;
      let why = '';
      if (r.ph === 'programme' || (r.ph === 'termine' && (r.f.airportRole || (o.onGround && o.gs < 1)))) why = 'terminé';
      else if (r.dist != null && r.dist > R * 1.5) why = 'trop loin';
      else if (this.booked.has(r.f.callsign) && this.settings.skipBooked) why = 'pris par un pilote';
      else if (r.ph === 'arrive' && !st.parkedArrival && o.onGround && o.gs < 1 && rt - (st.lastMoveAt ?? rt) > ARRIVED_PARKED) why = 'arrivé et garé';
      else if (st.planned && o.onGround && rt - st.planAt > PLAN_GRACE && rt - (st.lastMoveAt ?? st.planAt) > this.settings.stuckMin * 60000 && r.ph !== 'arrive') why = 'bloqué';
      if (why) { await this.remove(r.f, st, why,rt); continue; }
      if (st.removing) continue;
      // Retarder la mise en route des voisins au lieu de créer un conflit de repoussage.
      if (!st.planned && user?.onGround && o.onGround && r.dist != null && r.dist * geo.M_PER_NM < 120) continue;
      if (r.f.airportRole === 'stand') continue;
      if (!st.planned && (r.ph === 'embarquement' || r.ph === 'vol') && !this.held(r.f.from, rt)) {
        try {
          const p = this.plan(r.f);
          if (p && (!st.planRetryAt || rt >= st.planRetryAt)) {
            if (r.f.airportRole) st.planRetryAt = rt+30000;
            await this.sim.setPlan(st.objectId, p.path); st.planned = true; st.planAt = rt; st.lastMoveAt = rt; st.cruise = p.cruise; }
        } catch (e) { st.error = 'plan de vol refusé : ' + (e.message || e); }
      }
    }

    // 3. avions à créer : près du pilote, dans les bonnes phases, en respectant le maximum
    const current = rows.filter(r=>r.st?.objectId != null).sort((a,b)=>b.dist-a.dist);
    for (const r of current.slice(0, Math.max(0,current.length-this.settings.maxAi))) {
      await this.remove(r.f,r.st,'plafond de trafic',rt);
    }
    const countActive = () => [...this.state.values()].filter(st=>st.objectId != null).length;
    const claimed = new Set([...this.extraClaimed()].map(flightKey));
    const owned = new Set([...this.liveClaims()].map(flightKey));
    const localGround=r=>user?.onGround===true && Number.isFinite(r.dist) && r.dist<=5 &&
      ['parking','embarquement','arrive'].includes(r.ph) &&
      (r.ph !== 'arrive' || r.f.airportRole !== 'departure');
    const priority = r => {
      if (!localGround(r)) return 0;
      if (!r.f.airportRole) return 3;
      return r.f.airportRole === 'stand' ? 2 : 1;
    };
    const adaptive=this.settings.lowMemory && Math.max(this.workload.level,this.sim.framePressure?.state(rt).level||0);
    if(adaptive && current.length>Math.max(1,Math.floor(this.settings.maxAi*(1-adaptive*.15)))) {
      const far=current.find(r=>r.dist>25 && !r.f.lat && r.st.objectId!=null);
      if(far) await this.remove(far.f,far.st,'charge trafic',rt);
    }
    const want = rows.filter((r) => (!r.st || r.st.objectId == null) && !(r.st && r.st.noRetryUntil > rt)
      && (r.ph === 'parking' || r.ph === 'embarquement' || r.ph === 'vol' || r.ph === 'arrive') && r.dist != null && r.dist <= R
      && (!r.f.airportRole || this.canSpawnAirport(r,rt))
      && !claimed.has(flightKey(r.f.callsign)) && !(this.settings.skipBooked && this.booked.has(r.f.callsign)))
      .sort((a, b) => priority(b) - priority(a) || (Number(!!b.f.lat) - Number(!!a.f.lat)) ||
        (Number(!!a.f.airportRole) - Number(!!b.f.airportRole)) || (a.dist - b.dist));
    let active = countActive();
    let room = Math.max(0,this.settings.maxAi-active-this.extraCount());
    // Un avion lointain purement programmé peut céder sa place à un appareil local au sol.
    // Ne jamais retirer un LAT, un avion approchant, ou un objet sans télémétrie fraîche.
    let reserve = null;
    if (!room && this.settings.airportTraffic && this.settings.density>0 && rt-this.airportSlotAt>=30000) {
      reserve = want.find(r=>localGround(r) && !owned.has(flightKey(r.f.callsign)) && this.titleFor(r.f));
      const far = reserve && current.find(r=>{
        const o = live.get(r.st.objectId);
        return !r.f.lat && r.f.source==='schedule' && !r.f.airportRole && r.dist>25 &&
          o?.onGround===false && Number.isFinite(o.alt) && o.alt>10000 &&
          positionState(o,null,rt).status==='confirmed' &&
          (!Number.isFinite(r.st.observedAt) || rt-r.st.observedAt>120000) &&
          this.airports[r.f.to] && geo.nm(o,this.airports[r.f.to])>60;
      });
      if (far) {
        this.airportSlotAt=rt;
        await this.remove(far.f,far.st,'priorité au trafic proche au sol',rt);
        active=countActive();room=Math.max(0,this.settings.maxAi-active-this.extraCount());
      } else reserve=null;
    }
    this.diagnosticDetected=rows.filter(r=>!r.st || r.st.objectId==null)
      .filter(r=>r.dist!=null && r.dist<=R && ['parking','embarquement','vol','arrive'].includes(r.ph))
      .sort((a,b)=>a.dist-b.dist).slice(0,40).map(({f,ph})=>({
        airport:ph==='vol' ? null : ph==='arrive' ? f.to : f.from,
        id:f.id,callsign:f.callsign,source:f.source || (f.lat?'programme':'schedule'),status:'detected',at:rt,
        reason:claimed.has(flightKey(f.callsign))?'Indicatif déjà pris en charge':
          this.settings.skipBooked&&this.booked.has(f.callsign)?'Vol déjà pris par un pilote':
          !room?'Plafond d’avions atteint':'Horaire pertinent, sans position confirmée'
      }));
    let created = 0, attempts = 0, airportAttempt = false;
    for (const r of (reserve ? [reserve,...want.filter(x=>x!==reserve)] : want)) {
      if (room <= 0 || created >= MAX_CREATE_PER_TICK || attempts >= 5) break;
      const key=flightKey(r.f.callsign);
      if(!key || owned.has(key)) continue;
      if(adaptive && !r.f.lat && r.dist>25 &&
         active+created>=Math.max(1,Math.floor(this.settings.maxAi*(1-adaptive*.15)))) continue;
      if (r.f.airportRole && airportAttempt) continue;
      if (r.f.airportRole) airportAttempt = true;
      attempts++;
      const ok = await this.spawn(r.f, r.ph, now, rt);
      if (ok) { room--; created++; owned.add(key); }
    }
    this.observeWorkload(this.workClock()-start);
    return this.view(now, user, rt);
  }

  canSpawnAirport(r, rt) {
    if (r.f.airportRole !== 'arrival')
      return (r.ph === 'parking' || r.ph === 'embarquement') && r.dist <= 10;
    if (r.ph !== 'vol' || this.held(r.f.to,rt) || r.dist < 15 || !r.pos || !this.airports[r.f.to]) return false;
    const d = geo.nm(this.airports[r.f.to],r.pos);
    return d >= 25 && d <= ARRIVAL_WINDOW_NM+2;
  }

  plan(f) {
    const A = this.airport(f.from), B = this.airport(f.to);
    if (!A || !B) return null;
    return this.plans(f, A, B);
  }

  async spawn(f, ph, now, rt) {
    const st = this.state.get(f.id) || {};
    this.state.set(f.id, st); st.flight=f;
    st.groundAirport=ph==='vol' ? null : ph==='arrive' ? f.to : f.from;
    const m = this.titleFor(f);
    const diagnosis=(status,reason)=>this.diagnosticLog.record({id:f.id,callsign:f.callsign,
      source:f.source || (f.lat?'programme':'schedule'),airport:st.groundAirport,status,reason,at:rt});
    if (!m) { st.status = 'model'; st.error = 'aucun modèle FSLTL pour ' + (f.type || '?'); st.noRetryUntil = rt + 30 * 60000;
      diagnosis('missing_model',st.error); return false; }
    st.modelType = m.type; st.title = m.title; st.livery = m.livery; st.error = ''; st.observedAt=undefined; st.diagnosticSeenAt=undefined;
    try {
      if (ph === 'vol') {
        const p = this.plan(f);
        if (!p) return false;
        const frac = Math.min(0.97, Math.max(0.03, progress(f, now)));
        // SimConnect attend index de point + fraction du segment, pas une fraction de la route totale.
        const legs = Number.isInteger(p.waypoints) && p.waypoints>=0 ? p.waypoints+1 : 1;
        st.objectId = await this.sim.createEnroute(m.title, f.callsign, f.num || 0, p.path, frac*legs);
        st.planned = true; st.planAt = rt; st.cruise = p.cruise;
      } else if (ph === 'arrive') {
        // vol déjà arrivé : l'avion est à la porte de l'aéroport d'arrivée (il reste garé jusqu'à la fin de l'escale)
        st.objectId = await this.sim.createParked(m.title, f.callsign, f.to);
        st.planned = true; st.planAt = rt; st.parkedArrival = true;
      } else {
        st.objectId = await this.sim.createParked(m.title, f.callsign, f.from);
        st.planned = false;
      }
      st.createdAt = rt; st.seenAt = rt; st.lastMoveAt = rt; st.status = 'ai';
      (this.goodTitles = this.goodTitles || new Set()).add(m.title);
      this.diagnosticLog.forget(f.id);
      this.log('créé ' + f.callsign + ' (' + m.title + ')');
      return true;
    } catch (e) {
      st.objectId = null; st.status = 'error'; st.error = String((e && e.message) || e);
      st.noRetryUntil = rt + 10 * 60000;
      diagnosis(/pas de réponse|timeout/i.test(st.error)?'no_telemetry':'refused',st.error);
      // modèle absent du simulateur : on l'écarte et on réessaie vite avec un autre modèle (3 essais au plus)
      // (un modèle déjà créé avec succès n'est jamais écarté : l'échec vient alors d'autre chose)
      // Le simulateur répond la même chose quand il refuse pour une autre raison (en croisière, loin, en plein chargement) :
      // un modèle n'est écarté qu'après 3 échecs, et jamais s'il a déjà été créé une fois.
      if (/introuvable/.test(st.error) && !(this.goodTitles && this.goodTitles.has(m.title))) {
        this.failTitles = this.failTitles || new Map();
        const n = (this.failTitles.get(m.title) || 0) + 1;
        this.failTitles.set(m.title, n);
        if (n >= 3) {
          (this.badTitles = this.badTitles || new Set()).add(m.title);
          st.tries = (st.tries || 0) + 1;
          if (st.tries < 3) { st.noRetryUntil = rt + 5000; this.log('échec ' + f.callsign + ' : ' + m.title + ' absent du simulateur, essai avec un autre modèle'); return false; }
        }
      }
      this.log('échec ' + f.callsign + ' : ' + st.error);
      return false;
    }
  }

  async remove(f, st, why, rt=Date.now()) {
    if (st.removing || st.objectId == null) return;
    st.removing = true;
    try { await this.sim.remove(st.objectId); } catch (e) {
      st.removing = false;
      this.log('Retrait non confirmé ' + f.callsign + ' : ' + e.message);
      return;
    }
    this.log('retiré ' + f.callsign + ' : ' + why);
    this.diagnosticLog.record({id:f.id || st.flight?.id || f.callsign,callsign:f.callsign,
      source:f.source || (f.lat?'programme':'schedule'),status:'removed',reason:why,at:rt});
    st.objectId = null; st.removing = false; st.status = 'removed'; st.removedWhy = why;
    st.noRetryUntil = why === 'trop loin' ? (st.seenAt ?? rt) + 60000 : (why==='charge trafic'||why==='priorité au trafic proche au sol') ? rt+120000 : Number.MAX_SAFE_INTEGER;
  }

  async removeAll() {
    for (const [id, st] of this.state) if (st.objectId != null) { try { await this.sim.remove(st.objectId); } catch (e) { /* rien */ } st.objectId = null; }
    this.state.clear();
    this.diagnosticLog.clear(); this.diagnosticDetected=[]; this.airportSlotAt=-Infinity;
  }

  // Ce que l'interface affiche
  view(now, user, rt=Date.now()) {
    const live = this.sim.objects ? this.sim.objects() : new Map();
    const out = [];
    for (const f of this.flights) {
      if (!this.kept(f)) continue;
      const ph = phaseFor(f, now, this.airports[f.from] && this.airports[f.from].lon);
      if (ph === 'programme' && f.dep - now > 6 * 3600000) continue; // on montre les 6 prochaines heures
      const st = this.state.get(f.id);
      const o = st && st.objectId != null ? live.get(st.objectId) : null;
      if ((ph === 'termine' || f.airportRole) && !o) continue;
      let status = PHASE_LABEL[ph], kind = 'wait';
      if (o) {
        kind = 'ai';
        if (!o.onGround) status = 'En vol · FL' + String(Math.round((o.alt || 0) / 100)).padStart(3, '0');
        else if (o.gs > 3) status = 'Roulage';
        else status = st.planned ? (ph === 'arrive' ? 'Arrivé · au parking' : 'Repoussage / attente') : 'Au parking';
      } else if (this.booked.has(f.callsign) && f.lat) { status = 'Pris par un pilote'; kind = 'booked'; }
      else if (st && st.status === 'removed') { status = PHASE_LABEL[ph] + ' · retiré (' + st.removedWhy + ')'; kind = 'removed'; }
      else if (st && (st.status === 'model' || st.status === 'error')) { status = st.error; kind = 'error'; }
      const matchedLive=!!o && !o.onGround && Number.isFinite(st?.observedAt) && rt-st.observedAt>=0 && rt-st.observedAt<=120000;
      if (matchedLive) status += ' · ADS-B concordant';
      const w = this.where(f, now);
      const pos = o ? { lat: o.lat, lon: o.lon } : w.pos;
      out.push({
        id: f.id, callsign: f.callsign, source:f.source, airportRole:f.airportRole, airline: f.airline, lat: f.lat, from: f.from, to: f.to, dep: f.dep, arr: f.arr,
        type: f.type, matchedLive, typeName: (f.airportRole && st?.modelType) || f.typeName || f.type || st?.modelType, phase: ph, status, kind, title: st && st.title, livery: st && st.livery,
        pos, alt: o ? o.alt : null, dist: pos && user ? Math.round(geo.nm(user, pos)) : null, cruise: st && st.cruise
      });
    }
    return out;
  }
}

module.exports = { Engine, groundConflict };
