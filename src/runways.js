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

// ---------- pistes « comme au vrai » : une pour les départs, une pour les arrivées ----------
// Règles réelles des grands aéroports (sens ouest / est, ou nord / sud). Ailleurs : deux pistes parallèles →
// départs sur l'une, arrivées sur l'autre ; une seule piste → la même pour tout.
const RULES = {
  // Heathrow : par vent d'ouest, une piste pour atterrir et l'autre pour décoller, échangées chaque jour à 15 h
  // (l'ordre s'inverse d'une semaine à l'autre) ; par vent d'est, atterrissages 09L et décollages 09R.
  EGLL: (flow, t) => {
    if (flow === 'east') return { arr: ['09L'], dep: ['09R'] };
    const { hour, week } = londonTime(t);
    const morningArr27L = week % 2 === 0;
    const arr27L = hour < 15 ? morningArr27L : !morningArr27L;
    return arr27L ? { arr: ['27L'], dep: ['27R'] } : { arr: ['27R'], dep: ['27L'] };
  },
  // Charles de Gaulle : atterrissages sur les pistes extérieures, décollages sur les pistes intérieures
  LFPG: (flow) => (flow === 'east' ? { arr: ['09L', '08R'], dep: ['09R', '08L'] } : { arr: ['27R', '26L'], dep: ['27L', '26R'] }),
  // Madrid : configuration nord (atterrissages 32, décollages 36) ou sud (atterrissages 18, décollages 14)
  LEMD: (flow) => (flow === 'south' ? { arr: ['18L', '18R'], dep: ['14L', '14R'] } : { arr: ['32L', '32R'], dep: ['36L', '36R'] }),
  // Francfort : 25R / 07L atterrissages seulement, 18 décollages seulement, 25C / 07C surtout pour décoller
  EDDF: (flow) => (flow === 'east' ? { arr: ['07L', '07R'], dep: ['07C', '18'] } : { arr: ['25R', '25L'], dep: ['25C', '18'] }),
};
// sens « ouest / est » (ou « nord / sud » pour Madrid) d'après le cap de la piste face au vent
function flowOf(icao, hdg) {
  if (icao === 'LEMD') return hdg > 90 && hdg < 270 ? 'south' : 'north';
  return hdg > 180 && hdg < 360 ? 'west' : 'east';
}
function londonTime(t) {
  const d = new Date(t || Date.now());
  let hour = d.getUTCHours();
  try { hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hour12: false }).format(d)) % 24; } catch (e) { /* heure UTC */ }
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.floor((d.getTime() - start) / 604800000);
  return { hour, week };
}

// role : 'dep' ou 'arr' ; apt : { icao, runways } ; opts : { closed, planned, pos (avion), time }
function chooseFor(role, apt, wind, opts) {
  const o = opts || {};
  if (!apt || !apt.runways) return null;
  const all = ends(apt.runways);
  const closed = closedSet(o.closed, all);
  const open = all.filter((e) => !closed.has(e.name) && e.lengthM >= (o.minLengthM || 1500));
  if (!open.length) return choose(apt.runways, wind, o);
  // sens d'utilisation : face au vent ; vent faible : celui de la piste prévue, sinon l'ouest (ou le nord)
  const calm = !wind || wind.kt < 5;
  const planned = open.find((e) => e.name === String(o.planned || '').toUpperCase());
  const ref = calm ? (planned || open.find((e) => e.hdg > 180) || open[0]) : open.slice().sort((a, b) => headwind(b, wind) - headwind(a, wind))[0];
  const same = open.filter((e) => Math.abs(((e.hdg - ref.hdg + 540) % 360) - 180) < 60);
  const near = (list) => (o.pos ? list.slice().sort((a, b) => geo.nm(o.pos, a.center) - geo.nm(o.pos, b.center))[0] : list[0]);
  const rule = RULES[String(apt.icao || '').toUpperCase()];
  if (rule) {
    const r = rule(flowOf(apt.icao, ref.hdg), o.time);
    const list = (r[role] || []).map((n) => open.find((e) => e.name === n)).filter(Boolean);
    if (list.length) return planned && list.includes(planned) ? planned : near(list); // la piste SimBrief si elle est dans la règle
  }
  // pistes parallèles (même cap à 10° près, au moins 2 000 m) : une pour décoller, une pour atterrir
  const par = same.filter((e) => Math.abs(((e.hdg - ref.hdg + 540) % 360) - 180) < 10 && e.lengthM >= 2000);
  if (par.length >= 2) {
    const sorted = par.slice().sort((a, b) => b.lengthM - a.lengthM);
    if (planned && par.includes(planned)) {
      if (role === 'dep') return planned;
      return sorted.find((e) => e !== planned) || planned;
    }
    // la plus longue pour les arrivées, l'autre pour les départs
    return role === 'arr' ? sorted[0] : sorted[1];
  }
  return choose(apt.runways, wind, o);
}

