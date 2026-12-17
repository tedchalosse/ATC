'use strict';

const RW = require('./runways');
const geo = require('./geo');
// readsb aircraft.json: track is true ground track, altitude ft, rates ft/min,
// gs knots, seen_pos seconds. https://github.com/wiedehopf/readsb/blob/dev/README-json.md
// Admissible evidence for MSFS only; not a runway assignment or an ATIS.
const validPoint = p => Number.isFinite(p?.lat) && Math.abs(p.lat) <= 90 &&
  Number.isFinite(p?.lon) && Math.abs(p.lon) <= 180;
const idOf = p => typeof p?.hex === 'string' && /^[a-f0-9]{6}$/i.test(p.hex) ? p.hex.toLowerCase() : null;
function choose(ends, p, elev) {
  if (!validPoint(p) || !Number.isFinite(p.track) || p.track < 0 || p.track >= 360 ||
      !Number.isFinite(p.gs) || p.gs < 80 || p.gs > 250 ||
      !Number.isFinite(p.seen_pos) || p.seen_pos < 0 || p.seen_pos > 10 ||
      !Number.isFinite(p.alt_baro) || (Number.isFinite(p.rc) && p.rc > 185)) return null;
  const alt = p.alt_baro - elev;
  const rates = [p.baro_rate, p.geom_rate].filter(Number.isFinite);
  const descending = rates.length > 0 && rates.every(r => r <= -250 && r >= -2000);
  const climbing = rates.length > 0 && rates.every(r => r >= 400 && r <= 3500);
  const choices = [];
  for (const e of ends) {
    const heading = geo.angle(e.hdg, p.track);
    if (heading > 10) continue;
    const { along, cross } = RW.project(e, p);
    const off = Math.abs(cross);
    const before = -along / geo.M_PER_NM;
    const beyond = (along - e.lengthM) / geo.M_PER_NM;
    let role;
    if (descending && before >= 0.3 && before <= 4 && off <= Math.min(115, 55 + 15 * before) &&
        alt >= 75 && alt <= 1600 && Math.abs(alt - before * 318) <= 310) role = 'arr';
    // At ground a fast arrival rollout is not distinguishable from a departure
    // using one ADS-B snapshot. Only classify airborne, positively climbing evidence.
    else if (climbing && beyond >= 0.15 && beyond <= 2.2 && off <= Math.min(110, 50 + 25 * beyond) &&
             alt >= 125 && alt <= Math.min(1600, 900 + beyond * 350)) role = 'dep';
    if (role) choices.push({ role, runway: e.name, off, heading });
  }
  choices.sort((a,b) => a.off - b.off || a.heading - b.heading);
  const [picked,next] = choices;
  if (!picked) return null;
  // Abstain where two runway centerlines explain the report almost equally well.
  if (next && (next.role !== picked.role || next.off - picked.off < 35)) return null;
  return picked;
}
function observe(apt, aircraft, now = Date.now()) {
  const result = { dep: {}, arr: {} };
  if (!Number.isFinite(now) || !Number.isFinite(apt?.alt) || !Array.isArray(aircraft)) return result;
  const ends = RW.ends(apt.runways || []).filter(e => /^\d{2}[LRC]?$/.test(e.name) &&
    validPoint(e.threshold) && e.lengthM >= 600);
  const byAircraft = new Map();
  for (const p of aircraft) {
    const id = idOf(p);
    if (!id) continue;
    const hit = choose(ends, p, apt.alt);
    if (!hit) continue;
    if (!byAircraft.has(id)) byAircraft.set(id, hit);
    else if (byAircraft.get(id)?.runway !== hit.runway || byAircraft.get(id)?.role !== hit.role) byAircraft.set(id, null);
  }
  for (const [id,hit] of byAircraft) {
    if (!hit) continue;
    (result[hit.role][hit.runway] ||= []).push(id);
  }
  for (const role of ['dep','arr']) for (const ids of Object.values(result[role])) ids.sort();
  return result;
}
module.exports = { observe };
