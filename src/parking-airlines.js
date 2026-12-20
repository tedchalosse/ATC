'use strict';
// Optional MSFS 2024 facility data: parking airline codes. Independent
// definition: an unsupported SDK field cannot break taxiways/airport geometry.
// https://docs.flightsimulator.com/msfs2024/flighting/programming-apis/simconnect/api-reference/facilities/simconnect_addtofacilitydefinition/
const fields=['OPEN AIRPORT','N_TAXI_PARKINGS','OPEN TAXI_PARKING','NAME','NUMBER','BIAS_X','BIAS_Z','N_AIRLINES',
  'OPEN AIRLINE','NAME','CLOSE AIRLINE','CLOSE TAXI_PARKING','CLOSE AIRPORT'];
function collect(data,d){
  const b=d.data;
  if(d.type===0){data.expected=b.readInt32();return;}
  if(d.type===15){
    const p={index:d.itemIndex,name:b.readInt32(),number:b.readUint32(),x:b.readFloat32(),z:b.readFloat32(),count:b.readInt32()};
    if(data.parking.has(d.uniqueRequestId)||!Number.isInteger(p.index)||p.index<0)data.invalid=true;
    else data.parking.set(d.uniqueRequestId,p);
    return;
  }
  // The documented AIRLINE child has a single STRING8 member. Correlate
  // with the parent request ID, regardless of enum number across SDK builds.
  if(b.remaining()!==8||d.isListItem!==true||!Number.isInteger(d.itemIndex)||d.itemIndex<0){data.invalid=true;return;}
  const code=b.readString8().trim().toUpperCase();
  if(!data.airlines.has(d.parentUniqueRequestId)) data.airlines.set(d.parentUniqueRequestId,new Map());
  const list=data.airlines.get(d.parentUniqueRequestId);
  if(list.has(d.itemIndex)){data.invalid=true;return;}
  list.set(d.itemIndex,code);
}
function complete(data){
  if(data.invalid||!Number.isInteger(data.expected)||data.expected<0||data.expected!==data.parking.size)return null;
  const ids=new Set(),out=[];
  for(const [id,p] of data.parking){
    if(ids.has(p.index))return null;
    ids.add(p.index);
    const list=data.airlines.get(id)||new Map();
    if(!Number.isInteger(p.count)||p.count<0||p.count>80||list.size!==p.count)continue;
    const codes=Array.from({length:p.count},(_,i)=>list.get(i));
    if(codes.some(c=>!c||!/^[A-Z0-9]{2,6}$/.test(c)))continue;
    out.push({...p,airlines:[...new Set(codes)]});
  }
  return out;
}
function apply(net,records){
  if(!net||!Array.isArray(records))return 0;
  let count=0;
  for(const p of records){
    const raw=net.raw.parkings[p.index],actual=net.parkings[p.index];
    if(!raw||!actual||raw.name!==p.name||raw.number!==p.number||
       ![raw.x,raw.z,p.x,p.z].every(Number.isFinite)||Math.hypot(raw.x-p.x,raw.z-p.z)>1||
       !Array.isArray(p.airlines)||p.airlines.some(c=>!/^[A-Z0-9]{2,6}$/.test(c)))continue;
    actual.airlines=p.airlines.slice();
    if(p.airlines.length)count++;
  }
  return count;
}
module.exports={fields,collect,complete,apply};
