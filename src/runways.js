'use strict';
// Pistes d'un aéroport : extrémités, piste en service selon le vent (sans les pistes fermées),
// et occupation de la piste (avion dessus, ou en courte finale).
const geo = require('./geo');

// Chaque piste du simulateur (centre, cap, longueur) → deux sens utilisables
function ends(runways) {
  const out = [];
  for (const r of runways || []) {
    if (!r || !r.lengthM || !Number.isFinite(r.hdg)) continue;
    const halfNm = r.lengthM / 2 / geo.M_PER_NM;
    const thrP = geo.dest(r, (r.hdg + 180) % 360, halfNm); // seuil du sens principal
    const thrS = geo.dest(r, r.hdg, halfNm);
    const pair = (r.primary || '?') + '/' + (r.secondary || '?');
    if (r.primary) out.push({ name: r.primary, hdg: r.hdg, threshold: thrP, end: thrS, lengthM: r.lengthM, widthM: r.widthM || 45, center: r, pair });
    if (r.secondary) out.push({ name: r.secondary, hdg: (r.hdg + 180) % 360, threshold: thrS, end: thrP, lengthM: r.lengthM, widthM: r.widthM || 45, center: r, pair });
  }
  return out;
}

// « 09R/27L, 26R » → ensemble de noms fermés (une piste fermée l'est dans les deux sens)
function closedSet(list, all) {
  const names = new Set();
  for (const raw of [].concat(list || [])) for (const n of String(raw).toUpperCase().split(/[\s,;/]+/)) if (/^\d{2}[LRC]?$/.test(n)) names.add(n);
  const out = new Set();
  for (const e of all) if (names.has(e.name)) { const [a, b] = e.pair.split('/'); out.add(a); out.add(b); }
  return out;
}

// composante de face (positive) du vent pour un sens de piste ; vent « dir » = d'où il vient
const headwind = (e, wind) => (wind && wind.kt ? wind.kt * Math.cos((wind.dir - e.hdg) * Math.PI / 180) : 0);

// Piste en service : le plus de vent de face ; à vent faible (< 5 kt de face ou arrière), la piste prévue ou la plus longue
function choose(runways, wind, opts) {
  const o = opts || {};
  const all = ends(runways);
  const closed = closedSet(o.closed, all);
  const open = all.filter((e) => !closed.has(e.name) && e.lengthM >= (o.minLengthM || 1500));
  const pool = open.length ? open : all.filter((e) => !closed.has(e.name));
  if (!pool.length) return null;
  const calm = !wind || wind.kt < 5;
  const planned = pool.find((e) => e.name === String(o.planned || '').toUpperCase());
  if (planned && (calm || headwind(planned, wind) >= -3)) {
    // la piste prévue reste bonne si son sens est le meilleur (ou s'il n'y a presque pas de vent)
    const best = Math.max(...pool.map((e) => headwind(e, wind)));
    if (calm || headwind(planned, wind) >= best - 6) return planned;
  }
  return pool.slice().sort((a, b) => (calm ? 0 : headwind(b, wind) - headwind(a, wind)) || b.lengthM - a.lengthM)[0];
}

// position d'un point par rapport à l'axe de piste : distance le long (m, depuis le seuil) et écart latéral (m)
function project(e, p) {
  const d = geo.nm(e.threshold, p) * geo.M_PER_NM;
  if (d < 1) return { along: 0, cross: 0 };
  const a = (geo.bearing(e.threshold, p) - e.hdg) * Math.PI / 180;
  return { along: d * Math.cos(a), cross: d * Math.sin(a) };
}
function onRunway(e, p) {
  if (!p || !p.onGround) return false;
  const q = project(e, p);
  return q.along > -150 && q.along < e.lengthM + 150 && Math.abs(q.cross) < e.widthM / 2 + 25;
}
// en courte finale (moins de 'nmMax' NM du seuil, aligné, en descente basse)
function onFinal(e, p, nmMax) {
  if (!p || p.onGround) return false;
  const q = project(e, p);
  const back = -q.along / geo.M_PER_NM; // distance avant le seuil
  return back > 0 && back < (nmMax || 5) && Math.abs(q.cross) < 900 && (p.agl == null || p.agl < 2500);
}

// La piste est-elle libre ? (avions IA sur la piste ou en finale)
function traffic(e, aircraft, opts) {
  const o = opts || {};
  const on = [], final = [];
  for (const a of aircraft) {
    if (onRunway(e, a)) on.push(a);
    else if (onFinal(e, a, o.finalNm || 5)) final.push(Object.assign({ distNm: Math.round(-project(e, a).along / geo.M_PER_NM * 10) / 10 }, a));
  }
  final.sort((a, b) => a.distNm - b.distNm);
  return { on, final, free: !on.length };
}

module.exports = { ends, choose, closedSet, headwind, project, onRunway, onFinal, traffic };
