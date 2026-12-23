'use strict';
// Liaison avec le logiciel Copilote (sur le même PC).
// Le copilote lit ici ce que le contrôle vient d'autoriser (niveau, transpondeur, poste…)
// et peut faire une demande à votre place (niveau, descente), comme le pilote qui surveille.
// Écoute uniquement sur 127.0.0.1 : rien n'est accessible depuis un autre ordinateur.

const http = require('http');

const PORT = 47820;

class Liaison {
  constructor({ ctl, version, log, clearanceAudio = null, isLive = null, chartsTraffic = null, now = Date.now }) {
    this.ctl = ctl;
    this.clearanceAudio = clearanceAudio;
    this.chartsTraffic=chartsTraffic;
    this.version = version;
    this.log = log || (() => {});
    this.lastSeen = 0;
    this.now = now;
    // Facultatif uniquement pour les anciens tests/consommateurs internes. Le vrai
    // processus Electron fournit l'état SimConnect et exige une trame récente.
    this.isLive = isLive;
    this.lastPoll = null;
    this.liveUnavailable = false;
    this.messageNotBefore = -Infinity;
    this.server = null;
  }

  get connected() { return this.lastPoll != null && this.now() - this.lastSeen >= 0 && this.now() - this.lastSeen < 5000; }

  identity() {
    const p = this.ctl.plan;
    return p ? { callsign:p.callsign, origin:p.origin?.icao, dest:p.dest?.icao,
      generatedAt:p.generatedAt || null } : null;
  }

  rotationKey() {
    // Une demande issue d'une piste ou d'une approche remplacée doit être relue.
    const a=this.trackerDeparture();
    return JSON.stringify([this.ctl.flightRevision ?? null, this.identity(),
      a.departure?.rwy, a.departure?.sid, a.departureUnavailable?.rwy,
      a.arrival?.rwy, a.arrival?.status, a.arrival?.star, a.arrivalUnavailable?.rwy]);
  }

  invalidateLive() {
    if (this.liveUnavailable) return;
    this.liveUnavailable=true;
    this.lastPoll=null;
    this.messageNotBefore=this.now();
    this._arrKey=null;
  }

  freshTelemetry() {
    if (!this.isLive) return true;
    const at = this.ctl.lastUser?.at, age = this.now() - at;
    return !!this.isLive() && Number.isFinite(at) && age >= 0 && age <= 4000;
  }

  start() {
    this.server = http.createServer((req, res) => this.handle(req, res));
    this.server.on('error', (e) => this.log('Liaison copilote indisponible : ' + e.message));
    this.server.listen(PORT, '127.0.0.1', () => this.log('Liaison copilote prête (port ' + PORT + ')'));
  }

  stop() { if (this.server) this.server.close(); }

  reply(res, code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control':'no-store' });
    res.end(JSON.stringify(obj));
  }

  // ATIS de l'arrivée (pour que le copilote contrôle la page PERF APPR) : recalculé toutes les 10 s au plus
  arrAtis(arrival) {
    const ctl = this.ctl;
    if (!ctl.plan) return null;
    const rwy = arrival?.rwy || null;
    const key = JSON.stringify([ctl.plan.callsign, ctl.plan.origin?.icao, ctl.plan.dest?.icao,
      ctl.plan.generatedAt, ctl.flightRevision, rwy]);
    if (this._arrKey === key && this._arrAt && this.now() - this._arrAt >= 0 && this.now() - this._arrAt < 10000) return this._arr;
    let out = null;
    try {
      const a = ctl.atis('arr'), w = ctl.weather('arr');
      if (a && w) out = { letter: a.letter, rwy, qnh: w.qnh || null, temp: w.temp != null ? Math.round(w.temp) : null,
        wind: w.wind && w.wind.dir != null ? { dir: Math.round(w.wind.dir), kt: Math.round(w.wind.kt || 0) } : null };
    } catch (e) { out = null; }
    this._arr = out; this._arrAt = this.now(); this._arrKey = key;
    return out;
  }

