'use strict';
// Le chef d'orchestre : à chaque tour (toutes les quelques secondes), il regarde l'heure du simulateur
// et la position du pilote, décide quels avions doivent exister autour de lui, les crée, leur donne
// leur plan de vol au bon moment, et retire ceux qui sont arrivés, trop loin ou bloqués.
// Il ne parle au simulateur qu'à travers l'objet « sim » (voir sim.js), ce qui permet de le tester sans MSFS.
const geo = require('./geo');
const { project } = require('./sky');
const { phase, progress, PHASE_LABEL } = require('./schedule');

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
  }

  setFlights(list, nearby = []) {
    // Conserver les vols déjà présents et éviter de rejouer le même indicatif.
    const active = new Set((list || []).filter(f=>this.state.get(f.id)?.objectId != null).map(f=>f.callsign));
    const limit = Math.min(this.settings.maxAi, this.settings.maxLive ?? 8);
    const selected = nearby.filter(f=>!active.has(f.callsign) && this.kept(f) &&
      !(this.settings.skipBooked && this.booked.has(f.callsign)))
      .sort((a,b)=> Number(this.state.get(b.id)?.objectId != null) - Number(this.state.get(a.id)?.objectId != null) || a.distance-b.distance)
      .slice(0,limit);
    const current = new Set(selected.map(f=>f.callsign));
    this.flights = selected.concat((list || []).filter(f=>!current.has(f.callsign)));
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
      if (o && (!f.live || (Date.now()-o.at < 12000 && !o.onGround))) out.push({ live:!!f.live, callsign: f.callsign, lat: o.lat, lon: o.lon, alt: o.alt, gs: o.gs, onGround: o.onGround, hdg: o.hdg, track: o.track, at: o.at, from: f.from, to: f.to, isLat: f.lat, seenAt: o.at, cruise: st.cruise, arrived: st.parkedArrival });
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
    if (f.lat) return true;
    if (!this.settings.others) return false;
    const d = Math.max(0, Math.min(100, this.settings.density));
    let h = 0; for (const c of f.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return (h % 100) < d;
  }

  // Où se trouve le vol d'après son horaire ? (position estimée, utile pour savoir s'il est près du pilote)
  where(f, now, rt = Date.now()) {
    if (f.live) return { ph:'vol', pos:project(f,rt) };
    const ph = phase(f, now, this.airports[f.from] && this.airports[f.from].lon);
    const A = this.airport(f.from), B = this.airport(f.to);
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
    return this.models.pick(f.lat ? '' : f.airline, type, f.callsign, this.badTitles);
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
      this.remove(f, st, 'conflit de trajectoire au sol avec votre avion');
    }
  }

  // Un tour de décision. simNow : heure UTC du simu (ms) ; user : { lat, lon } ; realNow : heure du PC (ms)
  async tick(simNow, user, realNow) {
    const now = simNow, rt = realNow ?? Date.now();
    const R = this.settings.radiusNm;
    const live = this.sim.objects ? this.sim.objects() : new Map(); // objectId → { lat, lon, alt, gs, onGround, seen }

    // Retirer les contacts expirés, y compris si le rayon ou la densité a changé.
    const keep = new Set(this.flights.filter(f=>this.kept(f)).map(f=>f.id));
    for (const [id, st] of this.state) {
      if (keep.has(id)) continue;
      if (st.objectId != null) await this.remove(st.flight || {callsign:id}, st, 'hors sélection');
      if (st.objectId == null) this.state.delete(id);
    }
    // 1. évaluer chaque vol
    const rows = [];
    for (const f of this.flights) {
      if (!this.kept(f)) continue;
      const st = this.state.get(f.id);
      const w = this.where(f, now, rt);
      let dist = null;
      if (st && st.objectId != null && live.get(st.objectId)) { const o = live.get(st.objectId); dist = user ? geo.nm(user, o) : null; }
      else if (w.pos && user) dist = geo.nm(user, w.pos);
      rows.push({ f, st, ph: w.ph, dist });
    }

    // 2. avions existants : faut-il les retirer ? leur donner le plan de vol ?
    for (const r of rows) {
      const st = r.st;
      if (!st || st.objectId == null) continue;
      const o = live.get(st.objectId);
      if (!o) {
        if (rt - (st.seenAt ?? st.createdAt) > GONE_AFTER) await this.remove(r.f, st, 'disparu du simulateur');
        continue;
      }
      if (r.f.live) {
        const f = r.f;
        if (o.onGround || rt-o.at > 15000 || geo.nm(o,project(f,rt)) > 12 ||
            (r.dist < 1.5 && Math.abs(user.alt-o.alt) < 1200)) {
          await this.remove(f,st,'position OpenSky divergente ou trop proche');
          continue;
        }
        if (rt-st.guided >= 30000 || st.stamp !== f.stamp) {
          try { this.guide(f,st,rt); }
          catch (err) { await this.remove(f,st,'guidage indisponible'); continue; }
        }
      }
      st.seenAt = rt;
      if (o.gs > 3 || !o.onGround) st.lastMoveAt = rt;
      let why = '';
      if (r.ph === 'termine' || r.ph === 'programme') why = 'terminé';
      else if (r.dist != null && r.dist > R * 1.5) why = 'trop loin';
      else if (this.booked.has(r.f.callsign) && this.settings.skipBooked) why = 'pris par un pilote';
      else if (r.ph === 'arrive' && !st.parkedArrival && o.onGround && o.gs < 1 && rt - (st.lastMoveAt ?? rt) > ARRIVED_PARKED) why = 'arrivé et garé';
      else if (st.planned && o.onGround && rt - st.planAt > PLAN_GRACE && rt - (st.lastMoveAt ?? st.planAt) > this.settings.stuckMin * 60000 && r.ph !== 'arrive') why = 'bloqué';
      if (why) { await this.remove(r.f, st, why); continue; }
      if (st.removing) continue;
      // Retarder la mise en route des voisins au lieu de créer un conflit de repoussage.
      if (!st.planned && user?.onGround && o.onGround && r.dist != null && r.dist * geo.M_PER_NM < 120) continue;
      if (!st.planned && (r.ph === 'embarquement' || r.ph === 'vol') && !this.held(r.f.from, rt)) {
        try {
          const p = this.plan(r.f);
          if (p) { await this.sim.setPlan(st.objectId, p.path); st.planned = true; st.planAt = rt; st.lastMoveAt = rt; st.cruise = p.cruise; }
        } catch (e) { st.error = 'plan de vol refusé : ' + (e.message || e); }
      }
    }

    // 3. avions à créer : près du pilote, dans les bonnes phases, en respectant le maximum
    const current = rows.filter(r=>r.st?.objectId != null).sort((a,b)=>b.dist-a.dist);
    for (const r of current.slice(0, Math.max(0,current.length-this.settings.maxAi))) {
      await this.remove(r.f,r.st,'plafond de trafic');
    }
    const active = [...this.state.values()].filter(st=>st.objectId != null).length;
    let room = Math.max(0, this.settings.maxAi - active);
    const want = rows.filter((r) => (!r.st || r.st.objectId == null) && !(r.st && r.st.noRetryUntil > rt)
      && (r.ph === 'parking' || r.ph === 'embarquement' || r.ph === 'vol' || r.ph === 'arrive') && r.dist != null && r.dist <= R
      && (!r.f.live || r.dist >= 3 || Math.abs(user.alt-r.f.alt) >= 1500)
      && !(this.settings.skipBooked && this.booked.has(r.f.callsign)))
      .sort((a, b) => (Number(!!b.f.lat) - Number(!!a.f.lat)) || (Number(!!b.f.live)-Number(!!a.f.live)) || (a.dist - b.dist));
    let created = 0, attempts = 0, liveAttempted = false;
    for (const r of want) {
      if (room <= 0 || created >= MAX_CREATE_PER_TICK || attempts >= 5) break;
      if (r.f.live && liveAttempted) continue;
      if (r.f.live) liveAttempted = true;
      attempts++;
      const ok = await this.spawn(r.f, r.ph, now, rt);
      if (ok) { room--; created++; }
    }
    return this.view(now, user);
  }

  plan(f) {
    const A = this.airport(f.from), B = this.airport(f.to);
    if (!A || !B) return null;
    return this.plans(f, A, B);
  }

  guide(f,st,rt) {
    this.sim.guideLive(st.objectId,project(f,rt+120000),f.kt);
    st.guided=rt; st.stamp=f.stamp;
  }

  async spawn(f, ph, now, rt) {
    const st = this.state.get(f.id) || {};
    this.state.set(f.id, st); st.flight=f;
    const m = this.titleFor(f);
    if (!m) { st.status = 'model'; st.error = 'aucun modèle FSLTL pour ' + (f.type || '?'); st.noRetryUntil = rt + 30 * 60000; return false; }
    st.modelType = m.type; st.title = m.title; st.livery = m.livery; st.error = '';
    try {
      if (f.live) {
        const pos=project(f,rt);
        const id=await this.sim.createLive(m.title,f.callsign,pos,f.track,f.kt);
        if (this.state.get(f.id) !== st || this.settings.traffic === false || this.settings.liveSky === false || !this.settings.others) {
          await this.sim.remove(id); return false;
        }
        st.objectId=id; st.planned=true; st.planAt=rt;
        try { this.guide(f,st,rt); }
        catch (err) { await this.sim.remove(id); throw err; }
      } else if (ph === 'vol') {
        const p = this.plan(f);
        if (!p) return false;
        const frac = Math.min(0.97, Math.max(0.03, progress(f, now)));
        st.objectId = await this.sim.createEnroute(m.title, f.callsign, f.num || 0, p.path, frac);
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
      this.log('créé ' + f.callsign + ' (' + m.title + ')');
      return true;
    } catch (e) {
      st.objectId = null; st.status = 'error'; st.error = String((e && e.message) || e);
      st.noRetryUntil = rt + 10 * 60000;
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

  async remove(f, st, why) {
    if (st.removing || st.objectId == null) return;
    st.removing = true;
    try { await this.sim.remove(st.objectId); } catch (e) {
      st.removing = false;
      this.log('Retrait non confirmé ' + f.callsign + ' : ' + e.message);
      return;
    }
    this.log('retiré ' + f.callsign + ' : ' + why);
    st.objectId = null; st.removing = false; st.status = 'removed'; st.removedWhy = why;
    st.noRetryUntil = f.live ? Date.now()+60000 : Number.MAX_SAFE_INTEGER; // un vol retiré ne réapparaît pas
  }

  async removeAll() {
    for (const [id, st] of this.state) if (st.objectId != null) { try { await this.sim.remove(st.objectId); } catch (e) { /* rien */ } st.objectId = null; }
    this.state.clear();
  }

  // Ce que l'interface affiche
  view(now, user) {
    const live = this.sim.objects ? this.sim.objects() : new Map();
    const out = [];
    for (const f of this.flights) {
      if (!this.kept(f)) continue;
      const ph = f.live ? 'vol' : phase(f, now, this.airports[f.from] && this.airports[f.from].lon);
      if (ph === 'programme' && f.dep - now > 6 * 3600000) continue; // on montre les 6 prochaines heures
      if (ph === 'termine') continue;
      const st = this.state.get(f.id);
      const o = st && st.objectId != null ? live.get(st.objectId) : null;
      let status = f.live ? 'Détecté' : PHASE_LABEL[ph], kind = 'wait';
      if (o && (!f.live || (!o.onGround && Date.now()-o.at < 12000))) {
        kind = 'ai';
        if (!o.onGround) status = 'En vol · FL' + String(Math.round((o.alt || 0) / 100)).padStart(3, '0');
        else if (o.gs > 3) status = 'Roulage';
        else status = st.planned ? (ph === 'arrive' ? 'Arrivé · au parking' : 'Repoussage / attente') : 'Au parking';
      } else if (this.booked.has(f.callsign) && f.lat) { status = 'Pris par un pilote'; kind = 'booked'; }
      else if (st && st.status === 'removed') { status = PHASE_LABEL[ph] + ' · retiré (' + st.removedWhy + ')'; kind = 'removed'; }
      else if (st && (st.status === 'model' || st.status === 'error')) { status = st.error; kind = 'error'; }
      const w = this.where(f, now);
      const pos = o ? { lat: o.lat, lon: o.lon } : w.pos;
      out.push({
        live: !!f.live, id: f.id, callsign: f.callsign, airline: f.airline, lat: f.lat, from: f.from, to: f.to, dep: f.dep, arr: f.arr,
        type: f.type, typeName: f.typeName || f.type || st?.modelType, phase: ph, status, kind, title: st && st.title, livery: st && st.livery,
        pos, alt: o ? o.alt : null, dist: pos && user ? Math.round(geo.nm(user, pos)) : null, cruise: st && st.cruise
      });
    }
    return out;
  }
}

module.exports = { Engine, groundConflict };
