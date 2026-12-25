'use strict';
// Actual MSFS Sim adapter optional facility request using a fake SDK handle,
// no simulator/network, no write or aircraft control.
const assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {Sim}=require('../src/sim'),nav=require('../src/missed-approach-navdata');
const {reader,pack,wire,legs}=require('./missed-approach-navdata');
class MockHandle extends EventEmitter{
  constructor(unsupported=false){super();this.unsupported=unsupported;this.definitions=[];this.requests=[];this.sent=0;}
  addToDataDefinition(){}
  requestDataOnSimObject(){}
  addToFacilityDefinition(def,field){if(this.unsupported&&def===11)throw Error('Unsupported SDK');this.definitions.push({def,field});}
  requestFacilityData(def,request,icao){this.requests.push({def,request,icao});const id=++this.sent;return id;}
}
function rig(unsupported=false){const sim=new Sim(),h=new MockHandle(unsupported);sim.handle=h;sim.connected=true;sim.setup(h);return {sim,h};}
function packets(h,request){
 const send=(type,b,extra={})=>h.emit('facilityData',{type,data:reader(b),userRequestId:request,...extra});
 send(0,pack([['i',1]]));
 for(const i of [2,0,1])send(9,wire(legs[i]),{isListItem:true,parentUniqueRequestId:42,itemIndex:i});
 send(5,pack([['i',4],['i',89],['i',19],['i',2],['f',5000],['i',0],['i',3]]),{isListItem:true,uniqueRequestId:42,itemIndex:0});
 h.emit('facilityDataEnd',{userRequestId:request});
}
(async()=>{
 const {sim,h}=rig();
 assert.deepEqual(h.definitions.filter(x=>x.def===11).map(x=>x.field),nav.fields);
 const p=sim.airportMissedApproaches('ENGM'),req=h.requests.at(-1);
 assert.equal(req.def,11);assert.equal(req.icao,'ENGM');packets(h,req.request);
 const rows=await p;assert.equal(rows.length,1);assert.equal(rows[0].suffix,'Y');assert.equal(rows[0].legs[2].fix,'BAVAD');
 assert.equal(sim.facReq.has(req.request),false);
 const p2=sim.airportMissedApproaches('ENGM'),req2=h.requests.at(-1);h.emit('exception',{sendId:h.sent,exceptionName:'INVALID_DATA'});
 assert.equal(await p2,null);assert.equal(sim.facReq.has(req2.request),false);
 const p3=sim.airportMissedApproaches('ENGM');h.emit('quit');clearTimeout(sim.retry);assert.equal(await p3,null);assert.equal(sim.connected,false);
 const legacy=rig(true);assert.equal(await legacy.sim.airportMissedApproaches('ENGM'),null);assert(legacy.h.definitions.some(x=>x.def===8));assert(legacy.h.definitions.some(x=>x.def===10));
 assert.equal(legacy.h.requests.length,0);
 console.log('Actual Sim adapter: optional missed facility definition, bytes to exact variant, SDK rejection/disconnect/legacy fallback; no SimConnect writes or MSFS.');
})().catch(e=>{console.error(e);process.exitCode=1;});
