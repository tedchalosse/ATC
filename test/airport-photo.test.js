'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {bounds,url,createLoader}=require('../src/airport-photo');
const apt={icao:'LFPG',lat:49.01,lon:2.55};
const jpeg=()=>new Response(Uint8Array.from([255,216,255,1,255,217]),{headers:{'content-type':'image/jpeg'}});
test('bounded public airport-only WMS and WGS84 axis order',()=>{
 const b=bounds(apt),u=url(b);
 assert.equal(u.hostname,'data.geopf.fr');assert.equal(u.searchParams.get('CRS'),'EPSG:4326');
 assert.deepEqual(u.searchParams.get('BBOX').split(',').map(Number),[b.south,b.west,b.north,b.east]);
 assert.equal(bounds({icao:'KJFK',lat:40.6,lon:-73.7}),null);
 assert.equal(bounds({icao:'LFPG',lat:0,lon:0}),null);
 assert.equal(bounds({icao:'LFPG',lat:Infinity,lon:2}),null);
});
test('cache, concurrent deduplication and fallback without any overseas request',async()=>{
 let count=0,t=0;const load=createLoader(async()=>{count++;return jpeg()},()=>t);
 const [a,b]=await Promise.all([load(apt),load(apt)]);
 assert.equal(count,1);assert.equal(a.ok,true);assert.equal(a.image,b.image);assert.match(a.credit,/IGN/);
 assert.equal((await load({icao:'KJFK',lat:40.6,lon:-73.7})).ok,false);
 assert.equal(count,1);
 t=25*3600000;await load(apt);assert.equal(count,2);
});
test('refuse non-image response and limit failure retries',async()=>{
 let count=0,t=0;const load=createLoader(async()=>{count++;return new Response('<xml/>',{headers:{'content-type':'text/xml'}})},()=>t);
 assert.equal((await load(apt)).ok,false);await load(apt);assert.equal(count,1);
 t=11*60000;await load(apt);assert.equal(count,2);
});
