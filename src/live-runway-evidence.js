'use strict';

const RW = require('./runways');
const WINDOW_MS = 12 * 60 * 1000;
const FRESH_SAMPLE_MS = 4 * 60 * 1000;
const ROLES = ['dep', 'arr'];
const VALID_RUNWAY = /^(0[1-9]|[12][0-9]|3[0-6])[LRC]?$/;

class RunwayEvidence {
  constructor() { this.reset(); }
  reset() { this.airports = new Map(); }
  ingest(icao, votes, ts, now = Date.now()) {
    if (!/^[A-Z0-9]{4}$/.test(icao) || !votes || !Number.isFinite(ts) || ts > now || now - ts > FRESH_SAMPLE_MS) return;
    let a = this.airports.get(icao);
    if (!a) {
      if (this.airports.size >= 8) this.airports.delete(this.airports.keys().next().value);
      this.airports.set(icao, a = { sample: -Infinity, dep: new Map(), arr: new Map() });
    }
    if (ts <= a.sample) return;
    a.sample = ts;
    for (const role of ROLES) {
      const byAircraft = a[role];
      for (const [id, v] of byAircraft) if (now - v.at > WINDOW_MS) byAircraft.delete(id);
      const positions = new Map();
      for (const [runway, ids] of Object.entries(votes[role] || {})) {
        if (!VALID_RUNWAY.test(runway) || !Array.isArray(ids)) continue;
        for (const id of ids) {
          if (!/^[a-f0-9]{6}$/i.test(id)) continue;
          const hex = id.toLowerCase();
          if (!positions.has(hex)) positions.set(hex, runway);
          else if (positions.get(hex) !== runway) positions.set(hex, null);
        }
      }
      for (const [id, runway] of positions) {
        if (!runway) { byAircraft.delete(id); continue; }
        if (byAircraft.size >= 500 && !byAircraft.has(id)) byAircraft.delete(byAircraft.keys().next().value);
        byAircraft.set(id, { runway, at: ts });
      }
    }
  }
  get(icao, role, now = Date.now()) {
    const a = this.airports.get(icao);
    if (!a || !ROLES.includes(role) || now < a.sample || now - a.sample > FRESH_SAMPLE_MS) return null;
    const counts = new Map();
    for (const { runway, at } of a[role].values()) {
      if (at > now || now - at > WINDOW_MS) continue;
      const v = counts.get(runway) || { runway, count: 0, at: 0 };
      v.count++; v.at = Math.max(v.at, at); counts.set(runway, v);
    }
    const ordered = [...counts.values()].sort((x, y) => y.count - x.count);
    const top = ordered[0], next = ordered[1];
    // Éviter d'imposer une piste sur un avion isolé, sur égalité ou sur une ancienne configuration.
    if (!top || top.count < 2 || now - top.at > FRESH_SAMPLE_MS ||
        (next && (top.count - next.count < 2 || top.count < next.count * 1.5))) return null;
    return top;
  }
}

function eligibleRunway(apt, obs, wind, closed) {
  if (!apt || !obs) return null;
  const all = RW.ends(apt.runways);
  const shut = RW.closedSet(closed, all);
  const open = all.filter(e => !shut.has(e.name));
  const min = open.some(e => e.lengthM >= 1500) ? 1500 : 0;
  const e = open.find(e => e.name === obs.runway && e.lengthM >= min);
  if (!e) return null;
  const known = Number.isFinite(wind?.dir) && Number.isFinite(wind?.kt) && wind.kt >= 0;
  if (known && RW.headwind(e, wind) < -3) return null;
  return e;
}
module.exports = { RunwayEvidence, eligibleRunway, WINDOW_MS, FRESH_SAMPLE_MS };
