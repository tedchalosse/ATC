'use strict';
const assert = require('node:assert/strict');
const { publishedInitialClimb } = require('../src/departure-climb');
const { Controller } = require('../src/controller');
const { parse } = require('../src/simbrief');
const cdg = (sid, rwy = '09R', aircraft = 'A320') => publishedInitialClimb({icao:'LFPG',rwy,sid,aircraft});

assert.equal(cdg('LGL6G').fl, 100);
assert.equal(cdg('OKASI6G', '09L', 'A20N').fl, 120);
assert.equal(cdg('LGL6H', '08R', 'A21N').fl, 100);
assert.equal(cdg('BUBLI7E', '26R', 'AT76').fl, 90);
assert.equal(cdg('LGL7A', '27L', 'B738').fl, 100);
assert.equal(cdg('MONOT7A', '27L').ft, 3000);
assert.equal(cdg('LGL6G', '09R', 'DH8D').ft, 5000);
assert.equal(cdg('LGL6G', '09R', 'UNK'), null);
assert.equal(cdg('OKASI6G', '09R', 'AT76'), null);
assert.equal(cdg('LGL6G', '26R'), null);
assert.equal(cdg('LGL5G'), null); // AIRAC imprécis ou SID devenue obsolète
assert.equal(cdg('', '09R'), null);
assert.equal(publishedInitialClimb({icao:'LFBD',rwy:'23',sid:'OBLOC6P',aircraft:'A320'}).fl, 70);
assert.equal(publishedInitialClimb({icao:'LFBD',rwy:'29',sid:'OBLOC6R',aircraft:'A320'}).fl, 70); // pas le minimum de segment à 5000
assert.equal(publishedInitialClimb({icao:'LFBD',rwy:'05',sid:'OBLOC6P',aircraft:'A320'}), null);
assert.equal(publishedInitialClimb({icao:'EGCC',rwy:'23L',sid:'SANB1Y',aircraft:'A320'}).ft, 5000);
assert.equal(publishedInitialClimb({icao:'EGCC',rwy:'23R',sid:'SANB1Y',aircraft:'A320'}), null);
assert.equal(publishedInitialClimb({icao:'EGCC',rwy:'23R',sid:'LISTO2R',aircraft:'AT76'}).ft, 5000);

function prepare(icao, rwy, sid, aircraft = 'A320', cruise = 29000, lang = 'fr') {
  const p = parse({
    origin:{icao_code:icao,plan_rwy:rwy},
    destination:{icao_code:'LFBD',name:'Bordeaux'},
    aircraft:{icaocode:aircraft}, atc:{callsign:'LAT5799'},
    general:{route:sid + ' DCT',initial_altitude:cruise}
  });
  const c = new Controller({settings:{lang},delay:0});
  c.setPlan(p); c.squawk = '1261';
  return c;
}
let c=prepare('LFPG','09R','LGL6G');
c.giveClearance();
assert.match(c.expect.msg.text,/LGL6G.*piste 09R.*montée initiale niveau 100/);
assert.equal(c.initialAlt.source, 'published');
assert.equal(c.clearedFt,10000);
assert.equal(c.clearedLevel,100);
assert.match(c.readbackText(), /niveau 100/i);
// Choix d'un autre SID manuellement : l'altitude suit la piste et le SID diffusés.
assert.ok(c.setDepartureSid('OKASI6G','09R'));
c.giveClearance();
assert.match(c.expect.msg.text,/OKASI6G.*montée initiale niveau 120/);
assert.equal(c.clearedFt,12000);

c=prepare('LFPG','09R','LGL6G'); c.depRwy={name:'26L'};
c.giveClearance();
assert.match(c.expect.msg.text,/départ radar.*piste 26L.*niveau 70/);
assert.equal(c.initialAlt.source,'fallback');

c=prepare('EGCC','23L','SANB1Y','A320',35000,'en');
c.giveClearance();
assert.match(c.expect.msg.text,/SANB1Y.*runway 23L.*climb 5000 ft/);
assert.equal(c.clearedFt,5000);
assert.equal(c.clearedLevel,null);
c.phase='departure';
assert.match(c.onCheckin().text,/flight level 150/); // la montée ultérieure existe toujours

c=prepare('LFPG','09R','OKASI6G','A320',8000);
c.giveClearance();
assert.equal(c.initialAlt.source,'fallback');
assert.equal(c.clearedFt,7000);

c=prepare('LFXX','05','ABC1Q'); c.dep={icao:'LFXX',alt:5000,frequencies:[],runways:[]};
c.giveClearance();
assert.equal(c.initialAlt.source,'fallback');
assert.equal(c.clearedFt,10000);
assert.equal(c.clearedLevel,null);

console.log('OK clairance initiale : piste/SID/avion, FL et pieds, changement de SID, secours et montée suivante');