// position d'un point par rapport à l'axe de piste : distance le long (m, depuis le seuil) et écart latéral (m)
function project(e, p) {
  const d = geo.nm(e.threshold, p) * geo.M_PER_NM;
  if (d < 1) return { along: 0, cross: 0 };
  const a = (geo.bearing(e.threshold, p) - e.hdg) * Math.PI / 180;
  return { along: d * Math.cos(a), cross: d * Math.sin(a) };
}
// Interception limitée à l'arrivée, devant la piste, sans autoriser de descente.
function ilsIntercept(runway, user, finalNm = 6) {
  if (user.onGround || ![user.hdg,user.magHdg,user.agl].every(Number.isFinite) ||
      user.agl < 2500 || geo.angle(user.hdg, runway.hdg) > 95) return null;
  const ray = project(runway,user);
  const ahead = -ray.along / geo.M_PER_NM;
  const offset = ray.cross / geo.M_PER_NM;
  if (ahead < Math.max(11, finalNm + 2) || ahead > 24 || Math.abs(offset) < 1.25 || Math.abs(offset) > 5) return null;
  const intercept = Math.atan2(Math.abs(offset), ahead - finalNm) * 180 / Math.PI;
  if (intercept > 30) return null;
  const mag = runway.hdg - Math.sign(offset) * intercept + user.magHdg - user.hdg;
  return String(Math.round((mag + 720) % 360) % 360 || 360).padStart(3,'0');
}
function onRunway(e, p) {
  if (!p || !p.onGround) return false;
  const q = project(e, p);
  return q.along > -150 && q.along < e.lengthM + 150 && Math.abs(q.cross) < e.widthM / 2 + 25;
}
// L'arrondi commence parfois avant que SimConnect ne signale le contact au sol.
function overRunway(e, p) {
  if (!p || p.onGround || !Number.isFinite(p.agl) || p.agl < -30 || p.agl > 100) return false;
  const q = project(e,p);
  return q.along >= -150 && q.along <= e.lengthM + 150 && Math.abs(q.cross) < e.widthM / 2 + 25;
}
// Mouvement au sol prévu d'après une position et une route de la simulation,
// pas d'occupation de la piste voisine juste parce qu'elle est parallèle.
function crossingRunway(e,p) {
  const track=p?.track??p?.hdg;
  if(!p?.onGround||![p.lat,p.lon,p.gs,track].every(Number.isFinite)||p.gs<8||p.gs>85)return false;
  const angle=geo.angle(track,e.hdg);
  if(angle<24||angle>156)return false;
  const from=project(e,p), edge=e.widthM/2+25;
  if(Math.abs(from.cross)>170||Math.abs(from.cross)<=edge)return false;
  const to=project(e,geo.dest(p,track,p.gs*9/3600));
  const inside=Math.sign(from.cross)*edge;
  const fraction=(inside-from.cross)/(to.cross-from.cross);
  if(!Number.isFinite(fraction)||fraction<0||fraction>1)return false;
  const at=from.along+fraction*(to.along-from.along);
  return at>=-75&&at<=e.lengthM+75;
}
// en courte finale (moins de 'nmMax' NM du seuil, aligné, en descente basse)
function onFinal(e, p, nmMax, axes = []) {
  if (!p || p.onGround) return false;
  const q = project(e, p);
  const back = -q.along / geo.M_PER_NM; // distance avant le seuil
  if (!(back > 0 && back < (nmMax || 5) && Math.abs(q.cross) < 900 && (p.agl == null || p.agl < 2500))) return false;
  const track=p.track??p.hdg;
  if (Number.isFinite(track) && geo.angle(track,e.hdg)>35) return false;
  if (p.nativeRunway && p.nativeRunway!==e.name) return false;
  // La finale d'une parallèle rapprochée n'occupe pas les deux pistes.
  // Une position ambiguë reste bloquante : pas de libération sur une
  // différence inférieure à la marge latérale de mesure.
  for (const other of axes) {
    if (other.name===e.name || geo.angle(other.hdg,e.hdg)>35) continue;
    const pos=project(other,p);
    if (pos.along<0 && Math.abs(pos.cross)+120<Math.abs(q.cross)) return false;
  }
  return true;
}

// La piste est-elle libre ? (avions IA sur la piste ou en finale)
function traffic(e, aircraft, opts) {
  const o = opts || {};
  const on = [], final = [];
  for (const a of aircraft) {
    if (onRunway(e, a)) on.push(a);
    else if (overRunway(e,a)) on.push({...a, lowPass:true});
    else if (crossingRunway(e,a)) on.push({...a,predictedCrossing:true});
    else if (onFinal(e, a, o.finalNm || 5, o.axes)) final.push(Object.assign({ distNm: Math.round(-project(e, a).along / geo.M_PER_NM * 10) / 10 }, a));
  }
  final.sort((a, b) => a.distNm - b.distNm);
  return { on, final, free: !on.length };
}

module.exports = { crossingRunway, ilsIntercept, ends, choose, chooseFor, RULES, closedSet, headwind, project, onRunway, onFinal, traffic };
