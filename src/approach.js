'use strict';

const geo = require('./geo');
const RW = require('./runways');
const navApproach=require('./approach-navdata');
const lille=require('./lille-initial');

// SIA LFBD IAC RWY 23 et 29 FNA ILS/LOC, cycle du 26 NOV 2026.
// 3 000 ft au début de la finale ; distance du FAF au seuil sur les deux cartes.
const profiles = {
  LFBD: { '23': { ft: 3000, fafNm: 8.8 }, '29': { ft: 3000, fafNm: 8.8 } },
  // SIA, AD 2 LFPG IAC RWY27R FNA ILS CAT123 LOC, carte AMDT 10/26.
  // https://www.sia.aviation-civile.gouv.fr/media/dvd/eAIP_26_NOV_2026/FRANCE/AIRAC-2026-11-26/html/eAIP/Cartes/LFPG/AD_2_LFPG_IAC_RWY27R_FNA_ILS_CAT123_LOC.pdf
  // IG27R est l'IF à 16,7 NM du seuil, à 5 000 ft QNH. Ce n'est pas le FAF LOC.
  LFPG: {
    '27R': { ft: 5000, ifNm: 16.7 },
    // SIA, AD 2 LFPG IAC RWY26L FNA ILS CAT123 LOC, carte AMDT 10/26.
    // https://www.sia.aviation-civile.gouv.fr/media/dvd/eAIP_26_NOV_2026/FRANCE/AIRAC-2026-11-26/html/eAIP/Cartes/LFPG/AD_2_LFPG_IAC_RWY26L_FNA_ILS_CAT123_LOC.pdf
    // IG26L : 4 000 ft QNH, 14,0 NM du seuil (13,2 DME DSU).
    '26L': { ft: 4000, ifNm: 14.0 }
  },
  // SIA LFBO FNA ILS Z LOC Z, eAIP 26 NOV 2026 : IO32R à 11,3 NM
  // du seuil (11,5 DME TD), 3 000 ft QNH. Ne pas confondre avec le FAP.
  LFBO: { '32R': { ft: 3000, ifNm: 11.3, variant: 'Z' } },
  // DFS AD2 EDDB ILS Z 24R, 03 OCT 2024: UBURU 4 000 ft, 11.9 NM threshold.
  // https://lubb.berlin-brandenburg.de/wp-content/uploads/Anlage-5-DFS-Vorstellung-PBN-Umstellung.pdf#page=31
  EDDB: { '24R': { ft: 4000, ifNm: 11.9, variant: 'Z' } }
};
const referenceNm = profile => profile.ifNm ?? profile.fafNm;
function ilsProfile(icao, runway, airport, plannedApproach) {
  if(icao==='LFQQ'&&runway==='26')return lille.profile(airport,runway,plannedApproach)||navApproach.profile(airport,runway,plannedApproach);
  const known=profiles[icao]?.[runway];
  if(icao==='EDDB'&&known) {
    const variant=navApproach.plannedVariant(plannedApproach,runway);
    if(variant===undefined||variant==='Z')return known;
    return navApproach.profile(airport,runway,plannedApproach);
  }
  return known || navApproach.profile(airport,runway,plannedApproach);
}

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
  const ref = referenceNm(profile);
  if(profile.source==='SIA-LFQQ-12/26'){
    if(ahead<ref+2.5||ahead>25||cross>1.25||geometry.heading>60)return null;
    return user.ialt-profile.ft<=(ahead-ref-1)*350?profile.ft:null;
  }
  if (profile.source==='MSFS-navdata') {
    // No invented intermediate level, and no descent outside the straight
    // corridor for a profile without independently documented STAR minima.
    if(ahead<ref+2.5||ahead>45||cross>1.25||geometry.heading>40)return null;
    return user.ialt-profile.ft<=(ahead-ref-1)*350?profile.ft:null;
  }
  if (profile.ifNm != null) {
    // L'IF impose un palier avant la finale. Le couloir et la pente de planification
    // sont uniquement des garde-fous du simulateur, pas une MVA publiée.
    if (ahead < ref + 2.5 || ahead > 45 || cross > 5) return null;
    return user.ialt - profile.ft <= (ahead - ref - 1) * 350 ? profile.ft : null;
  }
  if (ahead < ref + 2.5 || ahead > 36 || cross > 5) return null;
  const available = ahead - ref;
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
  if(profile.source==='SIA-LFQQ-12/26'){
    // Both charts share the same 2000-ft FAF. A late join after the IF
    // remains possible only on the confirmed final, before the FAF.
    const inside=profile.ifNm!=null&&ahead<profile.ifNm;
    const min=profile.fafNm+.5;
    return ahead>=min&&heading!=null&&heading<=(inside?25:40)&&cross<(inside ? .5 : 1.25)&&
      Number.isFinite(user.ialt)&&user.ialt>=profile.ft-250&&user.ialt<=profile.ft+200;
  }
  return heading != null && ahead >= referenceNm(profile) - 0.1 && Number.isFinite(user.ialt) &&
    user.ialt >= profile.ft - 250 && user.ialt <= profile.ft + 200;
}

// Distances de préparation pour la simulation, pas une trajectoire ou un cap.
// On ne propose un retour sur l'axe que dans le corridor documenté des IF 27R et 26L.
function extensionOffer(icao, runway, profile, geometry, user) {
  const cdg=icao==='LFPG'&&['27R','26L'].includes(runway), scene=['MSFS-navdata','SIA-LFQQ-12/26'].includes(profile?.source);
  const ref=profile&&referenceNm(profile);
  if ((!cdg&&!scene) || !Number.isFinite(ref) ||
      !Number.isFinite(user.ialt) || user.ialt <= profile.ft + 200 ||
      ![geometry.ahead,geometry.cross,geometry.heading].every(Number.isFinite) ||
      geometry.ahead < (scene?3:8) || geometry.ahead > 25 || geometry.cross >= (scene?1.25:5) || geometry.heading > (scene?40:60)) return null;
  const minRejoin = Math.ceil(ref + Math.max(2.5, (user.ialt - profile.ft) / 350 + 1));
  // Verified MSFS approach: planning distance only, never a vector/altitude/clearance.
  const maxRejoin=scene||runway==='26L'?45:25;
  return minRejoin > geometry.ahead && minRejoin <= maxRejoin ? { minRejoin } : null;
}

module.exports = { ilsProfile, finalGeometry, interceptAltitude, readyForIls, referenceNm, extensionOffer };

