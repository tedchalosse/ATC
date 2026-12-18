'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const RW=require('../src/runways');
const {Controller}=require('../src/controller');
const {sequence}=require('../src/arrival-sequence');
const cdg={icao:'LFPG',name:'Paris Charles de Gaulle',lat:49.01,lon:2.55,alt:392,runways:[
  {lat:49.0255,lon:2.5570,hdg:86,lengthM:4200,widthM:45,primary:'08L',secondary:'26R'},
  {lat:48.9960,lon:2.5610,hdg:86,lengthM:4200,widthM:45,primary:'08R',secondary:'26L'}]};
const LYS={icao:'LFLL',name:'Lyon',lat:45.73,lon:5.09,alt:821,runways:[]};
const now=Date.UTC(2026,11,18,21);
const ends=RW.ends(cdg.runways), runway=ends.find(e=>e.name==='26R'), parallel=ends.find(e=>e.name==='26L');
const at=(rw,n)=>geo.dest(rw.threshold,(rw.hdg+180)%360,n);
const user={...at(runway,18),onGround:false,ias:220,gs:233,alt:4700,ialt:4700,agl:4300,at:now,hdg:runway.hdg,track:runway.hdg};
const lead={...at(runway,13.4),onGround:false,gs:165,alt:3600,at:now,track:runway.hdg,objectId:120,callsign:'AFR1534',to:'LFPG',source:'adsb-terminal'};
const params={airport:cdg,runway,user,contacts:[lead],now,ownCallsign:'LAT500'};
const winner=sequence(params);
assert.equal(winner?.callsign,'AFR1534');
assert.equal(winner?.speed,190);
for (const patch of [
  {at:now-6000}, {objectId:null}, {track:runway.hdg+50}, {gs:235}, {to:'LFPO'}, {alt:9000},
  {...at(parallel,13.4)}, {...at(runway,20)}, {...at(runway,16.5)}, {callsign:'LAT500'}
]) assert.equal(sequence({...params,contacts:[{...lead,...patch}]}),null,JSON.stringify(patch));
assert.equal(sequence({...params,user:{...user,...at(runway,11)}}),null);
assert.equal(sequence({...params,user:{...user,ias:150}}),null);
assert.equal(sequence({...params,user:{...user,ias:254}}),null);
assert.equal(sequence({...params,airport:LYS}),null);
for(const lang of ['fr','en']) {
  let t=now;
  const c=new Controller({delay:0,now:()=>t,settings:{lang,hearOthers:false}});
  const plan=require('../src/simbrief').parse({general:{icao_airline:'LAT',flight_number:'500',initial_altitude:'35000'},
    origin:{icao_code:'LFLL',pos_lat:'45.73',pos_long:'5.09'},
    destination:{icao_code:'LFPG',plan_rwy:'26R',pos_lat:'49.01',pos_long:'2.55'},navlog:{fix:[]}});
  c.setPlan(plan);
  c.setAirports(LYS,cdg);
  assert.equal(c.setRunwayChoice('arr',c.runwayChoices().arr.flight,'26R').ok,true);
  c.phase='approach'; c.station='approach'; c.stationAptKey='arr';
  c.flags.ilsReady=true;
  const tx=[];
  c.on('tx',m=>{if(m.kind==='atc')tx.push(m);});
  const tick=(dt,air=lead,u=user)=>{
    t+=dt;
    c.tick({...u,at:t},air ? [{...air,at:t}] : []);
  };
  tick(0);
  assert.equal(tx.length,0,'une mesure ne suffit pas');
  tick(1400,null);
  tick(2000);
  assert.equal(tx.length,0,'la perte intermédiaire remet la mesure à zéro');
  tick(3000);
  assert.equal(tx.length,1);
  assert.match(tx[0].text,lang==='fr'?/190 nœuds.*trafic devant vous/:/190 knots.*traffic ahead/);
  assert.equal(tx[0].purpose,'arrival-spacing');
  assert.equal(c.clearedFt,null,'la vitesse ne modifie pas l’altitude');
  assert.equal(c.expect,null,'l’avis facultatif ne bloque pas l’approche');
  assert(c.view().queue.some(x=>x.callsign==='AFR1534' && /190 kt/.test(x.what)));
  tick(4000);
  assert.equal(tx.length,1,'une seule consigne');
  tick(4000,null,{...user,...at(runway,11)});
  assert.equal(c.phase,'final','transfert Tour normal sous 12 NM');
}
console.log('LFPG arrivée : vitesse conditionnelle FR/EN, trajectoire de l’axe, exclusion parallèle/ancienne, transfert préservé');
