'use strict';
const assert=require('node:assert/strict');
const {TaxiNet}=require('../src/taxi');
const pa=require('../src/parking-airlines');
const lat=49,lon=2.55,points=[0,100,300,500,700].map(x=>({x,z:0,type:1}));
const parkings=[{x:100,z:35,name:13,number:12,radius:25,type:9},{x:500,z:35,name:12,number:19,radius:25,type:9},{x:300,z:35,name:14,number:1,radius:25,type:9},{x:700,z:35,name:15,number:9,radius:10,type:9}];
const raw={lat,lon,points,parkings,names:['','D'],paths:[
 ...points.slice(1).map((_,i)=>({type:1,start:i,end:i+1,nameIndex:1})),
 ...[1,3,2,4].map((p,i)=>({type:3,start:p,end:i,nameIndex:0}))]};
const net=new TaxiNet(raw,[]);
const own={lat,lon};
assert.equal(net.toStand(own,()=>false,18,['AFR']).stand,'B12','without codes, normal choice');
const data={parking:new Map(),airlines:new Map()};let records=[];
const reader=buf=>{let i=0;return{readInt32(){const n=buf.readInt32LE(i);i+=4;return n},readUint32(){const n=buf.readUInt32LE(i);i+=4;return n},readFloat32(){const n=buf.readFloatLE(i);i+=4;return n},readString8(){const s=buf.toString('latin1',i,i+8).replace(/\0/g,'');i+=8;return s},remaining(){return buf.length-i}}};
const root=Buffer.alloc(4);root.writeInt32LE(parkings.length);pa.collect(data,{type:0,data:reader(root)});
const codes=[['DLH'],['AFR','KLM'],[],['AFR']];
for(let i=0;i<parkings.length;i++){
 const p=parkings[i],id=100+i;
 // Children may arrive before the parent. The exact numeric child type is not assumed.
 for(let k=0;k<codes[i].length;k++){const buf=Buffer.alloc(8);buf.write(codes[i][k]);pa.collect(data,{type:99,parentUniqueRequestId:id,isListItem:true,itemIndex:k,data:reader(buf)});}
 const buf=Buffer.alloc(20);buf.writeInt32LE(p.name,0);buf.writeUInt32LE(p.number,4);buf.writeFloatLE(p.x,8);buf.writeFloatLE(p.z,12);buf.writeInt32LE(codes[i].length,16);
 pa.collect(data,{type:15,uniqueRequestId:id,itemIndex:i,data:reader(buf)});
}
records=pa.complete(data);assert.equal(records.length,4);assert.equal(pa.apply(net,records),3);
const picked=net.toStand(own,()=>false,18,['AFR','AF']);assert.equal(picked.stand,'A19');assert.equal(picked.airline,'AFR');
const fallback=net.toStand(own,p=>p.number===19,18,['AFR']);assert.equal(fallback.stand,'C1');assert.equal(fallback.airline,null,'fallback to unassigned, not another airline');
assert.equal(net.toStand(own,()=>false,18).stand,'B12','no preference on non-LAT aircraft');
const mismatched=new TaxiNet(raw,[]);pa.apply(mismatched,[{...records[1],x:9999}]);assert.equal(mismatched.parkings[1].airlines,undefined,'different scenery must not inherit code');
assert.equal(pa.complete({...data,expected:5}),null,'partial parking list not accepted');
assert.equal(net.toStand(own,p=>p.number===19||p.number===1||p.number===12,18,['AFR']),null,'undersized AFR not selected');
console.log('Portes Air France : codes scène, correspondance parent, poste éloigné compatible, occupation, taille et fallback vérifiés.');
