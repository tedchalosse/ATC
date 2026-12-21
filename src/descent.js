'use strict';

const geo = require('./geo');
const haneda = require('./haneda');
const navStar = require('./star-navdata');

// SIA, AD 2 LFBD DATA STAR RWY ALL RNAV CODE 01 et CONV INSTR 01 (eAIP du 26 NOV 2026).
// Valeurs de passage en niveaux de vol : [minimum, maximum] aux seuls points publiés.
const LFBD_STAR = {
  ROYAN2L: { ROYAN: [null, 150], ETPAR: [null, 120] },
  CNA2L: { CNA: [null, 200], BD011: [80, null], VAGNA: [null, 120] },
  LMG2L: { MARRE: [200, 240], CHALA: [160, 190], VAGNA: [null, 120] },
  VELIN2L: { VELIN: [null, 150], LIBRU: [null, 120] },
  MIRBA2L: { MIRBA: [null, 170], LIBRU: [null, 120] },
  VAVIX2L: { VAVIX: [null, 150], DIRAX: [null, 90] },
  ROYAN2K: { ROYAN: [null, 150] },
  CNA2K: { CNA: [null, 200] },
  LMG2K: { MARRE: [200, 240], CHALA: [160, 190] },
  MIRBA2K: { MIRBA: [null, 170] }
};

const valid = p => Number.isFinite(p?.lat) && Number.isFinite(p?.lon);
const procedureId = s => String(s || '').trim().toUpperCase().split('.')[0].replace(/\s/g, '');
const descendFix = f => /^(DES|DESCENT|ARR|APP)$/.test(f.stage);
const arrivalBuffer = (elevation, buffer) => Math.ceil((elevation + buffer) / 1000) * 1000;

function topOfDescent(plan) {
  const fixes = (plan?.fixes || []).filter(valid);
  const t = fixes.find(f => f.ident === 'TOD');
  const first = t || fixes.find(f => f.stage === 'DES' && f.ident !== 'TOC');
  return first ? { lat: first.lat, lon: first.lon, alt: first.alt, ident: first.ident, estimated: !t } : null;
}

function profile(plan, airport) {
  const route = [plan.origin, ...(plan.fixes || []), plan.dest].filter(valid);
  let length = 0;
  const points = route.map((p, i) => {
    if (i) length += geo.nm(route[i - 1], p);
    return { ...p, at: length };
  });
  const tod = points.find(p => p.ident === 'TOD');
  const oshima = haneda.starRoute(plan, points);
  if (oshima) return { points, tod, restrictions: oshima, haneda: true };
  const star = procedureId(plan.star);
  // DFS EDDB RNAV transition KLF24R (03 OCT 2024). Explicit ordered route
  // only; calculated navlog altitudes are not used as restrictions.
  // https://lubb.berlin-brandenburg.de/wp-content/uploads/Anlage-5-DFS-Vorstellung-PBN-Umstellung.pdf#page=9
  if(plan.dest.icao==='EDDB'&&plan.dest.runway==='24R'&&
      (star==='KLF24R'||points.some(p=>procedureId(p.via)==='KLF24R'))) {
    const ordered=['KLF','DB481','DB471'];
    const i=points.findIndex(p=>p.ident==='KLF');
    const terminal=points.slice(i).filter(p=>!['TOD','TOC'].includes(p.ident));
    if(i>=0&&ordered.every((ident,n)=>terminal[n]?.ident===ident)&&
      terminal.slice(0,3).every(p=>points.filter(x=>x.ident===p.ident).length===1)) {
      return {points,tod,restrictions:[{...terminal[1],min:80,max:null},{...terminal[2],min:60,max:null}],berlin:true};
    }
  }
  const published = plan.dest.icao === 'LFBD' && Object.hasOwn(LFBD_STAR, star) ? LFBD_STAR[star] : {};
  const terminal = points.filter((p, i) => descendFix(p) && procedureId(p.via) === star ||
    descendFix(points[i + 1] || {}) && procedureId(points[i + 1].via) === star);
  const positions = terminal.filter(p => Object.hasOwn(published, p.ident));
  // Vérifie la présence sur la route de la séquence publiée. Les points communs d'une autre
  // STAR ou un plan sans le début de la STAR ne suffisent pas pour activer ces limites.
  const restrictions = Object.keys(published).every((fix, i) => positions[i]?.ident === fix) ?
    positions.map(p => ({ ...p, min: published[p.ident][0], max: published[p.ident][1] })) : [];
  if(restrictions.length) return { points,tod,restrictions };
  // Do not guess missing publication restrictions from a calculated OFP.
  // Optional live MSFS records must match this STAR, runway, fix order and geometry.
  const scene=navStar.match(plan,points,airport);
  return scene?.restrictions.length ? {points,tod,restrictions:scene.restrictions,sceneStar:true} : { points, tod, restrictions };
}

