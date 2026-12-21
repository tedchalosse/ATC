'use strict';
// Espacement expérimental de simulation, sur l'axe confirmé par la scène.
// Ne prétend pas appliquer des minima ATC réels ou des séparations de sillage.
const geo = require('./geo');
const RW = require('./runways');
const MAX_SAMPLE_AGE=5000;
const speedFloor=180;
const usable=(o,now)=>o?.onGround===false && [o.lat,o.lon,o.alt,o.gs,o.at ?? o.seenAt,o.track ?? o.hdg].every(Number.isFinite) &&
  Math.abs(o.lat)<=90 && Math.abs(o.lon)<=180 && o.gs>0 &&
  now-(o.at ?? o.seenAt)>=0 && now-(o.at ?? o.seenAt)<=MAX_SAMPLE_AGE;
function sceneAxes(airport, runway) {
  if (!airport?.icao || !Number.isFinite(airport.alt) || !runway || !Number.isFinite(runway.hdg) ||
      ![runway.threshold?.lat,runway.threshold?.lon].every(Number.isFinite)) return null;
  const axes=RW.ends(airport.runways);
  const own=axes.find(r=>r.name===runway.name && geo.angle(r.hdg,runway.hdg)<1 &&
    geo.nm(r.threshold,runway.threshold)<.05);
  return own ? axes.filter(r=>r.name!==own.name) : null;
}
function aligned(o,r,maxCross,others=[]) {
  const pos=RW.project(r,o), d=-pos.along/geo.M_PER_NM, cross=Math.abs(pos.cross)/geo.M_PER_NM;
  if (cross>maxCross || geo.angle(o.track ?? o.hdg,r.hdg)>18 || d<=0) return null;
  // Un contact parallèle ou à mi-chemin entre deux axes n'est pas un
  // leader confirmé. Marge latérale conservatrice pour éviter la confusion.
  if (o.nativeRunway && o.nativeRunway!==r.name) return null;
  for (const other of others) {
    if (geo.angle(other.hdg,r.hdg)>35) continue;
    const q=RW.project(other,o);
    if (q.along<0 && Math.abs(q.cross)/geo.M_PER_NM<cross+.12) return null;
  }
  return d;
}
function leadersOnAxis({airport, runway, user, contacts, now, ownCallsign}) {
  const axes=sceneAxes(airport,runway);
  if (!axes || !usable(user,now)) return null;
  const mine=aligned(user,runway,.45,axes);
  if (mine==null || mine>30) return null;
  // La collection du contrôleur contient seulement les contacts ADS-B
  // confirmés physiquement par SimConnect ; rejeter une autre source si indiquée.
  const seen=new Set(), callsigns=new Set(), leaders=[];
  const normalized=s=>String(s||'').trim().toUpperCase();
  const recent=(contacts||[]).slice().sort((a,b)=>(b?.at??b?.seenAt??0)-(a?.at??a?.seenAt??0));
  for (const a of recent) {
    const cs=normalized(a?.callsign);
    if (!a || a.objectId==null || !cs || cs===normalized(ownCallsign) ||
        (a.source && !['adsb','adsb-terminal'].includes(a.source)) ||
        a.to!==airport.icao || !usable(a,now) || a.gs<90 || a.gs>300 ||
        a.alt-airport.alt< -50 || Math.abs(a.alt-user.alt)>4000 ||
        seen.has(a.objectId) || callsigns.has(cs)) continue;
    const d=aligned(a,runway,.4,axes);
    if (d==null || d>=mine) continue;
    seen.add(a.objectId); callsigns.add(cs); leaders.push({a,d,gap:mine-d});
  }
  leaders.sort((a,b)=>a.gap-b.gap);
  return {mine,leaders};
}
function sequence(opts) {
  const {airport,runway,user}=opts;
  const tracked=leadersOnAxis(opts);
  if (!tracked || !Number.isFinite(user.ias) || user.ias<195 || user.ias>250 ||
      user.gs<170 || user.gs>300 || user.alt-airport.alt<2500 || user.alt-airport.alt>7000) return null;
  const {mine,leaders}=tracked;
  if (mine<14 || mine>24) return null;
  const lead=leaders[0];
  // Ne jamais sauter le trafic le plus proche pour choisir un autre leader.
  if (!lead || lead.gap<2.5 || lead.gap>9 || lead.d<5 || lead.a.gs<120 ||
      lead.a.gs>250 || lead.a.alt-airport.alt<700 || lead.a.alt>=user.alt+250) return null;
  const closure=user.gs-lead.a.gs;
  const horizon=Math.min(95,Math.max(30,(mine-12)/user.gs*3600));
  const predicted=lead.gap-closure*horizon/3600;
  if (closure<18 || predicted>4) return null;
  const reduction=Math.min(30,Math.max(15,Math.ceil((closure+5)/5)*5));
  const speed=Math.max(speedFloor,Math.floor((user.ias-reduction)/5)*5);
  if (user.ias-speed<15) return null;
  return {objectId:lead.a.objectId,callsign:lead.a.callsign,leadAt:lead.a.at ?? lead.a.seenAt,gap:Math.round(lead.gap*10)/10,speed,runway:runway.name};
}
// Ordre observé, non réservé : contacts confirmés uniquement, pas de planning.
function order(opts) {
  const tracked=leadersOnAxis(opts);
  if (!tracked || tracked.mine>25) return null;
  const lead=tracked.leaders[0];
  return lead ? {rank:tracked.leaders.length+1, callsign:lead.a.callsign, objectId:lead.a.objectId,
    gap:lead.gap, runway:opts.runway.name} : null;
}
module.exports={sequence,order,aligned,sceneAxes};
