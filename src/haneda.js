'use strict';
// MSFS training profile derived from Japan AIP RJTT AD2.24-STAR-12/14
// (31 OCT 2024) and AD2.24-IAC-1 ILS Z RWY34L (02 OCT 2025).
// https://nagodede.github.io/aip/japan/documents/RJTT_chart.pdf#page=94
// https://nagodede.github.io/aip/japan/documents/RJTT_chart.pdf#page=177
const geo = require('./geo');
const px = (lat,lon) => ({lat, lon});
const dd = (d,m,s) => d+m/60+s/3600;
const point = (a,b,c,x,y,z) => px(dd(a,b,c),dd(x,y,z));
const points = {
  XAC:point(34,42,44.1,139,24,50.5), ANZAC:point(34,50,28.8,139,41,46.7),
  TT450:point(34,52,54,139,47,6), TT451:point(34,50,16.8,139,57,34.3),
  TT452:point(34,51,13.2,140,6,0.1), TT453:point(34,54,38.5,140,13,25.9),
  WANDA:point(35,1,55.3,140,19,54.1), WEDGE:point(35,9,0.4,139,58,46.5),
  ARLON:point(35,15,25.3,139,58,59.8), APOLO:point(35,19,19.32,139,56,14.78)
};
const sequence = Object.keys(points).slice(0,-1);
const fixes = {ANZAC:13000,WANDA:13000,WEDGE:8000};
const ils = {ft:5000, ifNm:19.4, fafNm:14.9, variant:'Z'};
const id = value => String(value || '').toUpperCase().split('.')[0].replace(/[\s-]/g,'');
const starIds = new Set(['XAC1A','OSHIMA1A']);
const matchesStar = plan => plan?.dest?.icao === 'RJTT' && ['34L','34R'].includes(plan.dest.runway) && starIds.has(id(plan.star));

// Check identifiers *and* published geometry, independently of calculated OFP altitudes.
function starRoute(plan, route) {
  if (!matchesStar(plan)) return null;
  const start = route.findIndex(p => p.ident === 'XAC');
  if (start < 0) return null;
  const flown = route.slice(start).filter(p => !['TOC','TOD'].includes(p.ident)).slice(0,sequence.length);
  if (!sequence.every((name,i)=>flown[i]?.ident===name && geo.nm(flown[i],points[name]) <= 0.6)) return null;
  return flown.filter(p=>Object.hasOwn(fixes,p.ident)).map(p=>({...p, min:fixes[p.ident]/100,max:fixes[p.ident]/100,exact:true,unit:'alt'}));
}

function matchingIls(plan, runway, route) {
  const proc = id(plan?.dest?.approach);
  return runway === '34L' && route?.haneda === true && matchesStar(plan) &&
    (!proc || /^(?:(?:ILS|I)Z(?:RWY)?34L|(?:ILS|I)(?:RWY)?34LZ)$/.test(proc) ||
      plan.dest.runway === '34R' && /(?:RWY)?34R[A-Z]?$/.test(proc));
}

function afterWedge(user) {
  if (![user?.lat,user?.lon,user?.hdg].every(Number.isFinite) || user.onGround) return null;
  const course = geo.bearing(points.WEDGE,points.ARLON);
  const bearing = geo.bearing(points.WEDGE,user);
  const dist = geo.nm(points.WEDGE,user);
  const offset = geo.angle(course,bearing) * Math.PI / 180;
  const along = dist * Math.cos(offset), cross = dist * Math.sin(offset);
  const remaining = geo.nm(points.WEDGE,points.ARLON) - along;
  return cross <= 1.25 && geo.angle(user.hdg,course) <= 55 && along >= 0.5 && remaining > 0
    ? {remaining} : null;
}

function readyForIls(geometry,user) {
  return geometry.ahead >= ils.fafNm+.6 && geometry.ahead <= ils.ifNm+1 &&
    geometry.cross<1.25 && geometry.heading!=null && geometry.heading<=40 &&
    Number.isFinite(user.ialt) && Math.abs(user.ialt-ils.ft)<=200;
}

module.exports={points, sequence, starRoute, matchesStar, matchingIls, afterWedge, readyForIls, ils};