function progress(route, user, maxGap = 20) {
  if (!valid(user)) return null;
  let closest = null;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1], b = route[i], length = b.at - a.at;
    if (length < 0.01) continue;
    const bearing = geo.bearing(a, b);
    const offset = geo.angle(bearing, geo.bearing(a, user));
    const distance = Math.max(0, Math.min(length, geo.nm(a, user) * Math.cos(offset * Math.PI / 180)));
    const gap = geo.nm(user, geo.along(a, b, distance / length));
    if (!closest || gap < closest.gap) closest = { at: a.at + distance, gap };
  }
  return closest && closest.gap <= maxGap ? closest.at : null;
}

function minimumAhead(data, user) {
  const at = progress(data.points, user, data.sceneStar ? 4 : 20);
  // A scene STAR is not a vectoring/MVA database. If off route, retain the
  // known published minima until a positively matched route position returns.
  if (at == null && !data.sceneStar) return null;
  const mins=data.restrictions.filter(p => (at==null||p.at>=at-.5)&&p.min!=null);
  return mins.length ? (data.sceneStar ? Math.max(...mins.map(p=>p.min)) : mins[0].min)*100 : null;
}

// A direct is intentionally limited to the next existing STAR fix. The imported
// navlog's calculated altitude is not a published crossing constraint.
function directCandidate(data, plan, runway, user, clearedFt, contacts, requested) {
  if (!data || data.haneda || !runway || plan?.dest?.runway !== runway || !Number.isFinite(clearedFt) ||
      !Number.isFinite(user?.ialt) || user.onGround !== false) return { reason:'procedure' };
  const at = progress(data.points, user, 5);
  if (at == null) return { reason:'geometry' };
  // Do not skip waypoints even when they have no known restriction. Only
  // a genuinely published/fixed point in this exact procedure is eligible.
  const next = data.points.find(p => p.at > at + 0.1 && p.ident !== 'TOD' && p.ident !== 'TOC');
  const star = procedureId(plan.star);
  if (!star || !next || !next.sidstar || procedureId(next.via) !== star ||
      !/^[A-Z0-9]{2,5}$/.test(next.ident)) return { reason:'procedure' };
  if (requested && requested !== next.ident) return { reason:'skipped-fix', ident:next.ident };
  if (data.points.filter(p => p.ident === next.ident).length !== 1) return { reason:'procedure' };
  const limit = data.restrictions.find(p => p.ident === next.ident && p.at === next.at);
  if (!limit) return { reason:'restriction' };
  if (Math.abs(user.ialt - clearedFt) > 800 || (limit.min != null && clearedFt < limit.min * 100) ||
      (limit.max != null && clearedFt > limit.max * 100)) return { reason:'restriction' };
  const d = geo.nm(user, next), bearing = geo.bearing(user, next), heading = user.track ?? user.hdg;
  if (!Number.isFinite(heading) || d < 5 || d > 30 || geo.angle(heading, bearing) > 40 ||
      geo.nm(user, plan.dest) < 30) return { reason:'geometry' };
  const route = [{...user,at:0},{...next,at:d}];
  const traffic = contacts.find(a => valid(a) && a.onGround !== true && Number.isFinite(a.alt) &&
    Math.abs(a.alt - clearedFt) < 2500 && progress(route, a, 5) != null);
  if (traffic) return { reason:'traffic', callsign: /^[A-Z0-9]{2,9}$/.test(traffic.callsign || '') ? traffic.callsign : null };
  return { fix:next, restriction:limit };
}

function holdReason(data, user, clearedFt, runwayMatches) {
  if (!data?.points?.length || !valid(user) || !Number.isFinite(user.ialt)) return { code:'unavailable' };
  const at = progress(data.points, user);
  if (at == null) return { code:'off-route' };
  if (Number.isFinite(clearedFt) && user.ialt > clearedFt + 600) return { code:'existing-clearance' };
  const active = runwayMatches && data.restrictions.find(p => p.at >= at - 0.5);
  if (active) return { code:'star', ident:active.ident };
  if (data.tod && at < data.tod.at - 3) return { code:'before-tod' };
  return { code:runwayMatches === false ? 'runway' : 'unavailable' };
}

