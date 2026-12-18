'use strict';
// A known commercial IATA prefix is useful for equality, not for resolving
// unrelated operating callsigns or stripping arbitrary suffixes.
const prefixes = {TOM:'BY',AFR:'AF',BAW:'BA',EXS:'LS',EZY:'U2'};
const operating = new Map(Object.entries(prefixes).map(([icao,iata])=>[iata,icao]));
function flightKey(raw) {
  const clean=String(raw || '').toUpperCase().replace(/\s+/g,'');
  const iata=/^([A-Z0-9]{2})(\d{1,4}[A-Z]{0,2})$/.exec(clean);
  return iata && operating.has(iata[1]) ? operating.get(iata[1])+iata[2] : clean;
}
function claimForms(raw) {
  const key=flightKey(raw), prefix=prefixes[key.slice(0,3)];
  return prefix && /^\d{1,4}[A-Z]{0,2}$/.test(key.slice(3)) ? [key,prefix+key.slice(3)] : [key];
}
module.exports={flightKey,claimForms};
