'use strict';
const assert=require('node:assert/strict');
const {Controller}=require('../src/controller');
const {parse}=require('../src/simbrief');
const RW=require('../src/runways');
const lfbo={icao:'LFBO',name:'Toulouse',lat:43.63,lon:1.36,alt:499,runways:[
  {lat:43.634,lon:1.363,hdg:145,lengthM:3500,widthM:45,primary:'14L',secondary:'32R'}
],freqs:[{type:'ground',mhz:121.9,name:'Toulouse Sol'}]};
const lfpg={...lfbo,icao:'LFPG',name:'Charles de Gaulle',freqs:[{type:'ground',mhz:121.8,name:'De Gaulle Sol'}]};
function rig(lang,arrival=false) {
  const c=new Controller({delay:0,copilotDelay:0,speechMsPerChar:0,settings:{lang,hearOthers:false,copilotMode:true}});
  c.setPlan(parse({general:{icao_airline:'LAT',flight_number:'026',initial_altitude:'30000'},atc:{callsign:'LAT026'},
    origin:{icao_code:'LFBO',plan_rwy:'32R',pos_lat:'43.63',pos_long:'1.36'},
    destination:{icao_code:'LFPG',pos_lat:'49.01',pos_long:'2.55'},navlog:{fix:[]}}));
  c.setAirports(lfbo,lfpg);
  c.depRwy=RW.ends(lfbo.runways).find(r=>r.name==='32R');
  c.lastUser={lat:43.63,lon:1.36,alt:499,onGround:true};
  const r={via:[{twy:'P'},{twy:'T'},{twy:'PT'},{twy:'S4'},{rwy:'14L'}],points:[c.lastUser],stand:'B10',standLinked:true};
  c.taxiNet=()=>({toRunway:()=>r,toStand:()=>r});
  c.phase=arrival?'landed':'cleared';
  c.station='ground';c.stationAptKey=arrival?'arr':'dep';
  const msg=arrival?c.onCheckin():c.giveTaxi();
  clearTimeout(c.copilotTimer);
  return {c,msg};
}
const matchVoice = (m,lang) => {
  assert.match(m.text,/via P, T, PT, S4/);
  assert.match(m.say, lang==='fr'
    ? /via Papa, Tango, Papa Tango, Sierra 4, traversez piste 14 gauche/
    : /via Papa, Tango, Papa Tango, Sierra four, cross runway one four left/);
};
for(const lang of ['fr','en']) {
  for(const arrival of [false,true]) {
    const {c,msg}=rig(lang,arrival);
    matchVoice(msg,lang);
    c.copilotReply();
    const reply=c.log.at(-1);
    assert.equal(reply.kind,'me');
    assert.equal(reply.byCopilot,true);
    matchVoice(reply,lang);
    if(arrival){assert.match(reply.text,/B10/);assert.match(reply.say,/Bravo (10|one zero)/);}
    if(lang==='fr')assert.match(reply.say,/^Roulons/);
    c.timers.forEach(clearTimeout);
  }
}
{
  const {c}=rig('fr');
  const st=c.current(c.lastUser);
  assert.ok(c.taxiReadbackVoice(c.readbackText(),st));
  assert.equal(c.taxiReadbackVoice(c.readbackText(),{...st,freq:118.1}),null);
  const actualPilotText='Roulons via B, Tricolore 026';
  c.pilotSays(actualPilotText,'readback');
  assert.equal(c.log.at(-1).text,actualPilotText);
  assert.doesNotMatch(c.log.at(-1).say,/Papa|Tango/);
  c.timers.forEach(clearTimeout);
}
console.log('Collationnement roulage FR/EN départ et arrivée : texte inchangé, alphabet OACI, traversée de piste, poste et autre fréquence vérifiés.');
