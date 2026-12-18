'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo');
const {AirportTraffic,localAirport}=require('../src/airport-traffic');
const {Engine}=require('../src/engine');
const {build}=require('../src/plan');

const MIN=60000, t=Date.UTC(2026,11,18,21,32);
const CDG={icao:'LFPG',lat:49.01,lon:2.55,alt:392};
const EHAM={icao:'EHAM',lat:52.308,lon:4.768,alt:-11};
const EBBR={icao:'EBBR',lat:50.901,lon:4.484,alt:184};
const A={LFPG:CDG,EHAM,EBBR};
const user={lat:49.01,lon:2.57,onGround:true,alt:390,gs:0};
const cfg={enabled:true,now:t,user,candidates:[CDG],airports:A,density:100,maxAi:30};
assert.equal(localAirport({...user,onGround:false,alt:31000},[CDG]),null);
assert.equal(localAirport({...user,onGround:false,alt:2900},[CDG]),CDG);
assert.equal(localAirport({...user,lat:40},[CDG]),null);
assert.deepEqual(new AirportTraffic().update({...cfg,enabled:false}),[]);
assert.deepEqual(new AirportTraffic().update({...cfg,density:0}),[]);
assert.equal(new AirportTraffic().update({...cfg,maxAi:4}).length,2);
assert.equal(new AirportTraffic().update({...cfg,radiusNm:20}).some(f=>f.airportRole==='arrival'),false);
const ambient=new AirportTraffic();
const base=Array.from({length:10},(_,i)=>({...user,callsign:'LAT'+i,from:'LFPG',to:'EHAM'}));
const movements=ambient.update({...cfg,contacts:base,blocked:new Set(['ZQA1001'])});
assert.equal(movements.filter(f=>f.airportRole==='stand').length,0);
assert.equal(movements.filter(f=>f.airportRole==='departure').length,3);
assert.equal(movements.filter(f=>f.airportRole==='arrival').length,2);
assert.ok(movements.every(f=>f.source==='airport-sim' && f.callsign!=='ZQA1001'));
const same=ambient.update({...cfg,now:t+1000,contacts:base});
assert.deepEqual(same.map(f=>f.id),movements.map(f=>f.id));

async function integrate() {
  const gen=new AirportTraffic();
  const live=new Map(), actions=[];
  let id=0, clock=t;
  const sim={
    objects:()=>live,
    createParked:async (title,cs,icao)=>{
      assert.equal(icao,'LFPG');
      live.set(++id,{lat:49.04,lon:2.59,alt:392,gs:0,onGround:true});
      actions.push({action:'stand',cs,id}); return id;
    },
    setPlan:async (id,cs)=>{ actions.push({action:'depart',cs,id,clock}); },
    createEnroute:async (title,cs,num,p,frac)=>{
      const f=eng.flights.find(x=>x.callsign===cs);
      live.set(++id,{...geo.along(A[f.from],A[f.to],frac),alt:8500,gs:270,onGround:false});
      actions.push({action:'arrival',cs,id,clock}); return id;
    },
    remove:async id=>{ live.delete(id); actions.push({action:'remove',id}); }
  };
  const eng=new Engine({sim,airports:A,settings:{airportTraffic:true,maxAi:30,density:100},models:{pick:(_,type)=>({title:type,type})},
    plans:f=>({path:f.callsign,cruise:20000,waypoints:0})});
  const run=async (at, params={})=>{
    clock=at;
    const active=new Set([...eng.state].filter(([,st])=>st.objectId!=null).map(([id])=>id));
    eng.setFlights(gen.update({...cfg, now:at, active, contacts:eng.aircraft(),...params}));
    return eng.tick(at,params.user||user,at);
  };
  eng.hold('LFPG',2*MIN,t);
  let rows=await run(t);
  assert.equal(rows.length,1);
  assert.equal(rows[0].source,'airport-sim');
  await run(t+5000);
  assert.equal(actions.filter(f=>f.action==='stand').length,2);
  assert.equal(actions.filter(f=>f.action==='arrival'||f.action==='depart').length,0);
  await run(t+2*MIN+5000);
  for(let second=10;second<=50;second+=5) await run(t+2*MIN+second*1000);
  assert.ok(actions.some(f=>f.action==='depart'));
  assert.ok(actions.some(f=>f.action==='arrival'));
  assert.ok(eng.aircraft().some(f=>!f.onGround && f.to==='LFPG'));
  for (let i=3;i<18;i++) await run(t+i*MIN);
  assert.equal(actions.filter(f=>f.action==='depart').length,3);
  assert.equal(actions.filter(f=>f.action==='arrival').length,2);
  assert.ok(actions.filter(f=>f.action==='arrival')[1].clock-actions.find(f=>f.action==='arrival').clock >= MIN);
  rows=await run(t+18*MIN,{enabled:false});
  assert.equal(live.size,0);
  assert.deepEqual(rows,[]);
}
const hint=build(CDG,EHAM,{dep:'09R',arr:'18C'}).xml;
assert.match(hint,/<RunwayNumberFP>9<\/RunwayNumberFP>\s+<RunwayDesignatorFP>RIGHT/);
assert.match(hint,/<RunwayNumberFP>18<\/RunwayNumberFP>\s+<RunwayDesignatorFP>CENTER/);
assert.doesNotMatch(build(CDG,EHAM,{arr:'<x>'}).xml,/RunwayNumberFP|<x>/);
integrate().then(()=>console.log('Trafic aéroport : LFPG, portes, départs, arrivées, espacement, protection et retrait vérifiés sur SimConnect simulé')).catch(e=>{console.error(e);process.exitCode=1;});