  etat() {
    const ctl = this.ctl;
    const v = ctl.view();
    const live = this.freshTelemetry();
    if (live) this.liveUnavailable=false; else this.invalidateLive();
    const identity = this.identity();
    const trafficPlan = this.trackerDeparture();
    const depUnavailable = !!trafficPlan.departureUnavailable &&
      ['gate','cleared','push','taxi','holding','takeoff'].includes(v.phase);
    const invalidated = depUnavailable || !!trafficPlan.arrivalUnavailable;
    const last = live && !invalidated && ctl.lastToUser?.at>=this.messageNotBefore ? ctl.lastToUser : null;
    const audio = this.clearanceAudio?.view() ?? null;
    return {
      app: 'ATC', version: this.version,
      plan: v.plan ? identity : null,
      // Champs supplémentaires compatibles avec les lecteurs schema=1 historiques.
      snapshot: { observedAt:this.now(), rotation:ctl.flightRevision ?? null, telemetryFresh:live },
      phase: v.phase, station: v.station ? { name: v.station.name, freq: v.station.freq } : null,
      // le code transpondeur n'est donné qu'avec la clearance (avant, l'équipage ne le connaît pas)
      squawk: live && v.phase !== 'noplan' && v.phase !== 'gate' && trafficPlan.departure ? v.squawk : null,
      clearedFt: live && !depUnavailable ? v.clearedFt : null,
      clearedLevel: live && !depUnavailable ? v.clearedLevel : null,
      descentClearance: live && !invalidated && ['descent','approach'].includes(v.phase) &&
        ctl.flags?.descentAssignment?.ft===v.clearedFt
        ? {ft:ctl.flags.descentAssignment.ft,mode:ctl.flags.descentAssignment.mode,at:ctl.flags.descentAssignment.at}:null,
      expect: live ? v.expect : null,
      stepOffer: live ? v.stepOffer : null, depRwy: trafficPlan.departure?.rwy || null, arrRwy: trafficPlan.arrival?.rwy || null,
      runwayAssignment: { dep: trafficPlan.departure, arr: trafficPlan.arrival,
        ...(trafficPlan.departureUnavailable ? { departureUnavailable:trafficPlan.departureUnavailable } : {}),
        ...(trafficPlan.arrivalUnavailable ? { arrivalUnavailable: trafficPlan.arrivalUnavailable } : {}) },
      depQnh: live ? (ctl.weather('dep') || {}).qnh || null : null, arrQnh: live ? (ctl.weather('arr') || {}).qnh || null : null,
      lastAtc: last ? { at: last.at, station: last.station, text: last.text } : null,
      arrAtis: live ? this.arrAtis(trafficPlan.arrival) : null,
      initialClearanceAudio: live && trafficPlan.departure && audio?.at>=this.messageNotBefore ? audio : null,
    };
  }

  trackerDeparture() {
    if(this.ctl.plan) this.ctl.runways?.();
    const { plan, clearanceDeparture: c, clearancePlan: p, flags } = this.ctl;
    // Never use an estimated runway or a clearance recorded for an earlier OFP.
    const sameOfp = x => !!plan && !!x && (plan.generatedAt || null) === x.generatedAt &&
      plan.callsign === x.callsign && plan.origin?.icao === x.origin && plan.dest?.icao === x.dest;
    const a = flags?.trackerArrival;
    const usable = (role, rwy) => !this.ctl.usableRunway || this.ctl.usableRunway(role, rwy);
    const departureOk = sameOfp(p) && c?.rwy && usable('dep', c.rwy);
    const arrivalOk = sameOfp(a) && usable('arr', a.rwy) &&
      (!this.ctl.arrivalRunway || this.ctl.arrivalRunway() === a.rwy);
    return { app: 'ATC', schema: 1,
      departure: departureOk
        ? { ...p, rwy: c.rwy, sid: c.sid || '', ...(c.source ? { source: c.source } : {}) } : null,
      ...(sameOfp(p) && c?.rwy && !departureOk ? { departureUnavailable:{ ...p, rwy:c.rwy } } : {}),
      arrival: arrivalOk ? a : null,
      ...(sameOfp(a) && !arrivalOk ? { arrivalUnavailable: {
        callsign: a.callsign, origin: a.origin, dest: a.dest, generatedAt: a.generatedAt, rwy: a.rwy } } : {}),
    };
  }

