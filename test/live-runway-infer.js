'use strict';
const assert = require('node:assert/strict');
const { observe } = require('../src/live-runway-infer');
const RW = require('../src/runways');
const g = require('../src/geo');
const airport = {alt: 257, runways: [
  {lat: 53.35, lon: -2.27, hdg: 231, lengthM: 3200, primary:'23R', secondary:'05L'},
  {...g.dest({lat:53.35,lon:-2.27},141,.5), hdg:231,lengthM:3200,primary:'23L',secondary:'05R'}
]};
const [r23r,,r23l,r05r] = RW.ends(airport.runways);
function at(r, dist, data) {
  return {...g.dest(r.threshold, dist<0 ? (r.hdg+180)%360 : r.hdg, Math.abs(dist)), track:r.hdg,
    gs:145, alt_baro: airport.alt+640, seen_pos: 2, hex:'aaa001', baro_rate:-600,...data};
}
const now=Date.now();
const empty={dep:{},arr:{}};
const arr=at(r23r,-2);
const dep=at(r23l,r23l.lengthM/g.M_PER_NM+0.9,{hex:'bbb002',baro_rate:900});
assert.deepEqual(observe(airport,[arr,arr,dep],now),{dep:{'23L':['bbb002']},arr:{'23R':['aaa001']}});
assert.deepEqual(observe(airport,[at(r05r,-2)],now),{dep:{},arr:{'05R':['aaa001']}});
assert.deepEqual(observe(airport,[arr,{...dep,hex:arr.hex}],now),empty,'un seul vote, conflit sans choix');
assert.deepEqual(observe(airport,[
  {...arr,seen_pos:20},
  {...arr,track:51},
  {...arr,alt_baro:35000},
  {...arr,geom_rate:500},
  {...arr,baro_rate:0},
  {...arr,gs:40},
  {...arr,rc:900},
  {...arr,hex:'nothex'},
  at(r23r,0.9,{alt_baro:'ground',gs:135,baro_rate:0}),
  at(r23r,1.0,{baro_rate:900}),
  {...arr,...g.dest(arr,141,.13)}
],now),empty);
const close={alt:airport.alt,runways:[
  airport.runways[0],{...airport.runways[0],...g.dest(airport.runways[0],141,0.05),primary:'23L',secondary:'05R'}
]};
assert.deepEqual(observe(close,[{...arr,...g.dest(arr,141,0.025)}],now),empty,'zone ambiguë entre pistes');
assert.deepEqual(observe({runways:airport.runways},[arr],now),empty,'pas d’altitude terrain fiable');
console.log('Pistes observées MSFS : arrivées, montées initiales, doubles, données anciennes, roulage ambigu et parallèles OK');
