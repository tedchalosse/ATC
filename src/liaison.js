'use strict';
// Liaison avec le logiciel Copilote (sur le même PC).
// Le copilote lit ici ce que le contrôle vient d'autoriser (niveau, transpondeur, poste…)
// et peut faire une demande à votre place (niveau, descente), comme le pilote qui surveille.
// Écoute uniquement sur 127.0.0.1 : rien n'est accessible depuis un autre ordinateur.

const http = require('http');

const PORT = 47820;

class Liaison {
  constructor({ ctl, version, log, clearanceAudio = null }) {
    this.ctl = ctl;
    this.clearanceAudio = clearanceAudio;
    this.version = version;
    this.log = log || (() => {});
    this.lastSeen = 0;
    this.server = null;
  }

  get connected() { return Date.now() - this.lastSeen < 5000; }

  start() {
    this.server = http.createServer((req, res) => this.handle(req, res));
    this.server.on('error', (e) => this.log('Liaison copilote indisponible : ' + e.message));
    this.server.listen(PORT, '127.0.0.1', () => this.log('Liaison copilote prête (port ' + PORT + ')'));
  }

  stop() { if (this.server) this.server.close(); }

  reply(res, code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  }

  // ATIS de l'arrivée (pour que le copilote contrôle la page PERF APPR) : recalculé toutes les 10 s au plus
  arrAtis(arrival) {
    const ctl = this.ctl;
    if (!ctl.plan) return null;
    const rwy = arrival?.rwy || null;
    const key = JSON.stringify([ctl.plan.callsign, ctl.plan.origin?.icao, ctl.plan.dest?.icao,
      ctl.plan.generatedAt, rwy]);
    if (this._arrKey === key && this._arrAt && Date.now() - this._arrAt < 10000) return this._arr;
    let out = null;
    try {
      const a = ctl.atis('arr'), w = ctl.weather('arr');
      if (a && w) out = { letter: a.letter, rwy, qnh: w.qnh || null, temp: w.temp != null ? Math.round(w.temp) : null,
        wind: w.wind && w.wind.dir != null ? { dir: Math.round(w.wind.dir), kt: Math.round(w.wind.kt || 0) } : null };
    } catch (e) { out = null; }
    this._arr = out; this._arrAt = Date.now(); this._arrKey = key;
    return out;
  }

  etat() {
    const ctl = this.ctl;
    const v = ctl.view();
    const last = ctl.lastToUser;
    const trafficPlan = this.trackerDeparture();
    return {
      app: 'ATC', version: this.version,
      plan: v.plan ? { callsign: v.plan.callsign, origin: v.plan.origin && v.plan.origin.icao, dest: v.plan.dest && v.plan.dest.icao } : null,
      phase: v.phase, station: v.station ? { name: v.station.name, freq: v.station.freq } : null,
      // le code transpondeur n'est donné qu'avec la clearance (avant, l'équipage ne le connaît pas)
      squawk: v.phase === 'noplan' || v.phase === 'gate' ? null : v.squawk, clearedFt: v.clearedFt, clearedLevel: v.clearedLevel, expect: v.expect,
      stepOffer: v.stepOffer, depRwy: trafficPlan.departure?.rwy || null, arrRwy: trafficPlan.arrival?.rwy || null,
      runwayAssignment: { dep: trafficPlan.departure, arr: trafficPlan.arrival,
        ...(trafficPlan.arrivalUnavailable ? { arrivalUnavailable: trafficPlan.arrivalUnavailable } : {}) },
      depQnh: (ctl.weather('dep') || {}).qnh || null, arrQnh: (ctl.weather('arr') || {}).qnh || null,
      lastAtc: last ? { at: last.at, station: last.station, text: last.text } : null,
      arrAtis: this.arrAtis(trafficPlan.arrival),
      initialClearanceAudio: this.clearanceAudio?.view() ?? null,
    };
  }

  trackerDeparture() {
    const { plan, clearanceDeparture: c, clearancePlan: p, flags } = this.ctl;
    // Never use an estimated runway or a clearance recorded for an earlier OFP.
    const sameOfp = x => !!plan && !!x && (plan.generatedAt || null) === x.generatedAt &&
      plan.callsign === x.callsign && plan.origin?.icao === x.origin && plan.dest?.icao === x.dest;
    const a = flags?.trackerArrival;
    const usable = (role, rwy) => !this.ctl.usableRunway || this.ctl.usableRunway(role, rwy);
    return { app: 'ATC', schema: 1,
      departure: sameOfp(p) && c?.rwy && usable('dep', c.rwy)
        ? { ...p, rwy: c.rwy, sid: c.sid || '', ...(c.source ? { source: c.source } : {}) } : null,
      arrival: sameOfp(a) && usable('arr', a.rwy) ? a : null,
      ...(sameOfp(a) && !usable('arr', a.rwy) ? { arrivalUnavailable: {
        callsign: a.callsign, origin: a.origin, dest: a.dest, generatedAt: a.generatedAt, rwy: a.rwy } } : {}),
    };
  }

  trackerTaxiDeparture() {
    const {plan, phase, lastUser, taxiRoute:route, taxiRunway:rwy, depRwy, dep} = this.ctl;
    if (!plan || !['taxi','holding','takeoff'].includes(phase) || lastUser?.onGround !== true ||
        !Number.isFinite(lastUser.at) || Math.abs(Date.now()-lastUser.at)>4000 ||
        route?.source !== 'msfs' || !rwy || depRwy?.name !== rwy || dep?.icao !== plan.origin?.icao ||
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
    if (!plan || phase !== 'parking' || !lastUser?.onGround || route?.source !== 'msfs' ||
        (lastUser.at != null && Math.abs(Date.now() - lastUser.at) > 4000) ||
        !route.standPos || !Array.isArray(route.points) || !route.points.length ||
        route.points.length > 500 || route.names.length !== route.points.length - 1) return null;
    const point = p => ({ lat: +p.lat.toFixed(7), lon: +p.lon.toFixed(7) });
    const pos = point(route.standPos);
    const nearby = this.ctl.taxiNet('arr')?.mapGeometry()?.paths || [];
    // Le plan de fond est issu de la scène, pas du parking OSM. Réponse bornée pour IPC.
    const ways = nearby.filter(w => Math.abs(w.a.lat - pos.lat) < .035 && Math.abs(w.a.lon - pos.lon) < .055).slice(0, 180).map(w => {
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
    if (req.method === 'GET' && url === '/tracker/departure') return this.reply(res, 200, this.trackerDeparture());
    if (req.method === 'GET' && url === '/tracker/taxi-departure') return this.reply(res, 200, this.trackerTaxiDeparture());
    if (req.method === 'GET' && url === '/tracker/taxi-arrival') return this.reply(res, 200, this.trackerTaxiArrival());
    if (req.method === 'GET' && url === '/copilote/etat') {
      if (!this.connected) this.log('Copilote relié');
      this.lastSeen = Date.now();
      return this.reply(res, 200, this.etat());
    }
    if (req.method === 'POST' && url === '/copilote/demande') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 2000) req.destroy(); });
      req.on('end', () => {
        let d = {};
        try { d = JSON.parse(body || '{}'); } catch (e) { return this.reply(res, 400, { error: 'JSON invalide' }); }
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
