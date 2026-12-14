'use strict';

const geo = require('./geo');
const RW = require('./runways');

// SIA LFBD IAC RWY 23 et 29 FNA ILS/LOC, cycle du 26 NOV 2026.
// 3 000 ft au début de la finale ; distance du FAF au seuil sur les deux cartes.
const profiles = { LFBD: { '23': { ft: 3000, fafNm: 8.8 }, '29': { ft: 3000, fafNm: 8.8 } } };
const ilsProfile = (icao, runway) => profiles[icao]?.[runway] || null;

function finalGeometry(runway, user) {
  const pos = RW.project(runway, user);
  return { ahead: -pos.along / geo.M_PER_NM, cross: Math.abs(pos.cross) / geo.M_PER_NM,
    heading: Number.isFinite(user.hdg) ? geo.angle(user.hdg, runway.hdg) : null };
}

// En simulation, la descente vers la finale est limitée au couloir avant le seuil.
// Garde le niveau autorisé pendant la STAR si une contrainte publiée est encore en cours.
function interceptAltitude(profile, geometry, user) {
  if (!profile || !Number.isFinite(user.ialt) || geometry.heading == null || geometry.heading > 95) return null;
  const { ahead, cross } = geometry;
  if (ahead < profile.fafNm + 2.5 || ahead > 36 || cross > 5) return null;
  const available = ahead - profile.fafNm;
  if (ahead <= 25 && (cross <= 1.25 || ahead >= profile.fafNm + 6) &&
      user.ialt - profile.ft <= Math.max(0, available - 1) * 350) return profile.ft;
  // Palier intermédiaire conservateur jusqu'au couloir d'interception. Cette valeur
  // organise le guidage du simulateur et ne représente pas une MVA opérationnelle.
  if (ahead >= 18 && user.ialt - 5000 <= Math.max(0, available - 4) * 350) return 5000;
  return null;
}

function readyForIls(profile, geometry, user) {
  const { ahead, cross, heading } = geometry;
  if (!Number.isFinite(ahead) || !Number.isFinite(cross) || ahead < 3 || ahead > 25 || cross >= 1.25 || heading != null && heading > 40) return false;
  if (!profile) return true;
  return heading != null && ahead >= profile.fafNm - 0.1 && Number.isFinite(user.ialt) &&
    user.ialt >= profile.ft - 250 && user.ialt <= profile.ft + 200;
}

module.exports = { ilsProfile, finalGeometry, interceptAltitude, readyForIls };
