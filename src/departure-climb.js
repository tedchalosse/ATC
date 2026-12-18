'use strict';

// Départs simulés. Le niveau vient de la colonne initiale publiée, jamais
// d'une altitude à un waypoint, de la transition, ni du profil calculé SimBrief.
const SIA = 'https://www.sia.aviation-civile.gouv.fr/media/dvd/eAIP_26_NOV_2026/FRANCE/AIRAC-2026-11-26/html/eAIP/Cartes';
const NATS = 'https://www.aurora.nats.co.uk/htmlAIP/Publications/2026-10-01-AIRAC/graphics/';
// SIA LFPG RNAV INSTR, [doublet, SID, niveau réacteurs, niveau turbopropulseurs, planche].
// 3000/5000 = altitude AMSL ; 90/100/120 = niveau de vol ; null = non documenté.
const CDG = [
  ["08","OPALE6H",100,5000,"01"],
  ["08","ATREX6H",100,5000,"01"],
  ["08","NURMO6H",100,5000,"01"],
  ["08","OPALE6L",100,5000,"01"],
  ["08","ATREX6L",100,5000,"01"],
  ["08","NURMO6L",100,5000,"02"],
  ["08","DIKOL6H",100,5000,"02"],
  ["08","RANUX6H",100,5000,"02"],
  ["08","LANVI6H",100,null,"02"],
  ["08","BAXIR6H",100,5000,"02"],
  ["08","BUBLI6H",100,5000,"02"],
  ["08","DIKOL6L",100,5000,"02"],
  ["08","RANUX6L",100,5000,"02"],
  ["08","LANVI6L",100,null,"02"],
  ["08","BAXIR6L",100,5000,"03"],
  ["08","BUBLI6L",100,5000,"03"],
  ["08","AGOPA6H",120,null,"03"],
  ["08","ERIXU6H",120,null,"03"],
  ["08","LATRA6H",120,null,"03"],
  ["08","OKASI6H",120,null,"03"],
  ["08","PILUL6H",120,null,"03"],
  ["08","AGOPA6L",120,null,"03"],
  ["08","ERIXU6L",120,null,"04"],
  ["08","LATRA6L",120,null,"04"],
  ["08","OKASI6L",120,null,"04"],
  ["08","PILUL6L",120,null,"04"],
  ["08","OLZOM6H",3000,3000,"04"],
  ["08","MONOT6H",3000,3000,"04"],
  ["08","DORDI6H",3000,3000,"04"],
  ["08","OLZOM6L",3000,3000,"04"],
  ["08","MONOT6L",3000,3000,"04"],
  ["08","DORDI6L",3000,3000,"05"],
  ["08","LGL6H",100,5000,"05"],
  ["08","ELCOB6H",100,5000,"05"],
  ["08","LGL6L",100,5000,"05"],
  ["08","ELCOB6L",100,5000,"05"],
  ["09","OPALE6G",100,5000,"06"],
  ["09","ATREX6G",100,5000,"06"],
  ["09","NURMO6G",100,5000,"06"],
  ["09","OPALE6K",100,5000,"06"],
  ["09","ATREX6K",100,5000,"06"],
  ["09","NURMO6K",100,5000,"07"],
  ["09","DIKOL6G",100,5000,"07"],
  ["09","RANUX6G",100,5000,"07"],
  ["09","LANVI6G",100,null,"07"],
  ["09","BAXIR6G",100,5000,"07"],
  ["09","BUBLI6G",100,5000,"07"],
  ["09","DIKOL6K",100,5000,"07"],
  ["09","RANUX6K",100,5000,"07"],
  ["09","LANVI6K",100,null,"07"],
  ["09","BAXIR6K",100,5000,"08"],
  ["09","BUBLI6K",100,5000,"08"],
  ["09","AGOPA6G",120,null,"08"],
  ["09","ERIXU6G",120,null,"08"],
  ["09","LATRA6G",120,null,"08"],
  ["09","OKASI6G",120,null,"08"],
  ["09","PILUL6G",120,null,"08"],
  ["09","AGOPA6K",120,null,"08"],
  ["09","ERIXU6K",120,null,"09"],
  ["09","LATRA6K",120,null,"09"],
  ["09","OKASI6K",120,null,"09"],
  ["09","PILUL6K",120,null,"09"],
  ["09","OLZOM6G",3000,3000,"09"],
  ["09","MONOT6G",3000,3000,"09"],
  ["09","DORDI6G",3000,3000,"09"],
  ["09","OLZOM6K",3000,3000,"09"],
  ["09","MONOT6K",3000,3000,"10"],
  ["09","DORDI6K",3000,3000,"10"],
  ["09","LGL6G",100,5000,"10"],
  ["09","ELCOB6G",100,5000,"10"],
  ["09","LGL6K",100,5000,"10"],
  ["09","ELCOB6K",100,5000,"10"],
  ["26","OPALE7B",100,5000,"01"],
  ["26","ATREX7B",100,5000,"01"],
  ["26","NURMO7B",100,5000,"01"],
  ["26","OPALE7E",100,5000,"01"],
  ["26","ATREX7E",100,5000,"01"],
  ["26","NURMO7E",100,5000,"01"],
  ["26","DIKOL7B",100,90,"02"],
  ["26","RANUX7B",100,90,"02"],
  ["26","LANVI7B",100,null,"02"],
  ["26","BAXIR7B",100,90,"02"],
  ["26","BUBLI7B",100,90,"02"],
  ["26","DIKOL7E",100,90,"02"],
  ["26","RANUX7E",100,90,"02"],
  ["26","LANVI7E",100,null,"02"],
  ["26","BAXIR7E",100,90,"02"],
  ["26","BUBLI7E",100,90,"03"],
  ["26","AGOPA7B",120,null,"03"],
  ["26","ERIXU7B",120,null,"03"],
  ["26","LATRA7B",120,null,"03"],
  ["26","OKASI7B",120,null,"03"],
  ["26","PILUL7B",120,null,"03"],
  ["26","AGOPA7E",120,null,"03"],
  ["26","ERIXU7E",120,null,"03"],
  ["26","LATRA7E",120,null,"03"],
  ["26","OKASI7E",120,null,"04"],
  ["26","PILUL7E",120,null,"04"],
  ["26","OLZOM7B",3000,3000,"04"],
  ["26","MONOT7B",3000,3000,"04"],
  ["26","DORDI7B",3000,3000,"04"],
  ["26","OLZOM7E",3000,3000,"04"],
  ["26","MONOT7E",3000,3000,"04"],
  ["26","DORDI7E",3000,3000,"04"],
  ["26","LGL7B",100,5000,"04"],
  ["26","ELCOB7B",100,5000,"04"],
  ["26","LGL7E",100,5000,"04"],
  ["26","ELCOB7E",100,5000,"04"],
  ["27","OPALE7A",100,5000,"05"],
  ["27","ATREX7A",100,5000,"05"],
  ["27","NURMO7A",100,5000,"05"],
  ["27","OPALE7D",100,5000,"05"],
  ["27","ATREX7D",100,5000,"06"],
  ["27","NURMO7D",100,5000,"06"],
  ["27","DIKOL7A",100,5000,"06"],
  ["27","RANUX7A",100,5000,"06"],
  ["27","LANVI7A",100,null,"06"],
  ["27","BAXIR7A",100,5000,"06"],
  ["27","BUBLI7A",100,5000,"07"],
  ["27","DIKOL7D",100,5000,"07"],
  ["27","RANUX7D",100,5000,"07"],
  ["27","LANVI7D",100,null,"07"],
  ["27","BAXIR7D",100,5000,"07"],
  ["27","BUBLI7D",100,5000,"07"],
  ["27","AGOPA7A",120,null,"08"],
  ["27","ERIXU7A",120,null,"08"],
  ["27","LATRA7A",120,null,"08"],
  ["27","OKASI7A",120,null,"08"],
  ["27","PILUL7A",120,null,"08"],
  ["27","AGOPA7D",120,null,"08"],
  ["27","ERIXU7D",120,null,"08"],
  ["27","LATRA7D",120,null,"08"],
  ["27","OKASI7D",120,null,"09"],
  ["27","PILUL7D",120,null,"09"],
  ["27","AGOPA7Z",120,null,"09"],
  ["27","ERIXU7Z",120,null,"09"],
  ["27","LATRA7Z",120,null,"09"],
  ["27","OKASI7Z",120,null,"09"],
  ["27","PILUL7Z",120,null,"09"],
  ["27","OLZOM7A",3000,3000,"10"],
  ["27","MONOT7A",3000,3000,"10"],
  ["27","DORDI7A",3000,3000,"10"],
  ["27","OLZOM7D",3000,3000,"10"],
  ["27","MONOT7D",3000,3000,"10"],
  ["27","DORDI7D",3000,3000,"10"],
  ["27","OLZOM7Z",3000,3000,"10"],
  ["27","MONOT7Z",3000,3000,"10"],
  ["27","DORDI7Z",3000,3000,"11"],
  ["27","LGL7A",100,5000,"11"],
  ["27","ELCOB7A",100,5000,"11"],
  ["27","LGL7D",100,5000,"11"],
  ["27","ELCOB7D",100,5000,"11"],
  ["27","LGL7Z",100,5000,"11"],
  ["27","ELCOB7Z",100,5000,"11"],
];
const byCdg = new Map(CDG.map(row => [row[0] + ':' + row[1], row]));
const BORDEAUX = new Map([['05','6Q'], ['23','6P'], ['29','6R']]);
const BDX_SID = new Set(['ROYAN','CNA','OBLOC','VAVIX']);
const MANCHESTER = new Map([
  ['23L:SANB1Y','https://nats-uk.ead-it.com/cms-nats/opencms/en/Publications/AIP/Current-AIRAC/graphics/373810.pdf'],
  ['23R:SANB1R','https://nats-uk.ead-it.com/cms-nats/opencms/en/Publications/AIP/Current-AIRAC/graphics/373810.pdf'],
  ['23L:LISTO2Y',NATS + '508857.pdf'],
  ['23R:LISTO2R',NATS + '508857.pdf'],
]);
const TURBOPROP = new Set(['AT43','AT45','AT46','AT72','AT75','AT76','DH8A','DH8B','DH8C','DH8D','E120','SB20','SF34','F50','B190','JS31','JS32','JS41','SW4','C208','C408','PC12','BE9L','BE20','B350','TBM7','TBM8','TBM9']);
function jet(code) {
  return /^(?:A2(?:0N|1N|[0-3]0)|A3(?:[0-8][0-9N]|5[KN])|B7[0-8][0-9LXW]|B3[789X]M|BCS[13]|E(?:13[5-9]|14[0-9]|17[0-9]|19[0-9]|290|295)|CRJ[1279X]|MD[18][0-9]|F[17]00|RJ[178]|SU95|PC24)$/.test(code);
}
function published(value, reference) {
  return value >= 1000 ? {kind:'alt',ft:value,source:'published',reference} : {kind:'fl',fl:value,source:'published',reference};
}
function publishedInitialClimb({icao, rwy, sid, aircraft} = {}) {
  const code = String(aircraft || '').trim().toUpperCase();
  if (icao === 'LFPG') {
    if (!/^(08|09|26|27)[LR]$/.test(rwy || '')) return null;
    const pair = rwy.slice(0,2);
    const row = byCdg.get(pair + ':' + sid);
    if (!row) return null;
    const level = row[2] === row[3] ? row[2] : jet(code) ? row[2] : TURBOPROP.has(code) ? row[3] : null;
    if (level == null) return null;
    const side = pair === '08' || pair === '09' ? '08L-08R-09L-09R' : '26L-26R-27L-27R';
    return published(level, SIA + '/LFPG/AD_2_LFPG_SID_RWY' + side + '_RNAV_INSTR_' + row[4] + '.pdf');
  }
  if (icao === 'LFBD') {
    const suffix = BORDEAUX.get(rwy);
    if (!suffix || typeof sid !== 'string' || !sid.endsWith(suffix) || !BDX_SID.has(sid.slice(0,-2))) return null;
    return published(70, SIA + '/LFBD/AD_2_LFBD_SID_RWY' + rwy + '_RNAV_INSTR_01.pdf');
  }
  if (icao === 'EGCC') {
    const reference = MANCHESTER.get(rwy + ':' + sid);
    if (!reference || (sid.startsWith('SANB') && !jet(code))) return null;
    return published(5000, reference);
  }
  return null;
}
module.exports = {publishedInitialClimb};
