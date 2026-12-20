'use strict';
const assert=require('node:assert/strict');
const fir=require('../src/fir');
const {Controller}=require('../src/controller');
const {enrichAirportFrequencies,auditAirportFrequencies}=require('../src/airport-frequencies');
const data=require('../src/data/airport-frequencies-ourairports.json');
const samples=[
  [52.45,13.3,'Bremen',125.025],[53.05,8.8,'Bremen',125.025],
  [50.1,8.6,'Langen',136.955],[48.35,11.8,'München',134.150],
  [52.3,4.76,'Amsterdam',125.750],[50.9,4.48,'Brussels',131.100],
  [55.87,-4.43,'Scottish',124.500],[51.47,-0.46,'London',132.605],[55.61,12.65,'København',133.155]
];
for(const [lat,lon,name,freq] of samples) {
  const pos={lat,lon,ialt:20000};
  assert.equal(fir.centerAt(pos),name);
  assert.equal(fir.frequency(name,pos),freq);
  assert.equal(fir.frequency(name,{lat:0,lon:0,ialt:20000}),null);
}
const c=new Controller({now:()=>200000});
const bremen={lat:52.45,lon:13.3,ialt:20000};
const station=c.stationInfo('center',null,bremen);
assert.equal(station.name,'Bremen Radar'); assert.equal(station.freq,125.025);
assert.equal(station.freqSource,'IVAO EDWW_CTR');
c.centerCur='Bremen';c.centerChannel=125.025;c.station='center';
assert.equal(c.current().freq,125.025);
assert.equal(c.current().name,'Bremen Radar');
assert.equal(fir.frequency('Brest',{lat:46.4,lon:-9,ialt:34000}),null);
assert(Object.keys(data.airports).length>=4000);
const e=enrichAirportFrequencies({icao:'EDDB',freqs:[]});
assert.equal(e.freqs.find(f=>f.type==='ground').mhz,129.505);
assert.equal(e.freqs.find(f=>f.type==='ground').source,'ourairports');
assert(!e.freqs.some(f=>f.type==='tower')); // canaux multiples dans la source, pas de choix arbitraire
const o=enrichAirportFrequencies({icao:'OMDB',freqs:[{type:'tower',mhz:118.1},{type:'approach',mhz:123.9}]});
assert.equal(o.freqs.length,2);
assert.equal(o.freqs[0].mhz,118.1);
assert.match(auditAirportFrequencies(o),/2 fréquences MSFS/);
const j=enrichAirportFrequencies({icao:'RJTT',freqs:[{type:'tower',mhz:0}]});
assert(j.freqs.some(f=>f.type==='approach'&&f.mhz===119.1));
assert(!j.freqs.some(f=>f.mhz===0));
assert.deepEqual(enrichAirportFrequencies({icao:'ZZZZ',freqs:[]}).freqs,[]);
assert.deepEqual(enrichAirportFrequencies({icao:'EDDB-X',freqs:[]}).freqs,[]);
for(const id of ['KJFK','LFPG','YSSY','SBGR']) assert(enrichAirportFrequencies({icao:id,freqs:[]}).freqs.length);
console.log('OK fréquences FIR groupées, provenance et secours mondial sans écrasement MSFS');
