'use strict';

const assert = require('node:assert/strict');
const {importCsv, fetchSchedule, flightsForSim, mergeFlights} = require('../src/real-schedule');
const {phase} = require('../src/schedule');
const base = require('../src/data/horaires-initiaux');

async function run() {
  assert.equal(base.length, 269);
  const glasgow = base.find(f => f.callsign === 'TOM1172' && new Date(f.dep).getUTCDate() === 14);
  assert.equal(new Date(glasgow.dep).toISOString(), '2026-12-14T09:35:00.000Z');
  assert.equal(new Date(glasgow.arr).toISOString(), '2026-12-14T14:20:00.000Z');
  assert.equal(phase(glasgow, glasgow.dep - 20*60000), 'parking');
  assert.equal(phase(glasgow, glasgow.dep - 5*60000), 'embarquement');
  assert.equal(phase(glasgow, glasgow.dep + 10*60000), 'vol');
  assert.equal(phase(glasgow, glasgow.arr), 'arrive');
  assert(!flightsForSim([],base,glasgow.dep,'BY1172').some(f => f.callsign === 'TOM1172'));
  assert.equal(flightsForSim([],base,Date.parse('2027-01-10T12:00Z'),'LAT1').length,0);
  const dep = '2026-12-14T23:10:00Z', arr = '2026-12-15T00:55:00Z';
  const csv = 'callsign;origin;destination;departure_utc;arrival_utc;aircraft_type\r\nBAW399;EGLL;LFPG;'+dep+';'+arr+';A320';
  const rows = importCsv(csv);
  assert.equal(rows[0].arr - rows[0].dep, 105*60000);
  assert.throws(() => importCsv(csv.replace(arr,'2026-12-15 00:55')), /UTC/);
  assert.throws(() => importCsv(csv.replace(dep,'2026-11-31T23:10:00Z')), /UTC/);
  const f = {ident_icao:'BAW399', origin_icao:'EGLL', destination_icao:'LFPG', scheduled_out:dep,
    scheduled_in:arr, aircraft_type:'A320'};
  const result = await fetchSchedule({key:'fixture',icao:'LFPG',direction:'destination',date:'2026-12-14',
    fetcher: async (url,options) => {
      assert.equal(url,'https://aeroapi.flightaware.com/aeroapi/schedules/2026-12-14/2026-12-15?destination=LFPG&max_pages=1');
      assert.equal(options.headers['x-apikey'],'fixture');
      return {ok:true,json:async()=>({scheduled:[f,{...f,ident_icao:'AAA1234',actual_ident_icao:'BAW399'},{...f,cancelled:true}],links:{next:'/schedules/next'}})};
    }
  });
  assert.equal(result.partial,true);
  assert.deepEqual(result.flights, rows);
  assert.equal(mergeFlights(result.flights,rows).length,1);
  assert.equal(flightsForSim([],rows,rows[0].arr+3600000,'LAT1').length,0);
  assert.equal(flightsForSim([],rows,rows[0].arr+3600000,'LAT1',new Set([rows[0].id])).length,1);
  console.log('OK base datée, UTC et minuit, phases IA, CSV, API simulée, doublons et arrivée tardive');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
