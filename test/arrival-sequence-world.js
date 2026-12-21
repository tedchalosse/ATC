'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo'), RW=require('../src/runways');
const {sequence,order}=require('../src/arrival-sequence');
const {vector}=require('../src/spacing-vector');
const {Controller}=require('../src/controller');
const t0=Date.UTC(2026,11,21,6);
const base={lat:52.36,lon:13.50}, parallel=geo.dest(base,150,.27);
const airport={icao:'EDDB',name:'Berlin',...base,alt:157,runways:[
  {...base,hdg:60,lengthM:4000,widthM:45,primary:'06L',secondary:'24R'},
  {...parallel,hdg:60,lengthM:3600,widthM:45,primary:'06R',secondary:'24L'}]};
const r=RW.ends(airport.runways)[0], r2=RW.ends(airport.runways)[2];
const point=(rw,n)=>geo.dest(rw.threshold,(rw.hdg+180)%360,n);
const user={...point(r,19),onGround:false,ias:220,gs:233,alt:4550,ialt:4550,agl:4393,at:t0,track:r.hdg,hdg:r.hdg};
const lead={...point(r,14.4),onGround:false,gs:165,alt:3500,at:t0,track:r.hdg,objectId:111,callsign:'DLH111',to:'EDDB',source:'adsb-terminal'};
const p={airport,runway:r,user,contacts:[lead],now:t0,ownCallsign:'LAT123'};
assert.equal(sequence(p).speed,190);
assert.equal(order(p).rank,2);
assert.equal(order({...p,contacts:[lead,{...lead,...point(r,11),objectId:112,callsign:'EZY112'}]}).rank,3);
assert.equal(order({...p,contacts:[lead,{...lead,objectId:999}]}).rank,2,'duplicate identity not counted');
for(const c of [
  {...lead,...point(r2,14.4)}, {...lead,nativeRunway:r2.name},
  {...lead,...geo.dest(point(r,14.4),150,.135)},
  {...lead,source:'schedule'}, {...lead,at:t0-5001}, {...lead,at:t0+1}
]) {
  assert.equal(order({...p,contacts:[c]}),null,JSON.stringify(c));
  assert.equal(sequence({...p,contacts:[c]}),null);
}
assert.equal(sequence({...p,runway:{...r,threshold:geo.dest(r.threshold,0,1)}}),null,'uncorroborated scene threshold');
assert.equal(sequence({...p,user:{...user,...point(r2,19)}}),null,'own aircraft on parallel');
const short={...lead,...point(r2,2),alt:airport.alt+700,agl:700};
assert.equal(RW.traffic(r,[short],{axes:RW.ends(airport.runways)}).final.length,0);
assert.equal(RW.traffic(r2,[short],{axes:RW.ends(airport.runways)}).final.length,1);
assert.equal(RW.traffic(r,[{...short,...point(r,2),track:240}],{axes:RW.ends(airport.runways)}).final.length,0,'opposite direction is not an arriving target');

const close={...lead,...point(r,17.4),objectId:113,callsign:'DLH113'};
assert.equal(sequence({...p,contacts:[lead,close]}),null,'nearest close contact must not be bypassed');
assert.equal(order({...p,contacts:[lead,close]}).callsign,'DLH113');
let t=t0;
const c=new Controller({delay:0,now:()=>t,settings:{lang:'en',hearOthers:false}});
const plan=require('../src/simbrief').parse({general:{icao_airline:'LAT',flight_number:'123',initial_altitude:'30000'},
  origin:{icao_code:'LFPG',pos_lat:'49',pos_long:'2.5'},
  destination:{icao_code:'EDDB',plan_rwy:'06L',pos_lat:'52.36',pos_long:'13.50'},navlog:{fix:[]}});
c.setPlan(plan);
c.setAirports({icao:'LFPG',lat:49,lon:2.5,alt:392,runways:[]},airport);
assert.equal(c.setRunwayChoice('arr',c.runwayChoices().arr.flight,'06L').ok,true);
c.phase='approach'; c.station='approach'; c.stationAptKey='arr'; c.flags.ilsReady=true;
const tx=[];c.on('tx',m=>{if(m.kind==='atc')tx.push(m);});
c.tick(user,[lead]);
t+=3000;c.tick({...user,at:t},[lead]); // same physical report, not another confirmation
assert.equal(tx.length,0);
t+=1000;c.tick({...user,at:t},[{...lead,at:t}]);
assert.equal(tx.filter(m=>m.purpose==='arrival-spacing').length,1);
assert(c.view().queue.some(x=>x.callsign===lead.callsign && /190 kt/.test(x.what)));
t+=6000;c.tick({...user,at:t},[lead]);
assert(!c.view().queue.some(x=>x.callsign===lead.callsign && /190 kt/.test(x.what)));
assert.equal(c.clearedFt,null);
assert.equal(vector({airport,runway:r,user,contacts:[lead],now:t0,profile:{ifNm:16.7,ft:5000},clearedFt:5000}),null,'no improvised heading outside published experiment corridor');
console.log('Worldwide scene-confirmed arrival spacing, overlapping parallels, duplicate identity, stale samples, closest traffic, real controller advisory and stale radar.');
// Final: physical blocker disappears or reports a stale position; neither
// is an observed runway vacation. Fresh confirmed off-runway report releases.
const finalUser={...user,...point(r,3),alt:airport.alt+1000,agl:1000,ialt:airport.alt+1000,at:t};
const ground={...lead,...geo.dest(r.threshold,r.hdg,.2),at:t,onGround:true,gs:12,alt:airport.alt,source:'adsb-terminal'};
c.phase='final'; c.station='tower'; c.stationAptKey='arr';
c.lastUser=finalUser;c.aircraft=[ground];
c.tryLanding(true);
assert(c.flags.waitLanding);
t+=9000;c.aircraft=[];
c.tryLanding(true);
assert(c.flags.waitLanding);
assert(tx.at(-1).text.includes('not confirmed clear'));
c.aircraft=[{...ground,...geo.dest(ground,150,.2),at:t-9000}];
c.tryLanding(false);
assert(c.flags.waitLanding);
c.aircraft=[{...ground,...geo.dest(ground,150,.2),at:t}];
c.tryLanding(false);
assert(c.flags.landingCleared);
console.log('Runway occupancy: stale or missing traffic does not imply runway clearance.');
