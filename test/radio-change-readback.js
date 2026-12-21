'use strict';

const assert=require('node:assert/strict');
const pilot=require('../src/pilot');
const P=require('../src/phrases');
const {Controller}=require('../src/controller');
const {parse}=require('../src/simbrief');
const plan=parse({origin:{icao_code:'LFPG',plan_rwy:'27R'},destination:{icao_code:'RJTT',plan_rwy:'34R'},
  atc:{callsign:'LAT3000'},general:{route:'DCT',initial_altitude:30000}});
const apt={icao:'RJTT',lat:35.55,lon:139.78,alt:21,ilsRunways:['34L','34R'],runways:[
  {lat:35.545,lon:139.762,hdg:157,lengthM:3000,widthM:60,primary:'16R',secondary:'34L'},
  {lat:35.553,lon:139.795,hdg:157,lengthM:3360,widthM:60,primary:'16L',secondary:'34R'}
]};

for (const [phrase,intent,key,value] of [
  ['Impossible 190 nœuds, Tricolore 3000','unablespeed'],
  ['on ne peut pas maintenir cent quatre-vingt-dix nœuds','unablespeed'],
  ['unable one nine zero knots','unablespeed'],
  ["we can't maintain 190",'unablespeed'],
  ['impossible niveau 190','unableclearance'],
  ['maintenons 190 nœuds','readback'],
  ['on préfère la 34L','requestrunway','runway','34L'],
  ["we'd prefer three four left",'requestrunway','runway','34L'],
  ['on préférerait piste trois quatre Lima','requestrunway','runway','34L'],
  ['on voudrait la piste 34L','requestrunway','runway','34L'],
  ["we'd like runway 34 left",'requestrunway','runway','34L'],
  ['could we get 34L','requestrunway','runway','34L'],
  ['on préfère la 34L ou la 34R','requestrunway','runway',null],
  ['request runway 34 left or 34 right','requestrunway','runway',null],
  ['demandons une autre piste','requestrunway','runway',null],
  ['attendons piste trois quatre gauche','readback'],
  ['on aimerait un direct vers Alpha Bravo Charlie','requestdirect','fix','ABC'],
]) {
  const result=pilot.parse(phrase);
  assert.equal(result.intent,intent,phrase);
  if (key) assert.equal(result[key],value,phrase);
}

assert(pilot.verticalReadbackOk(pilot.parse('maintenons trois mille cinq cents pieds'),{kind:'alt',ft:3500}));
assert(pilot.verticalReadbackOk(pilot.parse('maintain three thousand five hundred feet'),{kind:'alt',ft:3500}));
assert(!pilot.verticalReadbackOk(pilot.parse('maintain flight level 30'),{kind:'alt',ft:3000}));
assert(!pilot.verticalReadbackOk(pilot.parse('cinq mille pieds, Tricolore 3000'),{kind:'alt',ft:3000}));

