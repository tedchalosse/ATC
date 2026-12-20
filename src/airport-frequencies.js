'use strict';
// Catalogue ouvert arrêté au 20/12/2026, jamais utilisé pour l'aviation réelle.
// Chaque entrée est un ICAO exact à 4 lettres et un unique canal VHF par service.
// Si plusieurs canaux existent pour un même service, aucun n'est retenu en secours.
const data = require('./data/airport-frequencies-ourairports.json');
const roles = ['clearance','ground','tower','departure','approach','atis'];
function valid(f) {
  return f && typeof f.mhz === 'number' && Number.isFinite(f.mhz) && f.mhz >= 118 && f.mhz <= 136.995;
}
function enrichAirportFrequencies(airport) {
  if (!airport) return airport;
  const original = Array.isArray(airport.freqs) ? airport.freqs.filter(valid) : [];
  const found = /^[A-Z]{4}$/.test(airport.icao || '') && Object.hasOwn(data.airports,airport.icao) ? data.airports[airport.icao] : null;
  const merged = original.slice();
  for (const role of roles) {
    // Même type d'abord. Une approche/départ commune ou une tour qui assure le sol
    // dans la scène a priorité sur une fréquence secondaire non vérifiée.
    const equivalent = {clearance:['clearance','ground','tower'],ground:['ground','tower'],departure:['departure','approach'],approach:['approach','departure'],tower:['tower','ctaf','unicom'],atis:['atis']}[role];
    if (original.some(f=>equivalent.includes(f.type))) continue;
    const mhz=found?.[role];
    if (valid({mhz})) merged.push({type:role,mhz,name:'',source:'ourairports'});
  }
  airport.freqs=merged;
  return airport;
}
function auditAirportFrequencies(airport) {
  const freqs = airport.freqs || [];
  const nb = freqs.filter(f=>f.source==='ourairports').length;
  const absent = roles.filter(role=>!freqs.some(f=>f.type===role));
  return (freqs.length-nb)+' fréquences MSFS, '+nb+' de secours OurAirports ; services sans canal dédié : '+(absent.join(', ')||'aucun');
}
module.exports={enrichAirportFrequencies,auditAirportFrequencies};
