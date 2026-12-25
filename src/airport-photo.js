'use strict';
// Aerial background only. No flight/traffic/clearance data is transmitted.
// IGN BD ORTHO — Licence Ouverte Etalab 2.0.
// https://www.data.gouv.fr/datasets/bd-ortho-r
// https://cartes.gouv.fr/aide/fr/guides-utilisateur/utiliser-les-services-de-la-geoplateforme/diffusion/wms-raster/
const SOURCE='https://data.geopf.fr/wms-r';
const CREDIT='© IGN · BD ORTHO · Licence Ouverte 2.0 (prise de vue non temps réel)';
const MAX=3*1024*1024, TTL=24*60*60*1000, RETRY=10*60*1000;
function bounds(apt){
 if(!apt||!/^LF[A-Z]{2}$/.test(apt.icao||'')||!Number.isFinite(apt.lat)||!Number.isFinite(apt.lon)||apt.lat<41||apt.lat>52||apt.lon< -6||apt.lon>10)return null;
 const dLat=3/60, dLon=4.5/(60*Math.cos(apt.lat*Math.PI/180));
 const n=x=>Math.round(x*1e6)/1e6;
 return {south:n(apt.lat-dLat),west:n(apt.lon-dLon),north:n(apt.lat+dLat),east:n(apt.lon+dLon)};
}
function url(b){
 const u=new URL(SOURCE);
 for(const [k,v] of Object.entries({SERVICE:'WMS',VERSION:'1.3.0',REQUEST:'GetMap',LAYERS:'ORTHOIMAGERY.ORTHOPHOTOS',STYLES:'normal',CRS:'EPSG:4326',BBOX:[b.south,b.west,b.north,b.east].join(','),WIDTH:1536,HEIGHT:1024,FORMAT:'image/jpeg'}))u.searchParams.set(k,String(v));
 return u;
}
function createLoader(fetcher=globalThis.fetch,now=Date.now){
 const cache=new Map(),pending=new Map();
 return async function load(apt){
  const b=bounds(apt);
  if(!b)return {ok:false,status:'Vue aérienne hors couverture IGN France métropolitaine'};
  const key=apt.icao+':'+JSON.stringify(b), t=now();
  const cached=cache.get(key);
  if(cached&&t<cached.expires)return cached.value;
  if(pending.has(key))return pending.get(key);
  const p=(async()=>{
   let value={ok:false,status:'Vue aérienne IGN indisponible'};
   try{
    const response=await fetcher(url(b),{signal:AbortSignal.timeout(10000),redirect:'error'});
    const type=response.headers.get('content-type')||'';
    const len=Number(response.headers.get('content-length')||0);
    if(!response.ok||!type.toLowerCase().startsWith('image/jpeg')||len>MAX)throw Error('type');
    const reader=response.body.getReader(), chunks=[];let total=0;
    try{for(;;){const {done,value:chunk}=await reader.read();if(done)break;total+=chunk.byteLength;if(total>MAX){await reader.cancel();throw Error('size');}chunks.push(Buffer.from(chunk));}}finally{reader.releaseLock();}
    const data=Buffer.concat(chunks,total);
    if(data.length<4||data[0]!==255||data[1]!==216||data[2]!==255||data[data.length-2]!==255||data[data.length-1]!==217)throw Error('jpeg');
    value={ok:true,icao:apt.icao,bounds:b,image:'data:image/jpeg;base64,'+data.toString('base64'),credit:CREDIT};
   }catch{}
   cache.delete(key);cache.set(key,{value,expires:now()+(value.ok?TTL:RETRY)});
   while(cache.size>4)cache.delete(cache.keys().next().value);
   return value;
  })().finally(()=>pending.delete(key));
  pending.set(key,p);return p;
 };
}
module.exports={bounds,url,createLoader,CREDIT};
