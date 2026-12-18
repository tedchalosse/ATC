'use strict';

const { splitCallsign, DAY, STAY_AFTER } = require('./schedule');
const { flightKey } = require('./flight-identity');
const API = 'https://aeroapi.flightaware.com/aeroapi';
const ICAO = /^[A-Z0-9]{4}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/;

function timestamp(text) {
  if (!UTC.test(text)) return NaN;
  const ms = Date.parse(text);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,16) === text.slice(0,16) ? ms : NaN;
}

function scheduledFlight({callsign, from, to, dep, arr, type}) {
  callsign = String(callsign || '').trim().toUpperCase();
  from = String(from || '').trim().toUpperCase();
  to = String(to || '').trim().toUpperCase();
  type = String(type || '').trim().toUpperCase();
  const cs = splitCallsign(callsign);
  const duration = arr - dep;
  if (!cs || !ICAO.test(from) || !ICAO.test(to) || from === to ||
      !Number.isFinite(duration) || duration < 10 * 60000 || duration > DAY) return null;
  return { id: `schedule-${callsign}-${from}-${to}-${dep}`, callsign, airline:cs.airline, num:cs.num,
    from, to, dep, arr, type:/^[A-Z0-9]{2,4}$/.test(type) ? type : '', lat:false, source:'schedule' };
}

function mergeFlights(...lists) {
  const flights = new Map();
  for (const list of lists) for (const f of list) {
    if (!flights.has(f.id) || f.type) flights.set(f.id, f);
  }
  return [...flights.values()].sort((a,b) => a.dep - b.dep);
}

function importCsv(text) {
  const lines = String(text).replace(/^\uFEFF/,'').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const first = lines.shift() || '';
  const separator = first.includes(';') ? ';' : ',';
  const columns = first.toLowerCase().split(separator).map(x => x.trim());
  const required = ['callsign','origin','destination','departure_utc','arrival_utc'];
  if (new Set(columns).size !== columns.length || required.some(x => !columns.includes(x))) {
    throw new Error('Colonnes CSV requises : ' + required.join(', ') + '. La colonne aircraft_type est facultative.');
  }
  const flights = [], invalid = [];
  for (const [i,line] of lines.entries()) {
    // Ces champs structurés ne contiennent ni virgules ni points-virgules dans leur valeur.
    const values = line.split(separator).map(s => s.trim().replace(/^"([^"]*)"$/,'$1'));
    const get = c => values[columns.indexOf(c)];
    const f = values.length === columns.length && scheduledFlight({
      callsign:get('callsign'), from:get('origin'), to:get('destination'),
      dep:timestamp(get('departure_utc')), arr:timestamp(get('arrival_utc')), type:get('aircraft_type')
    });
    if (f) flights.push(f); else invalid.push(i + 2);
  }
  if (invalid.length) throw new Error(`Vérifie les données et les heures UTC ISO (Z) aux lignes ${invalid.slice(0,8).join(', ')}.`);
  if (!flights.length) throw new Error('Le CSV ne contient aucun vol.');
  return mergeFlights(flights);
}

function flightAwareRows(rows) {
  return mergeFlights(rows.filter(r => r && !r.cancelled).map(r => scheduledFlight({
    callsign:r.actual_ident_icao || r.ident_icao || r.ident,
    from:r.origin_icao || r.origin, to:r.destination_icao || r.destination,
    dep:timestamp(r.scheduled_out), arr:timestamp(r.scheduled_in), type:r.aircraft_type
  })).filter(Boolean));
}

async function fetchSchedule({key, icao, direction, date, fetcher = globalThis.fetch}) {
  if (!key) throw new Error('Renseigne ta clé FlightAware AeroAPI.');
  if (!ICAO.test(icao) || !['origin','destination'].includes(direction)) throw new Error('Choisis un aéroport OACI et un sens.');
  const start = timestamp(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start)) throw new Error('Choisis une date UTC valide.');
  const end = new Date(start + DAY).toISOString().slice(0,10);
  const params = new URLSearchParams({[direction]:icao, max_pages:'1'});
  let result;
  try {
    result = await fetcher(`${API}/schedules/${date}/${end}?${params}`, {
      headers:{'x-apikey':key}, signal:AbortSignal.timeout(15000), redirect:'error'
    });
  } catch {
    throw new Error('Connexion à FlightAware indisponible.');
  }
  if (result.status === 401 || result.status === 403) throw new Error('Clé FlightAware refusée ou formule sans accès aux horaires.');
  if (result.status === 429) throw new Error('Limite de requêtes FlightAware atteinte.');
  if (!result.ok) throw new Error(`FlightAware a répondu ${result.status}.`);
  const data = await result.json();
  if (!Array.isArray(data?.scheduled)) throw new Error('Format FlightAware inattendu.');
  return {flights: flightAwareRows(data.scheduled), partial:!!data.links?.next};
}

// Les vols actifs peuvent continuer au-delà de leur heure d’arrivée programmée.
function flightsForSim(lat, real, simTime, ownCallsign, active = new Set()) {
  const mine = flightKey(ownCallsign);
  const unique = new Map();
  const priority=f=>active.has(f.id) ? 0 : f.dep<=simTime && f.arr>=simTime ? 1 :
    f.dep>simTime && f.dep<=simTime+90*60000 ? 2 : f.arr<simTime ? 3 : 4;
  const ordered=real.slice().sort((a,b)=>priority(a)-priority(b) ||
    Math.abs(a.dep-simTime)-Math.abs(b.dep-simTime) || a.dep-b.dep);
  for (const f of [...lat,...ordered]) {
    const key=flightKey(f.callsign);
    if (!key || key===mine || unique.has(key)) continue;
    if (!f.lat && (f.dep > simTime + 12 * 3600000 ||
        f.arr < simTime - (active.has(f.id) ? 3 * 3600000 : STAY_AFTER))) continue;
    unique.set(key, !f.lat && !f.source ? {...f,source:'schedule'} : f);
  }
  return [...unique.values()].sort((a,b)=>Number(!!b.lat)-Number(!!a.lat) ||
    Number(active.has(b.id))-Number(active.has(a.id)) || a.dep-b.dep);
}

module.exports = { importCsv, fetchSchedule, mergeFlights, flightsForSim };