function newController(lang) {
  const c=new Controller({settings:{lang}});
  c.setPlan(plan);
  c.setAirports(null,apt);
  c.weather=()=>({wind:{dir:337,kt:10},source:'simu'});
  c.respond=fn=>fn();
  c.runways();
  c.phase='cruise'; c.station='center';
  return c;
}
for (const lang of ['fr','en']) {
  const fr=lang==='fr', c=newController(lang);
  const say=text=>{ c.pilotSays(text); return c.lastToUser.text; };

  assert.match(say(fr ? 'on préfère la 34L' : "we'd prefer three four left"),/34L/);
  assert.equal(c.arrRwy.name,'34L');
  assert.equal(c.lastToUser.expectedApproach.rwy,'34L');
  assert.match(say(fr?'impossible 190 nœuds':'unable 190 knots'),/vitesse réalisable|speed you can maintain/);
  assert.equal(c.arrRwy.name,'34L');

  // Deux champs dans la clairance ILS. Le numéro 3000 de l'indicatif ne vaut
  // pas altitude, même si la piste et le mot ILS ont été collationnés.
  let acknowledged=0;
  const issue=()=>{
    c.phase='approach'; c.station='approach'; c.flags.ilsPending=true;
    c.say('approach','arr',[fr?'autorisé approche ILS piste':'cleared ILS approach runway',P.runway('34L',lang),',',
      fr?'maintenez':'maintain',P.altitude(3000,lang)],[ '34L','3000' ],()=>{acknowledged++});
  };
  issue();
  assert.match(say(fr?'ILS piste 34 gauche, 4000 pieds, Tricolore 3000':'ILS runway 34 left, 4000 feet, Tricolore 3000'),/3000 ft/);
  assert.doesNotMatch(c.lastToUser.text,/34L|autorisé approche|cleared ILS/);
  assert.equal(acknowledged,0);
  assert.match(say(fr?'répétez':'say again'),/collationnez uniquement l’altitude|read back altitude only/);
  assert.equal(say(c.readbackText()),c.lastToUser.text);
  assert.equal(acknowledged,1);
  assert.equal(c.expect,null);

  issue();
  assert.match(say(fr?'ILS piste 34 droite, 4000 pieds, Tricolore 3000':'ILS runway 34 right, 4000 feet, Tricolore 3000'),/34L.*3000 ft/);
  assert.equal(acknowledged,1);
  assert.match(say(fr?'ILS piste 34 gauche, niveau 30':'ILS runway 34 left, flight level 30'),/collationnez uniquement l’altitude|read back altitude only/);
  assert.doesNotMatch(c.lastToUser.text,/34L/);
  assert.match(say(fr?'ILS piste 34 droite, 3000 pieds':'ILS runway 34 right, 3000 feet'),/34L/);
  assert.equal(acknowledged,1);
  say(fr?'ILS piste 34 gauche, trois mille pieds':'ILS runway 34 left, three thousand feet');
  assert.equal(acknowledged,2);
  assert.equal(c.expect,null);

  c.flags.ilsPending=false;
  c.phase='descent';
  c.say('center',null,[fr?'descendez':'descend',P.level(110,lang)],[ '110' ],()=>{acknowledged++});
  const pending=c.expect;
  say(fr?'impossible 190 nœuds':'unable 190 knots');
  assert.equal(c.expect,pending,'la demande ne remplace jamais une clairance en attente');
  assert.match(say(fr?'descendons niveau 210':'descending flight level 210'),/110/);
  assert.match(c.lastToUser.text,/collationnez uniquement le niveau|read back level only/);
  say(fr?'niveau un un zéro':'flight level one one zero');
  assert.equal(acknowledged,3);
  assert.equal(c.expect,null);

  // Un cap erroné ne devient pas juste parce que le bon nombre figure
  // dans l'indicatif ou ailleurs : réémettre la clairance entière.
  c.say('approach','arr',[fr?'prenez le cap':'fly heading',{text:'320',say:'320'},',',
    fr?'descendez à':'descend to',P.altitude(3000,lang)],[ '320','3000' ]);
  assert.match(say(fr?'prenons cap 310, 4000 pieds, Test 320':'heading 310, 4000 feet, Test 320'),/320.*3000 ft/);
  assert.match(say(fr?'prenons cap 320, 4000 pieds':'heading 320, 4000 feet'),/collationnez uniquement l’altitude|read back altitude only/);
  assert.doesNotMatch(c.lastToUser.text,/320/);
  say(fr?'3000 pieds':'3000 feet');
  assert.equal(c.expect,null);

  // Un changement de fréquence pendant le délai annule la demande précédente.
  let pendingReply;
  c.respond=fn=>{pendingReply=fn;};
  c.pilotSays('on préfère la 34R');
  const previous=c.lastToUser;
  c.station='tower'; c.stationAptKey='arr';
  pendingReply();
  assert.equal(c.lastToUser,previous);
  assert.equal(c.arrRwy.name,'34L');
}
console.log('Radio FR/EN : demandes naturelles, changements bornés à la fréquence, correction ciblée d’altitude et de niveau');
