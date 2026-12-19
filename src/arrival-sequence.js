'use strict';
// Espacement expérimental de la simulation : contact physique en avant sur
// la même finale, jamais à partir d'une ligne de planning ou d'un écho ADS-B brut.
const geo = require('./geo');
const RW = require('./runways');
const MAX_SAMPLE_AGE=5000;
const speedFloor=180;
const usable=(o,now)=>o?.onGround===false && [o.lat,o.lon,o.alt,o.gs,o.at ?? o.seenAt,o.track ?? o.hdg].every(Number.isFinite) &&
  now-(o.at ?? o.seenAt)>=0 && now-(o.at ?? o.seenAt)<=MAX_SAMPLE_AGE;
function aligned(o,r,maxCross) {
  const pos=RW.project(r,o);
  return Math.abs(pos.cross)/geo.M_PER_NM<=maxCross && geo.angle(o.track ?? o.hdg,r.hdg)<=18
    ? -pos.along/geo.M_PER_NM : null;
}
function sequence({airport, runway, user, contacts, now, ownCallsign}) {
  if (airport?.icao!=='LFPG' || !Number.isFinite(airport.alt) || !runway || !usable(user,now) ||
      !Number.isFinite(user.ias) || user.ias<195 || user.ias>250 || user.gs<170 || user.gs>300 ||
      user.alt-airport.alt<2500 || user.alt-airport.alt>7000) return null;
  const mine=aligned(user,runway,.45);
  if (mine==null || mine<14 || mine>24) return null;
  const candidates=[];
  for(const a of contacts || []) {
    if (a.objectId==null || a.to!==airport.icao || !a.callsign || a.callsign===ownCallsign || !usable(a,now) ||
        a.gs<120 || a.gs>250 || a.alt-airport.alt<700 || a.alt>=user.alt+250 || user.alt-a.alt>4000) continue;
    const d=aligned(a,runway,.40);
    if (d==null || d<5) continue;
    const gap=mine-d;
    if (gap>=2.5 && gap<=9) candidates.push({a,gap});
  }
  candidates.sort((a,b)=>a.gap-b.gap);
  const lead=candidates[0];
  if (!lead) return null;
  const closure=user.gs-lead.a.gs;
  const horizon=Math.min(95,Math.max(30,(mine-12)/user.gs*3600));
  const predicted=lead.gap-closure*horizon/3600;
  if (closure<18 || predicted>4) return null;
  // Convertit l'écart de vitesse sol en réduction de vitesse indiquée, plafonnée
  // pour ne pas imposer une diminution excessive ni changer de procédure.
  const reduction=Math.min(30,Math.max(15,Math.ceil((closure+5)/5)*5));
  const speed=Math.max(speedFloor,Math.floor((user.ias-reduction)/5)*5);
  if (user.ias-speed<15) return null;
  return {objectId:lead.a.objectId,callsign:lead.a.callsign,leadAt:lead.a.at ?? lead.a.seenAt,gap:Math.round(lead.gap*10)/10,speed,runway:runway.name};
}
// Position de réinsertion sur un axe connu, sans extrapoler une future position.
function order({airport, runway, user, contacts, now, ownCallsign}) {
  if (airport?.icao !== 'LFPG' || !runway || !usable(user,now)) return null;
  const mine = aligned(user,runway,.45);
  if (mine == null || mine <= 0 || mine > 25) return null;
  const leaders = (contacts || []).filter(a=>a.objectId!=null && a.callsign && a.callsign!==ownCallsign &&
    a.to===airport.icao && usable(a,now))
    .map(a=>({a,d:aligned(a,runway,.4)}))
    .filter(({d})=>d!=null && d>0 && d<mine)
    .sort((a,b)=>b.d-a.d);
  const lead = leaders[0];
  return lead ? {rank:leaders.length+1, callsign:lead.a.callsign, objectId:lead.a.objectId,
    gap:mine-lead.d, runway:runway.name} : null;
}
module.exports={sequence,order};
