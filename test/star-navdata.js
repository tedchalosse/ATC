'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo'), star=require('../src/star-navdata'), descent=require('../src/descent');
const airport={icao:'ZZZZ',name:'Test',lat:49,lon:8,alt:400,runways:[{lat:49,lon:8,hdg:240,lengthM:3500,widthM:45,primary:'24R',secondary:'06L'}]};
const point=n=>geo.dest(airport,60,n);
const leg=(ident,n,desc,ft,ft2=0,type=18)=>({type,ident,...point(n),desc,metres:ft*.3048,metres2:ft2*.3048});
const first=leg('BEKAR',65,4,12000,15000,15), second=leg('QX001',45,2,10000),
  third=leg('QX002',30,2,7000), fourth=leg('QX003',18,1,4000);
const repeat=l=>({...l,type:15});
const procedure={name:'BEKAR1A',common:[repeat(second),third],enroute:[{name:'BEKAR',legs:[first,second]}],
  runways:[{runway:'24R',legs:[repeat(third),fourth]}]};
airport.navStars=[procedure];
const plan={origin:{...point(160),icao:'AAAA'},dest:{...airport,runway:'24R'},star:'BEKAR1A',
  fixes:[{ident:'TOD',...point(100),stage:'DES',alt:29000},...[first,second,third,fourth].map(x=>({...x,alt:1234,stage:'DES',sidstar:true,via:'BEKAR1A'}))]};
const d=descent.profile(plan,airport);
assert(d.sceneStar);
assert.deepEqual(d.restrictions.map(r=>[r.ident,r.min,r.max,r.unit,r.exact]),[
  ['BEKAR',120,150,'alt',false],['QX001',100,null,'alt',false],['QX002',70,null,'alt',false],['QX003',40,40,'alt',true]]);
let target=descent.nextClearance(d,{...point(75),ialt:20000},20000,true,airport.alt);
assert.equal(target.fl,150);assert.equal(target.unit,'alt');assert.equal(target.basis,'MSFS STAR BEKAR1A');
assert.equal(descent.minimumAhead(d,{...point(80)}),12000);
assert.equal(descent.nextClearance(d,{...point(60),ialt:15000},15000,true,airport.alt).fl,100);
assert.equal(descent.nextClearance(d,{...point(40),ialt:10000},10000,true,airport.alt).fl,70);
assert.equal(descent.nextClearance(d,{...point(25),ialt:7000},7000,true,airport.alt).fl,40);
assert.equal(descent.nextClearance(d,{...point(25),ialt:4000},4000,true,airport.alt),null);
assert.equal(descent.nextClearance(d,{...geo.dest(point(45),150,10),ialt:14000},14000,true,airport.alt),null);
assert.equal(descent.minimumAhead(d,{...geo.dest(point(45),150,10)}),12000);
assert.equal(descent.profile({...plan,dest:{...plan.dest,runway:'06L'}},airport).restrictions.length,0);
assert.equal(descent.profile({...plan,fixes:plan.fixes.filter(x=>x.ident!=='QX001')},airport).restrictions.length,0);
assert.equal(descent.profile({...plan,fixes:plan.fixes.map(x=>x.ident==='QX001'?{...x,lat:x.lat+1}:x)},airport).restrictions.length,0);
assert.equal(descent.profile({...plan,fixes:plan.fixes.map(x=>({...x,via:'WRONG1A'}))},airport).restrictions.length,0);
assert.equal(descent.profile(plan,{...airport,navStars:[procedure,procedure]}).restrictions.length,0);
assert.equal(descent.profile(plan,{...airport,navStars:[{...procedure,common:[repeat(second),{...third,type:14}]}]}).restrictions.length,0);
assert.equal(descent.profile(plan,{...airport,navStars:[{...procedure,common:[{...repeat(second),desc:4,metres2:2},third]}]}).restrictions.length,0);
// Raw packets simulate MSFS 2024 SDK field widths, type and parent IDs.
// Children can precede parents and must still match the correct transition.
const reader=buf=>{let i=0;return {remaining:()=>buf.length-i,readInt32(){const n=buf.readInt32LE(i);i+=4;return n},readFloat32(){const n=buf.readFloatLE(i);i+=4;return n},readFloat64(){const n=buf.readDoubleLE(i);i+=8;return n},readString8(){const s=buf.toString('latin1',i,i+8);i+=8;return s}}};
const data=star.init();
const collect=(type,key,parent,index,b)=>star.collect(data,{type,uniqueRequestId:key,parentUniqueRequestId:parent,itemIndex:index,isListItem:type!==0,data:reader(b)},(n,d)=>n+(d===2?'R':'L'));
const legBuf=l=>{const b=Buffer.alloc(40);b.writeInt32LE(l.type);b.write(l.ident,4);b.writeDoubleLE(l.lat,12);b.writeDoubleLE(l.lon,20);
b.writeInt32LE(l.desc,28);b.writeFloatLE(l.metres,32);b.writeFloatLE(l.metres2,36);return b;};
const root=Buffer.alloc(4);root.writeInt32LE(1);collect(0,1,0,0,root);
for(const [parent,legs] of [[43,procedure.runways[0].legs],[44,procedure.enroute[0].legs],[42,procedure.common]])
  for(const [index,l] of legs.entries())collect(7,parent*100+index,parent,index,legBuf(l));
const rt=Buffer.alloc(12);rt.writeInt32LE(24);rt.writeInt32LE(2,4);rt.writeInt32LE(2,8);collect(12,43,42,0,rt);
const en=Buffer.alloc(12);en.write('BEKAR');en.writeInt32LE(2,8);collect(13,44,42,0,en);
const ar=Buffer.alloc(24);ar.write('BEKAR1A');ar.writeInt32LE(0,8);ar.writeInt32LE(1,12);ar.writeInt32LE(1,16);ar.writeInt32LE(2,20);collect(11,42,1,0,ar);
const records=star.complete(data);assert.equal(records.length,1);
assert.deepEqual(descent.profile(plan,{...airport,navStars:records}).restrictions.map(r=>[r.min,r.max]),d.restrictions.map(r=>[r.min,r.max]));
assert.equal(star.complete({...data,expected:2}),null);
data.legs.get(43).delete(1);assert.deepEqual(star.complete(data),[]);
console.log('STAR scène MSFS : contraintes exactes/min/max, transitions et ordre, coordonnées, piste, paquets partiels/entrelacés/contradictoires OK.');
