'use strict';
const assert = require('node:assert/strict');
const { Liaison } = require('../src/liaison');
const { parse } = require('../src/simbrief');
const p = parse({ general: { icao_airline: 'LAT', flight_number: '5324' }, params: { time_generated: '1797454800' }, origin: { icao_code: 'EGCC', plan_rwy: '23R' }, destination: { icao_code: 'LFPG' } });
assert.equal(p.generatedAt, 1797454800000);
const radio = { plan: p, depRwy: { name: '23R' }, clearanceDeparture: null };
const l = new Liaison({ ctl: radio, version: 'test' });
const get = (headers = {}, method = 'GET') => {
  let status, body;
  l.handle({ method, url: '/tracker/departure', headers }, { writeHead(n) { status = n; }, end(s) { body = JSON.parse(s); } });
  assert.equal(l.lastSeen, 0); // Max does not mark the Copilote as connected.
  return { status, body };
};
assert.deepEqual(get(), { status: 200, body: { app: 'ATC', schema: 1, departure: null } });
radio.clearanceDeparture = { rwy: '23L', sid: 'SANB1Y' };
radio.clearancePlan = { callsign: 'LAT5324', origin: 'EGCC', dest: 'LFPG', generatedAt: p.generatedAt };
assert.equal(get().body.departure.rwy, '23L');
assert.equal(get().body.departure.sid, 'SANB1Y');
radio.plan = { ...p, generatedAt: p.generatedAt+60000 };
assert.equal(get().body.departure, null);
radio.plan = null;
assert.equal(get().body.departure, null);
assert.equal(get({ origin: 'https://example.test' }).status, 403);
assert.equal(get({}, 'POST').status, 404);
console.log('Tracker : seule la clairance du dossier actif est transmise.');