  trackerTaxiDeparture() {
    const {plan, phase, lastUser, taxiRoute:route, taxiRunway:rwy, depRwy, dep} = this.ctl;
    if (!plan || !['taxi','holding','takeoff'].includes(phase) || lastUser?.onGround !== true ||
        !Number.isFinite(lastUser.at) || Math.abs(this.now()-lastUser.at)>4000 ||
        !this.freshTelemetry() || route?.source !== 'msfs' || !rwy || depRwy?.name !== rwy || dep?.icao !== plan.origin?.icao ||
        (this.ctl.usableRunway && !this.ctl.usableRunway('dep',rwy)) || !Array.isArray(route.scenePoints) ||
        route.scenePoints.length<2 || route.scenePoints.length>500 || !Array.isArray(route.sceneNames) ||
        route.sceneNames.length!==route.scenePoints.length-1 || !Array.isArray(route.via) ||
        typeof route.holdingConfirmed !== 'boolean') return null;
    const valid = p => Number.isFinite(p?.lat) && Number.isFinite(p?.lon) && Math.abs(p.lat)<=90 && Math.abs(p.lon)<=180;
    if (!valid(depRwy.threshold) || !route.scenePoints.every(valid)) return null;
    const point = p => ({lat:+p.lat.toFixed(7),lon:+p.lon.toFixed(7)});
    const pts = route.scenePoints.map(point);
    // Inclure les raccords du trajet même si l'aéroport est immense ; pas de connexion inventée jusqu'à l'avion.
    const nearby = this.ctl.taxiNet('dep')?.mapGeometry()?.paths || [];
    const key = p => p.lat.toFixed(7)+','+p.lon.toFixed(7);
    const routeKeys = new Set(pts.map(key));
    const dist = p => Math.hypot((p.lat-lastUser.lat)*110540,(p.lon-lastUser.lon)*111320*Math.cos(lastUser.lat*Math.PI/180));
    const ways = nearby.filter(w=>valid(w.a)&&valid(w.b))
      .sort((a,b)=>Number(routeKeys.has(key(b.a))&&routeKeys.has(key(b.b)))-Number(routeKeys.has(key(a.a))&&routeKeys.has(key(a.b))) ||
        Math.min(dist(a.a),dist(a.b))-Math.min(dist(b.a),dist(b.b))).slice(0,200).map(w=>{
          const a=point(w.a), b=point(w.b);
          return {k:w.parking?'lane':'twy',ref:w.name||'',g:[[a.lat,a.lon],[b.lat,b.lon]]};
      });
    const pairs = new Set();
    for(const end of require('./runways').ends(dep.runways)){
      if(pairs.has(end.pair)||!valid(end.threshold)||!valid(end.end))continue;
      pairs.add(end.pair);
      const a=point(end.threshold),b=point(end.end);
      ways.push({k:'rwy',ref:end.pair,g:[[a.lat,a.lon],[b.lat,b.lon]]});
    }
    return {app:'ATC',schema:1,source:'msfs',callsign:plan.callsign,origin:plan.origin.icao,
      dest:plan.dest.icao,generatedAt:plan.generatedAt||null,rwy,threshold:point(depRwy.threshold),
      holdingConfirmed:route.holdingConfirmed,points:pts,names:route.sceneNames,via:route.via,ways};
  }

  trackerTaxiArrival() {
    const { plan, phase, lastUser, taxiRoute: route } = this.ctl;
    if (!plan || phase !== 'parking' || lastUser?.onGround !== true || route?.source !== 'msfs' ||
        !this.freshTelemetry() || !Number.isFinite(lastUser.at) || Math.abs(this.now() - lastUser.at) > 4000 ||
        this.ctl.arr?.icao !== plan.dest?.icao || !Array.isArray(route.names) ||
        !route.standPos || !Array.isArray(route.points) || !route.points.length ||
        route.points.length > 500 || route.names.length !== route.points.length - 1) return null;
    const valid = p => Number.isFinite(p?.lat) && Number.isFinite(p?.lon) && Math.abs(p.lat)<=90 && Math.abs(p.lon)<=180;
    if (!valid(route.standPos) || !route.points.every(valid)) return null;
    const point = p => ({ lat: +p.lat.toFixed(7), lon: +p.lon.toFixed(7) });
    const pos = point(route.standPos);
    const nearby = this.ctl.taxiNet('arr')?.mapGeometry()?.paths || [];
    // Le plan de fond est issu de la scène, pas du parking OSM. Réponse bornée pour IPC.
    const ways = nearby.filter(w => valid(w.a) && valid(w.b) && Math.abs(w.a.lat - pos.lat) < .035 && Math.abs(w.a.lon - pos.lon) < .055).slice(0, 180).map(w => {
      const a = point(w.a), b = point(w.b);
      return { k: w.parking ? 'lane' : 'twy', ref: w.name, g: [[a.lat, a.lon], [b.lat, b.lon]] };
    });
    return { app: 'ATC', schema: 1, source: 'msfs', callsign: plan.callsign, origin: plan.origin.icao,
      dest: plan.dest.icao, generatedAt: plan.generatedAt || null,
      stand: route.stand, standPos: pos, standLinked: route.standLinked, gate: route.gate,
      points: route.points.map(point), names: route.names, ways };
  }

