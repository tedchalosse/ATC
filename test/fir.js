'use strict';
const assert = require('node:assert/strict');
const { centerAt, frequency } = require('../src/fir');
const { Controller } = require('../src/controller');
const fixes = [{ident:'LASNO'},{ident:'BEGAS'},{ident:'RIPEL'},{ident:'XANEL'},{ident:'ORTIS'},{ident:'BRICK'}];
const plan = {callsign:'BY1172', origin:{icao:'EGPF'}, dest:{icao:'GCTS'}, fixes, steps:[]};
let now = 100000;
const c = new Controller({now:() => now});
c.setPlan(plan);
c.dep = {icao:'EGPF',lat:55.87,lon:-4.43};
c.arr = {icao:'GCTS',lat:28.04,lon:-16.57};
const fixesSamples = [
  [55.87,-4.43,'Scottish'],
  [51.6,-7.2,'Shannon'],
  [46.4,-9,'Shanwick Oceanic'],
  [44.8,-9.15,'Madrid'],
  [39.4,-12.2,'Lisboa'],
  [31.3,-16.55,'Canarias']
];
for (const [lat,lon,expected] of fixesSamples) {
  const pos = {lat,lon,ialt:34000};
  assert.equal(centerAt(pos), expected);
  c.lastUser = pos;
  if (!c.centerCur) c.resync(pos);
  else {
    now += 120000;
    c.flags.needCheckin = false;
    assert(c.centerHandoff(pos));
  }
  assert.equal(c.centerCur, expected);
}
assert.equal(centerAt({lat:46.4,lon:-9,ialt:34000}), 'Shanwick Oceanic');
assert.equal(centerAt({lat:46.4,lon:-8.5,ialt:34000}), 'Brest');
assert.notEqual(centerAt({lat:46.4,lon:-8.5,ialt:3000}), 'Brest');
assert.equal(frequency('Madrid', {lat:44.8,lon:-9.15,ialt:34000}),135.7);
assert.equal(frequency('Madrid', {lat:44.8,lon:-9.15,ialt:25000}),null);
assert.equal(frequency('Brest', {lat:46.4,lon:-9,ialt:34000}),null);
assert.equal(c.centerName({lat:NaN,lon:0}), 'Canarias');
assert.equal(centerAt({lat:48,lon:-30}), "Shanwick Oceanic");
assert.equal(centerAt({lat:50,lon:-45}), "Gander Oceanic");
assert.equal(centerAt({lat:35,lon:-150}), "Oakland Oceanic");
assert.equal(centerAt({lat:36,lon:-30}), "Santa Maria");
assert(centerAt({lat:53,lon:178}));
assert(centerAt({lat:53,lon:-178}));
console.log('OK Glasgow–Tenerife, T9, transfert et fréquences de secteur');

c.plan.fixes = [
  {lat:45,lon:-9}, {lat:42.2831,lon:-10.8161}, {lat:39.4031,lon:-12.2036},
  {lat:31.4069,lon:-16.5569}, {lat:29.5914,lon:-16.3729}
];
c.phase = 'cruise';
c.centerCur = 'Madrid';
c.lastUser = {lat:44.8,lon:-9.15,ialt:34000};
assert.equal(c.view().next.base, 'Lisboa');
c.centerCur = 'Lisboa';
c.lastUser = {lat:39.4031,lon:-12.2036,ialt:34000};
assert.equal(c.view().next.base, 'Canarias');
c.centerCur = 'Canarias';
c.phase = 'descent';
c.lastUser = {lat:28.2,lon:-16.57,ialt:7000};
assert.equal(c.view().next.role, 'approach');
assert.equal(centerAt({lat:49.5,lon:-10,ialt:34000}), 'Shannon');
assert.equal(frequency('Shannon',{lat:49.5,lon:-10,ialt:34000}),135.6);
assert.equal(frequency('Shanwick Oceanic',{lat:46,lon:-9,ialt:34000}),127.9);
assert.equal(frequency('Shanwick Oceanic',{lat:46,lon:-21,ialt:34000}),null);
assert.equal(frequency('Canarias',{lat:29.39,lon:-18.86,ialt:29000}),126.5);

assert.equal(frequency('Paris', {lat:48.6,lon:2.6,ialt:28000}),120.955);
assert.equal(frequency('Bordeaux', {lat:45.55,lon:-0.5,ialt:16000}),130.230);
assert.equal(frequency('Reims', {lat:48.9,lon:4.1,ialt:28000}),135.505);
assert.equal(frequency('Bordeaux', {lat:48.6,lon:2.6,ialt:28000}),null);
