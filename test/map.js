'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { TaxiNet } = require('../src/taxi');

const airport = { icao: 'LFPG', lat: 49.0097, lon: 2.5479, runways: [
  { lat: 49.016, lon: 2.546, hdg: 85, lengthM: 4215, widthM: 45, primary: '09L', secondary: '27R' }
] };
const network = new TaxiNet({
  lat: airport.lat, lon: airport.lon, names: ['', 'R'],
  points: [{ x: 200, z: 0 }, { x: 450, z: 0 }],
  parkings: [{ x: 200, z: 35, name: 13, number: 12, radius: 25 }],
  paths: [{ type: 1, start: 0, end: 1, nameIndex: 1 }, { type: 3, start: 0, end: 0 }]
}, airport.runways);
const geometry = network.mapGeometry();
assert.equal(geometry.paths.length, 2);
assert.equal(geometry.paths.find(p => !p.parking).name, 'R');
assert.equal(geometry.stands[0].name, 'B12');

const user = { ...geometry.stands[0], hdg: 90, magHdg: 89, gs: 0, ialt: 390, onGround: true };
const elements = new Map(), labels = [], fills = [];
const ctx = new Proxy({
  measureText: text => ({ width: text.length * 7 }),
  fillText: text => labels.push(text),
  fill() { fills.push(this.fillStyle); }
}, { get: (obj, key) => key in obj ? obj[key] : () => {} });
const $ = id => {
  if (!elements.has(id)) elements.set(id, {
    clientWidth: 850, clientHeight: 540, getContext: () => ctx,
    handlers: {}, addEventListener(event, fn) { this.handlers[event] = fn; },
    classList: { toggle() {} }, setAttribute() {}
  });
  return elements.get(id);
};
let requests = 0;
const state = {
  airports: { dep: airport, arr: { icao: 'EGLL', lat: 51.47, lon: -0.46 } },
  mapAirports: { LFPG: 'ready' }, settings: { radiusNm: 80 }, atc: {},
  sim: { connected: true, user }, route: [{ ident: 'TEST', lat: 49.5, lon: 2 }],
  aircraft: [{ ...user, callsign: 'TRAFFIC', isLat: false }]
};
const env = vm.createContext({ $, S: state, window: {
  addEventListener() {},
  api: { async airportMap(icao) { assert.equal(icao, 'LFPG'); requests++; return geometry; } }
} });
const run = code => vm.runInContext(code, env);

async function testMap() {
  run(fs.readFileSync(path.join(__dirname, '../renderer/map.js'), 'utf8'));
  run('bindMap(); drawGround();');
  assert.match($('gData').textContent, /Chargement/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.match($('gLocation').textContent, /Près du poste B12.*089° M/);
  assert.equal($('gTaxiLegend').hidden, false);
  assert.equal($('gRouteLegend').hidden, true);
  assert.equal(fills.at(-2), '#FFCC56'); // l'avion est dessiné après le trafic. Le nord est dessiné en dernier.
  assert.ok(labels.includes('Votre avion'));
  assert.ok(!labels.includes('TRAFFIC'));
  assert.ok(labels.some(text => /^\d+ m$/.test(text)));

  $('mAirport').handlers.click();
  assert.ok(labels.includes('09L'));
  $('mAll').handlers.click();
  assert.equal($('gRouteLegend').hidden, false);
  assert.equal($('gTaxiLegend').hidden, true);
  $('mFollow').handlers.click();
  assert.equal($('gRouteLegend').hidden, true);
  assert.equal(run('mapView.lat'), user.lat);
  const mid = geometry.paths[0];
  Object.assign(state.sim.user, { lat: (mid.a.lat + mid.b.lat) / 2, lon: (mid.a.lon + mid.b.lon) / 2, gs: 16 });
  run('drawGround()');
  assert.match($('gLocation').textContent, /Près de la voie R/);
  state.mapAirports.LFPG = 'missing';
  run('drawGround()');
  assert.match($('gData').textContent, /indisponibles/);
  assert.ok(labels.includes('Votre avion'));
  state.sim.user = { lat: 49.6, lon: 1.6, onGround: false, ialt: 28000 };
  run('drawGround()');
  assert.match($('gTitle').textContent, /FL280/);
  assert.equal($('gRouteLegend').hidden, false);
  state.sim = { connected: false, user: null };
  state.airports = {}; state.route = [];
  run('drawGround()');
  assert.equal($('mFollow').disabled, true);
  assert.match($('gLocation').textContent, /Connectez MSFS/);
  console.log('Carte ATC, poste et voie proches, trafic superposé, vues et déconnexion OK');
}
testMap().catch(error => { console.error(error); process.exitCode = 1; });
