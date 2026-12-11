'use strict';
// Plan de vol SimBrief (dernier OFP généré par le pilote) : indicatif, départ, arrivée, pistes prévues,
// SID / STAR, niveau de croisière et paliers (step climbs), points de la route.
const URL = 'https://www.simbrief.com/api/xml.fetcher.php';

const num = (v) => { const n = Number(Array.isArray(v) ? v[0] : v); return Number.isFinite(n) ? n : null; };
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

function parse(j) {
  if (!j || !j.origin || !j.destination) throw new Error('Plan SimBrief incomplet.');
  const g = j.general || {};
  const fixes = [].concat((j.navlog && j.navlog.fix) || []).filter(Boolean).map((f) => ({
    ident: str(f.ident), type: str(f.type), stage: str(f.stage), via: str(f.via_airway), sidstar: str(f.is_sid_star) === '1',
    lat: num(f.pos_lat), lon: num(f.pos_long), alt: num(f.altitude_feet), dist: num(f.distance)
  })).filter((f) => f.ident && f.lat != null && f.lon != null);
  const sidFix = fixes.find((f) => f.sidstar && f.stage === 'CLB');
  const starFix = [...fixes].reverse().find((f) => f.sidstar && f.stage === 'DES');
  const airline = str(g.icao_airline);
  const fltnum = str(g.flight_number);
  const callsign = (str(j.atc && j.atc.callsign) || (airline + fltnum)).toUpperCase();
  const initialFl = Math.round((num(g.initial_altitude) || 0) / 100);
  let steps = parseSteps(g.stepclimb_string);
  if (steps.length && steps[0].fl === initialFl) steps = steps.slice(1);
  steps = steps.filter((s) => s.fl > initialFl);
  return {
    callsign, airline, flightNumber: fltnum,
    origin: { icao: str(j.origin.icao_code), runway: str(j.origin.plan_rwy), name: str(j.origin.name), lat: num(j.origin.pos_lat), lon: num(j.origin.pos_long) },
    dest: { icao: str(j.destination.icao_code), runway: str(j.destination.plan_rwy), name: str(j.destination.name), lat: num(j.destination.pos_lat), lon: num(j.destination.pos_long) },
    alternate: str(j.alternate && j.alternate.icao_code),
    sid: sidFix ? sidFix.via : '', star: starFix ? starFix.via : '',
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

module.exports = { parse, parseSteps, fetchPlan };