function nextClearance(data, user, currentClearance, runwayMatches, elevation) {
  const at = progress(data.points, user, (data.haneda || data.sceneStar) && runwayMatches ? 4 : 20);
  if (at == null || !Number.isFinite(user.ialt)) return null;
  const ceiling = Math.min(user.ialt, currentClearance || user.ialt);
  const fix = runwayMatches ? data.restrictions.find(p => p.at >= at - 0.5) : null;
  if (fix) {
    const fl = data.sceneStar ? Math.max(fix.max ?? fix.min,...data.restrictions.filter(p=>p.at>=at-.5&&p.min!=null).map(p=>p.min)) : (fix.max ?? fix.min);
    if (fl * 100 >= ceiling - 99 || fix.max!=null&&fl>fix.max) return null;
    return { fl, at, distance: Math.max(0, fix.at - at), ident: fix.ident, published: true, min: fix.min, max: fix.max, exact: fix.exact, unit: fix.unit, ...(fix.source?{basis:fix.source}:{}) };
  }

  // Les paliers sous WEDGE sont gérés par le raccord ILS Z, pas par le navlog.
  if ((data.haneda || data.berlin) && runwayMatches) return null;

  // Les altitudes calculées du navlog peuvent guider le profil en route. Elles ne servent
  // pas à inventer une clairance d'approche ou une altitude minimale certifiée.
  const minimum = Math.max(8000, Math.ceil((elevation + 6000) / 1000) * 1000);
  for (const p of data.points) {
    if (p.at <= at + 1 || !descendFix(p) || !Number.isFinite(p.alt) || p.alt <= 0 ||
        (!runwayMatches && (p.sidstar || p.stage !== 'DES'))) continue;
    const ft = Math.max(minimum, Math.ceil(p.alt / 1000) * 1000);
    if (ft < ceiling - 99) return { fl: ft / 100, at, distance: p.at - at, ident: p.ident, published: false };
  }
  return null;
}

// MSFS uniquement : palier haut en route, même sans modèle de finale.
// Le T/D importé reste prioritaire ; sinon on estime la fenêtre de descente.
// Ne remplace jamais une STAR publiée, un guidage d'approche ou une MVA.
function enrouteFallback(data, user, currentClearance, airport, options = {}) {
  if (!data || !valid(airport) || !Number.isFinite(airport.alt) ||
      !Number.isFinite(user?.ialt) || user.onGround) return null;
  const at = progress(data.points, user, data.sceneStar && options.runwayMatches!==false ? 4 : 20);
  if (at == null) return null; // pas de descente estimée hors de la route connue
  // Lorsqu'une STAR compatible a encore une contrainte à venir, cette couche
  // ne la remplace pas, y compris si l'altitude en question est déjà autorisée.
  const active = data.restrictions.some(p => p.at >= at - 0.5);
  if (active && options.runwayMatches !== false) return null;
  const distance = geo.nm(user, airport);
  const ceiling = Math.min(user.ialt, currentClearance ?? user.ialt);
  const knownApproach = Number.isFinite(options.profileFt) && options.profileFt >= airport.alt;
  if (!Number.isFinite(distance) || distance < (knownApproach ? 20 : 15)) return null;
  const publishedFloor = knownApproach ? options.profileFt : 0;
  // Les terrains non documentés ne reçoivent qu'une descente haute. Le
  // plancher surélevé est un garde-fou de simulation, pas une MVA.
  const minimum = Math.max(10000, arrivalBuffer(airport.alt, 8000), publishedFloor,
    knownApproach ? 0 : 12000);
  if (data.tod) {
    if (at < data.tod.at - 3) return null;
  } else {
    const reference = knownApproach ? publishedFloor : airport.alt;
    if (distance > Math.max(0, (ceiling - reference) / 300) + 15) return null;
  }
  const ft = Math.max(minimum, Math.ceil((ceiling - 4000) / 1000) * 1000);
  if (ft >= ceiling - 999) return null;
  return { fl: ft / 100, at, distance, published: false, fallback: true, approachBridge: knownApproach,
    basis: data.tod ? 'tod-navlog' : 'distance' };
}

function descentDue(data, user, target, distanceToAirport, elevation) {
  const at = target?.at ?? progress(data.points, user);
  const planningWindow = target ? Math.max(0, (user.ialt - target.fl * 100) / 300) + 8 : Infinity;
  if (target?.fallback) return true; // enrouteFallback a déjà contrôlé sa fenêtre
  if (target?.published && target.distance <= planningWindow) return true;
  if (data.tod && at != null) return at >= data.tod.at - 3;
  if (target) return target.distance <= planningWindow;
  const distanceToGo = Math.max(0, (user.ialt - elevation) / 1000 * 3) + 15;
  return distanceToAirport <= distanceToGo;
}

module.exports = { profile, progress, nextClearance, descentDue, topOfDescent, minimumAhead, enrouteFallback, directCandidate, holdReason };

