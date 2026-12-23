'use strict';
// Export minimal MSFS-observed LAT traffic, never a schedule/radar-only target.
// Entertainment simulation; the historical aircraft position is simulated.
const MAX=120,TTL=5000,OWN_TTL=4000;
const bounded=(x,a,b)=>typeof x==='number'&&Number.isFinite(x)&&x>=a&&x<=b;
const fresh=(x,n,ttl)=>Number.isSafeInteger(x)&&x>0&&x<=n&&n-x<=ttl;
const cs=x=>typeof x==='string'&&/^[A-Z0-9][A-Z0-9-]{1,14}$/.test(x);
const icao=x=>typeof x==='string'&&/^[A-Z0-9]{4}$/.test(x);
const pos=x=>x&&bounded(x.lat,-90,90)&&bounded(x.lon,-180,180)&&bounded(x.alt,-2000,65000)&&bounded(x.gs,0,800)&&typeof x.onGround==='boolean';
const sources=new Set(['adsb','adsb-ground','adsb-terminal','adsb-history']);
const meta=status=>({app:'ATC',schema:1,source:'msfs',status});
function identity(plan){
 const f={callsign:plan?.callsign,origin:plan?.origin?.icao,dest:plan?.dest?.icao,generatedAt:plan?.generatedAt};
 return cs(f.callsign)&&icao(f.origin)&&icao(f.dest)&&f.origin!==f.dest&&Number.isSafeInteger(f.generatedAt)&&f.generatedAt>0?f:null;
}
function makeFrame({plan,own,aircraft,now=Date.now(),enabled,connected}){
 const flight=identity(plan);
 if(!flight)return meta('no-plan');
 if(!enabled)return meta('disabled');
 if(!connected||!pos(own)||!fresh(own.at,now,OWN_TTL))return meta('stale');
 const traffic=[];
 for(const a of aircraft||[]){
  if(!pos(a)||!fresh(a.at,now,TTL)||a.seenAt!==a.at||!bounded(a.hdg,-360,360)||!Number.isSafeInteger(a.objectId)||a.objectId<1||a.objectId>4294967295||!cs(a.callsign)||a.callsign===flight.callsign||!sources.has(a.source)||a.source==='adsb-history'&&a.historical!==true||a.source!=='adsb-history'&&a.historical===true||a.source==='adsb-ground'&&!a.onGround)continue;
  traffic.push({objectId:a.objectId,callsign:a.callsign,lat:a.lat,lon:a.lon,alt:a.alt,gs:a.gs,hdg:((a.hdg%360)+360)%360,onGround:a.onGround,at:a.at,source:a.source,historical:a.source==='adsb-history'});
 }
 // No unbounded export; nearest objects first. No additional SimConnect requests.
 traffic.sort((a,b)=>Math.hypot(a.lat-own.lat,((a.lon-own.lon+540)%360-180)*Math.cos(own.lat*Math.PI/180))-Math.hypot(b.lat-own.lat,((b.lon-own.lon+540)%360-180)*Math.cos(own.lat*Math.PI/180)));
 return {...meta('ok'),flight,observedAt:now,ownship:{lat:own.lat,lon:own.lon,alt:own.alt,gs:own.gs,onGround:own.onGround,at:own.at},traffic:traffic.slice(0,MAX)};
}
function readFrame(cache,{plan,revision,handle,enabled,connected,options,now=Date.now()}){
 const f=identity(plan);
 if(!f)return meta('no-plan');
 if(!enabled)return meta('disabled');
 if(!connected||!cache||cache.plan!==plan||cache.revision!==revision||cache.handle!==handle||cache.frame?.status!=='ok'||!fresh(cache.frame.observedAt,now,TTL)||!fresh(cache.frame.ownship?.at,now,OWN_TTL))return meta('stale');
 const traffic=cache.frame.traffic.filter(a=>fresh(a.at,now,TTL)&&options?.[a.source]===true);
 return {...cache.frame,traffic};
}
module.exports={makeFrame,readFrame,meta,identity};
