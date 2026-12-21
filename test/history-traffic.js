'use strict';
const assert=require('node:assert/strict');
const {FlyItalySource,referenceDay}=require('../src/flyitaly-source');
const {HistoryTraffic,localHistoryRows,plausibleParkingRows,standPool}=require('../src/history-traffic');
const {observedTraffic}=require('../src/observed-traffic');
const geo=require('../src/geo');
const now=Date.parse('2026-12-21T18:00:00Z'),date=referenceDay(now),base=Date.parse(date+'T18:00:00Z');
const rows=Array.from({length:16},(_,i)=>({icao:(0x4d0000+i).toString(16),callsign:'AFR'+(100+i),t:'A320',from:{airport:'LFPG',time:(base+(20+i)*60000)/1000,seen:'low'},to:{airport:'LFBO',time:(base+120*60000)/1000,seen:'ground'}}));
const airport={icao:'LFPG',lat:49,lon:2.55,alt:400,runways:[{lat:49,lon:2.55,hdg:90,lengthM:3500,widthM:45,primary:'09L',secondary:'27R'}]};
const stands=Array.from({length:22},(_,i)=>({...geo.dest(geo.dest(airport,0,0.65),90,i*.09-1),name:'A'+(i+1),radius:22,hdg:90,linked:true,commercial:true,airlines:['AFR']}));
const user={...geo.dest(airport,180,.7),at:now,simTime:now,onGround:true,alt:400};
const geometry=()=>({stands:[...stands,{...stands[0],name:'B9',linked:false},{...airport,name:'R1',linked:true,commercial:true,hdg:90,radius:25}]});
async function run(){
 assert.equal(date,'2026-12-14');
 assert.equal(localHistoryRows([...rows,rows[0],{...rows[0],icao:'bad'},{...rows[0],icao:'abcdef',callsign:'ZZZ710',dbFlags:1},{...rows[0],icao:'abcdef',callsign:'ZZZ711',from:{airport:'LFPG',time:now/1000,seen:'ground'}}],'LFPG',date,now).length,16);
 const arr={...rows[0],icao:'aaaaaa',callsign:'BAW78',from:null,to:{airport:'LFPG',seen:'ground',time:(base-25*60000)/1000}};
 assert.equal(localHistoryRows([arr],'LFPG',date,now)[0].role,'arr');
 // Lille had one close historical observation and many other observed
 // movements that day. Rank the close flight first, use the actual UTC
 // event time for the rest and never create invented identities.
 const dayRows=Array.from({length:12},(_,i)=>({...rows[i],from:{airport:'LFPG',seen:'low',time:(base-(8+i*.25)*60*60000)/1000}}));
 const dayCandidates=localHistoryRows([rows[15],...dayRows],'LFPG',date,now);
 assert.equal(dayCandidates.length,13);assert.equal(dayCandidates[0].callsign,rows[15].callsign);
 assert.equal(dayCandidates[0].tier,0);assert(dayCandidates.slice(1).every(x=>x.tier===2&&x.date===date));
 const alias={...dayRows[0],callsign:'AFR999',from:{airport:'LFPG',seen:'ground',time:(base+20*60000)/1000}};
 assert.equal(localHistoryRows([dayRows[0],alias],'LFPG',date,now)[0].callsign,'AFR999');
 assert.equal(localHistoryRows([dayRows[0],alias],'LFPG',date,now,new Set([dayRows[0].icao+'|'+dayRows[0].callsign]))[0].callsign,dayRows[0].callsign,'existing observable identity stays stable');
 const event=(hex,cs,role,minutes)=>({icao:hex,callsign:cs,t:'A320',[role==='arr'?'to':'from']:{airport:'LFPG',seen:'ground',time:(base+minutes*60000)/1000}});
 const rotations=[
   event('4a0001','AFR201','arr',-180),event('4a0001','AFR202','dep',180), // paired layover
   event('4a0002','AFR301','arr',-90),event('4a0002','AFR302','dep',-20), // already left
   event('4a0003','AFR401','arr',-30), // recent arrival
   event('4a0004','AFR501','dep',60), // departure soon
   event('4a0005','AFR601','arr',-300), // too old, no observed next leg
   event('4a0006','AFR701','dep',210), // too far away without arrival
   event('4a0007','AFR801','arr',120), // not arrived yet
   event('4a0008','AFR901','dep',-30),event('4a0008','AFR902','dep',30) // departure was last known event
 ];
 const realtime=plausibleParkingRows(rotations,'LFPG',date,now);
 assert.deepEqual(realtime.map(x=>x.callsign).sort(),['AFR202','AFR401','AFR501']);
 assert.equal(realtime[0].estimate,'rotation observée');
 assert.equal(realtime[0].arrivalAt,base-180*60000);assert.equal(realtime[0].departureAt,base+180*60000);
 assert.equal(plausibleParkingRows(rotations,'LFPG',date,now+240*60000).some(x=>x.hex==='4a0001'),false,'observed departure ends parking interval');
 assert.equal(plausibleParkingRows(rotations,'LFPG',date,now,new Set(['4a0001|AFR201']))[0].callsign,'AFR201','same parked aircraft retains its observed identity');
 assert.equal(standPool(geometry(),airport).length,22);
 let clock=now, key='',calls=[];
 const source=new FlyItalySource({now:()=>clock,key:()=>key,fetcher:async(url,opt)=>{
   calls.push({url,opt});return Response.json(url.includes('/lat/')?{now:clock/1000,ac:[{hex:'4d0000',flight:'AFR100 ',t:'A320',alt_baro:'ground',lat:49,lon:2.55,gs:0,seen_pos:1},{hex:'4d0001',alt_baro:3000}]}:{flights:url.includes('type=arrivals')?[arr]:rows});
 }});
 assert.equal((await source.history('LFPG',date)).status,'key-required'); assert.equal(calls.length,0);
 key='test-only-key'; assert.equal((await source.history('LFPG',date)).flights.length,16);
 assert.equal(calls[0].url,'https://api.flyitalyadsb.com/v2/flights/airport/LFPG?type=departures&date='+date);
 assert.equal(calls[0].opt.headers['X-Api-Key'],key);assert.equal(calls[0].opt.redirect,'error');
 assert.equal((await source.arrivals('LFPG',date)).status,'cooldown');
 clock+=1500;
 assert.equal((await source.arrivals('LFPG',date)).flights.length,1);
 clock+=1500;
 const sample=await source.ground(airport);assert.equal(sample.aircraft.length,1);assert.equal(sample.provider,'FlyItalyADSB');assert.equal(sample.presentHex.length,2);
 assert.equal(calls.at(-1).url,'https://api.flyitalyadsb.com/v2/lat/49.00000/lon/2.55000/dist/10');
 const limited=new FlyItalySource({now:()=>clock,key:()=>key,fetcher:async()=>new Response(null,{status:429,headers:{'Retry-After':'90'}})});
 assert.equal((await limited.history('LFPG',date)).status,'rate-limited');assert.equal((await limited.ground(airport)).status,'rate-limited');assert.equal(limited.blockedUntil,clock+90000);
 const malformed=new FlyItalySource({now:()=>clock,key:()=>key,fetcher:async()=>Response.json({flights:{bad:true}})});
 assert.equal((await malformed.history('LFPG',date)).status,'unavailable');
 clock=now;let count=0;const objects=new Map();
 const sim={objects:()=>objects,async createGroundObserved(title,f){assert.equal(title,'Exact AFR A320');assert.ok(rows.some(x=>x.callsign===f.callsign)||f.callsign===arr.callsign);const id=++count;objects.set(id,{...f,gs:0,onGround:true,at:clock});return id;},async remove(id){objects.delete(id);}};
 const h=new HistoryTraffic({sim,source:{history:async()=>({status:'ok',flights:rows}),arrivals:async()=>({status:'ok',flights:[arr]})},model:f=>({title:'Exact AFR A320',type:f.type,livery:true}),clock:()=>clock});
 const tick=async(extra={})=>{user.at=clock;for(const o of objects.values())o.at=clock;return h.tick({enabled:true,airport,user,geometry,maxAi:12,density:100,now:clock,...extra});};
 for(let i=0;i<5;i++){await tick();clock+=1000;}
 assert.equal(h.count(),12,'empty live source can be supplemented up to cap');
 assert.equal(h.aircraft().length,12);assert.ok(h.aircraft().every(a=>a.historical&&a.referenceDate===date&&a.source==='adsb-history'));
 assert.ok(h.rows().every(a=>a.status.includes('parking simulé')));
 const lost=h.units.values().next().value;
 await tick({blockedHex:new Set([lost.f.hex])});
 assert.ok(!h.claimed().has(lost.f.callsign),'matching live contact preempts historical');
 const own=h.units.values().next().value;
 const adjacent={...user,...geo.dest(own.stand,180,120/1852)};await tick({user:adjacent,currentUser:()=>adjacent});assert.equal(h.units.get(own.f.callsign),own,'confirmed parked plane survives normal proximity');
 const near={...user,...own.stand};await tick({user:near,currentUser:()=>near});
 assert.ok(!h.claimed().has(own.f.callsign),'nearby user stand remains clear');
 assert.equal(observedTraffic(true,[{source:'adsb-history',historical:false},...h.rows()]).length,h.rows().length);
 // A densely packed but geometrically valid apron is not artificially
 // made empty by an arbitrary 100 m gap. No overlapping gate radii.
 await tick({enabled:false});assert.equal(h.count(),0);assert.equal(objects.size,0);
 const compactStands=Array.from({length:14},(_,i)=>({...geo.dest(geo.dest(airport,0,.65),90,i*.034),name:'B'+(i+1),radius:21,hdg:90,linked:true,commercial:true,airlines:['AFR']}));
 let arrState='cooldown';
 const sparse=new HistoryTraffic({sim,source:{history:async()=>({status:'ok',flights:[rows[15],...dayRows]}),arrivals:async()=>arrState==='ok'?{status:'ok',flights:[arr]}:{status:arrState,flights:[]}},model:f=>({title:'Exact AFR A320',type:f.type,livery:true}),clock:()=>clock});
 const sparseTick=async(extra={})=>{user.at=clock;for(const o of objects.values())o.at=clock;return sparse.tick({enabled:true,airport,user,geometry:()=>({stands:compactStands}),maxAi:12,density:100,now:clock,...extra});};
 await sparseTick();assert.equal(sparse.next,clock+5000);assert.equal(sparse.stats.near,1);assert.equal(sparse.stats.day,12);
 arrState='ok';for(let i=0;i<5;i++){clock+=5000;await sparseTick();}
 assert.equal(sparse.count(),12,'sparse time window still fills compact valid parking positions');
 assert.ok(sparse.rows().some(x=>x.status.includes('horaire décalé')));
 const kept=[...sparse.units.values()].find(x=>x.f.callsign===arr.callsign);
 assert(kept);clock=sparse.next;arrState='cooldown';await sparseTick();assert.equal(sparse.units.get(arr.callsign),kept,'arrival retained across source cooldown');
 await sparseTick({enabled:false});assert.equal(objects.size,0);

 // Time-window expiry preserves a nearby confirmed model for a bounded grace period, not as live traffic.
 clock=now;const continuity=new HistoryTraffic({sim,source:{history:async()=>({status:'ok',flights:[rows[0]]}),arrivals:async()=>({status:'ok',flights:[]})},model:f=>({title:'Exact AFR A320',type:f.type,livery:true}),clock:()=>clock});
 let continuityUser={...user};const ct=async()=>{continuityUser.at=clock;for(const o of objects.values())o.at=clock;return continuity.tick({enabled:true,airport,user:continuityUser,geometry,maxAi:8,mode:'real',now:clock});};
 await ct();const original=continuity.units.get(rows[0].callsign);assert(original);continuityUser={...user,...geo.dest(original.stand,180,200/1852)};
 clock+=21*60000;await ct();assert.equal(continuity.units.get(rows[0].callsign),original);assert(continuity.rows()[0].status.includes('prolongé'));
 clock+=11*60000;await ct();assert.equal(continuity.count(),0);await continuity.clear();
 const noKey=new HistoryTraffic({sim,source:{history:async()=>({status:'key-required',flights:[]})},model:()=>{throw Error('must not invent')},clock:()=>clock});
 user.at=clock;await noKey.tick({enabled:true,airport,user,geometry,maxAi:20,now:clock});assert.equal(noKey.count(),0);assert.equal(noKey.status,'key-required');
 console.log('Historique FlyItalyADSB : source, identités, scènes, priorité live, positions confirmées et suppression vérifiés.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
