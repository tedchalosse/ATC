'use strict';
// Expériences bornées à ces pistes, seulement lorsque la scène chargée expose l’ILS.
const nativeRunways = {LFPG:'27R', LFBO:'32R'};
function supportsNativeRunway(airport,end) {
  return typeof airport?.icao === 'string' && typeof end?.name === 'string' &&
    Object.hasOwn(nativeRunways,airport.icao) && end.name===nativeRunways[airport.icao] &&
    airport.ilsRunways?.includes(end.name)===true;
}
module.exports = {supportsNativeRunway};
