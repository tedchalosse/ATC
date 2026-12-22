'use strict';
// Plan de vol SimBrief (dernier OFP généré par le pilote) : indicatif, départ, arrivée, pistes prévues,
// SID / STAR, niveau de croisière et paliers (step climbs), points de la route.
const URL = 'https://www.simbrief.com/api/xml.fetcher.php';

const num = (v) => {
  const x = Array.isArray(v) ? v[0] : v;
  if (x == null || typeof x === 'string' && !x.trim()) return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
};
const str = (v) => (v == null || typeof v === 'object' ? '' : String(v).trim());

// « LFPG/0350 MTL/0370 RESMI/0390 » ou « LFPG/N0450F350 MTL/N0450F370 » → [{ fix, fl }]
function parseSteps(s) {
  const out = [];
  for (const part of String(s || '').trim().split(/\s+/)) {
    const m = /^([A-Z0-9]{2,7})\/(?:[NMK]\d{3,4})?[FA]?(\d{3,4})$/.exec(part);
    if (m) out.push({ fix: m[1], fl: +m[2] });
  }
  return out;
}

function runway(value) {
  const r = str(value).toUpperCase().replace(/^RW(?:Y)?\s*/, '');
  return /^(?:0?[1-9]|[12]\d|3[0-6])[LRC]?$/.test(r) ? r.replace(/^(\d)(?=[LRC]?$)/, '0$1') : '';
}
function procedure(value) {
  const id = str(value).toUpperCase().split('.')[0];
  return /^(?!RWY?\d)[A-Z]{2,6}\d{1,2}[A-Z]?$/.test(id) ? id : '';
}
function departure(j) {
  const g = j.general || {};
  for (const raw of [g.sid, g.sid_ident, j.origin.sid, j.origin.sid_ident]) {
    const id = procedure(raw);
    if (id) return id;
  }
  for (const f of [].concat(j.navlog?.fix || []).filter(Boolean)) {
    const stage = str(f.stage).toUpperCase();
    if (/^(CRZ|DES|APP|ARR)$/.test(stage)) break;
    if (['1','TRUE','Y'].includes(str(f.is_sid_star).toUpperCase()) && /^(CLB|DEP|CLIMB|TAKEOFF)$/.test(stage)) {
      const id = procedure(f.via_airway);
      if (id) return id;
    }
  }
  // N’utiliser que le début de la route et un indicatif avec suffixe, jamais une voie aérienne en croisière.
  const tokens = str(g.route).toUpperCase().split(/\s+/);
  if (tokens[0]?.split('/')[0] === str(j.origin.icao_code).toUpperCase()) tokens.shift();
  if (/^[NKM]\d{3,4}[FA]\d{3,4}$/.test(tokens[0])) tokens.shift();
  const id = procedure(tokens[0]);
  return /^[A-Z]{3,5}\d[A-Z]$/.test(id) ? id : '';
}

function parse(j) {
  if (!j || !j.origin || !j.destination) throw new Error('Plan SimBrief incomplet.');
  const g = j.general || {};
  const fixes = [].concat((j.navlog && j.navlog.fix) || []).filter(Boolean).map((f) => ({
    ident: str(f.ident), type: str(f.type), stage: str(f.stage).toUpperCase(), via: str(f.via_airway), sidstar: ['1', 'TRUE', 'Y'].includes(str(f.is_sid_star).toUpperCase()),
    lat: num(f.pos_lat), lon: num(f.pos_long), alt: num(f.altitude_feet), dist: num(f.distance)
  })).filter((f) => f.ident && f.lat != null && f.lon != null);
  const starFix = fixes.find(f => f.sidstar && /^(DES|ARR)$/.test(f.stage) && procedure(f.via));
  const star = [g.star, g.star_ident, j.destination.star, j.destination.star_ident, starFix?.via].map(procedure).find(Boolean) || '';
  const viaNames=[j.destination.plan_approach_transition,j.destination.approach_transition,j.destination.plan_via,g.approach_transition].map(v=>str(v).toUpperCase().replace(/[\s_-]/g,'')).filter(v=>/^(?:LORNI|LOR)(?:1W|3Y)$/.test(v)).map(v=>'LORNI'+v.slice(-2));
  const via=viaNames.length&&new Set(viaNames).size===1?viaNames[0]:'';
  const airline = str(g.icao_airline);
  const fltnum = str(g.flight_number);
  const callsign = (str(j.atc && j.atc.callsign) || (airline + fltnum)).toUpperCase();
  const initialFl = Math.round((num(g.initial_altitude) || 0) / 100);
  let steps = parseSteps(g.stepclimb_string);
  if (steps.length && steps[0].fl === initialFl) steps = steps.slice(1);
  steps = steps.filter((s) => s.fl > initialFl);
  return {
    callsign, airline, flightNumber: fltnum, generatedAt: (num(j.params?.time_generated) || 0) * 1000 || null,
    origin: { icao: str(j.origin.icao_code), runway: runway(j.origin.plan_rwy), name: str(j.origin.name), lat: num(j.origin.pos_lat), lon: num(j.origin.pos_long) },
    dest: { icao: str(j.destination.icao_code), runway: runway(j.destination.plan_rwy), ...(via?{via}:new Set(viaNames).size>1?{viaConflict:true}:{}),
      ...(str(j.destination.plan_approach || j.destination.approach || g.approach) ?
        { approach: str(j.destination.plan_approach || j.destination.approach || g.approach) } : {}), name: str(j.destination.name), lat: num(j.destination.pos_lat), lon: num(j.destination.pos_long) },
    alternate: str(j.alternate && j.alternate.icao_code),
    sid: departure(j), star,
    initialFl, steps, route: str(g.route), aircraft: str(j.aircraft && j.aircraft.icaocode), fixes,
    cruiseKt: num(g.cruise_tas)
  };
}

async function fetchPlan(username, fetchFn) {
  const u = String(username || '').trim();
  if (!u) throw new Error('Indiquez votre identifiant SimBrief dans les Réglages.');
  const f = fetchFn || globalThis.fetch;
  const isId = /^\d+$/.test(u);
  const r = await f(URL + '?json=1&' + (isId ? 'userid=' : 'username=') + encodeURIComponent(u));
  if (!r.ok) throw new Error(r.status === 400 ? 'Aucun plan SimBrief trouvé pour cet identifiant.' : 'SimBrief ne répond pas (' + r.status + ').');
  return parse(await r.json());
}

module.exports = { parse, parseSteps, fetchPlan, runway, procedure };