  handle(req, res) {
    // pas d'accès depuis une page web (seul le logiciel Copilote appelle la liaison)
    if (req.headers.origin) return this.reply(res, 403, { error: 'refusé' });
    const url = (req.url || '').split('?')[0];
    // Fixed local address prevents browser DNS-rebinding Host tricks. No Copilote
    // connection side effect, no command, and no external source query.
    if (req.method === 'GET' && url === '/tracker/traffic') {
      if(req.headers.host!=='127.0.0.1:'+PORT||req.socket?.remoteAddress!=='127.0.0.1')
        return this.reply(res,403,{error:'refusé'});
      try {
        const {meta}=require('./tracker-traffic');
        const live=typeof this.isLive==='function'&&this.freshTelemetry();
        return this.reply(res,200,live&&typeof this.chartsTraffic==='function'?this.chartsTraffic():meta('stale'));
      }catch{return this.reply(res,503,{error:'indisponible'});}
    }
    if (req.method === 'GET' && url === '/tracker/departure') return this.reply(res, 200, this.trackerDeparture());
    if (req.method === 'GET' && url === '/tracker/taxi-departure') return this.reply(res, 200, this.trackerTaxiDeparture());
    if (req.method === 'GET' && url === '/tracker/taxi-arrival') return this.reply(res, 200, this.trackerTaxiArrival());
    if (req.method === 'GET' && url === '/copilote/etat') {
      if (!this.connected) this.log('Copilote relié');
      const state = this.etat();
      this.lastSeen = this.now();
      this.lastPoll = { key:this.rotationKey(), at:this.lastSeen, live:state.snapshot.telemetryFresh };
      return this.reply(res, 200, state);
    }
    if (req.method === 'POST' && url === '/copilote/demande') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 2000) req.destroy(); });
      req.on('end', () => {
        let d = {};
        try { d = JSON.parse(body || '{}'); } catch (e) { return this.reply(res, 400, { error: 'JSON invalide' }); }
        // Les versions actuelles envoient kind/fl uniquement. Elles doivent avoir
        // lu l'état de cette même rotation depuis moins de cinq secondes.
        const p = this.lastPoll, age = p ? this.now() - p.at : Infinity;
        const identity = this.identity();
        if (!d || typeof d !== 'object' || Array.isArray(d))
          return this.reply(res,400,{error:'Demande invalide'});
        if (!identity || !p?.live || !this.freshTelemetry() || p.key !== this.rotationKey() || age < 0 || age >= 5000 ||
            (d.flight != null && (!d.flight || ['callsign','origin','dest','generatedAt'].some(k=>d.flight[k] !== identity[k]))) ||
            (d.rotation != null && d.rotation !== this.ctl.flightRevision)) {
          return this.reply(res,409,{ok:false,error:'État ATC expiré ou autre vol ; actualisez la liaison'});
        }
        const fl = Number(d.fl);
        const r = this.ctl.copiloteDemande(String(d.kind || ''), Number.isFinite(fl) && fl >= 10 && fl <= 600 ? Math.round(fl) : null);
        this.log('Copilote : demande ' + d.kind + (d.fl ? ' FL' + d.fl : ''));
        if (this.onChange) this.onChange();
        return this.reply(res, r && r.ok ? 200 : 409, r || { ok: false });
      });
      return undefined;
    }
    return this.reply(res, 404, { error: 'inconnu' });
  }
}

module.exports = { Liaison, PORT };
