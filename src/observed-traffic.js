'use strict';
// Garde-fou commun au radar, à la liste et au contrôleur : aucune source fictive ; historique observé uniquement sur option.
function observedTraffic(enabled, ...groups) {
  if (!enabled) return [];
  return groups.flatMap(group => (group || []).filter(contact =>
    contact?.source === 'adsb' || contact?.source === 'adsb-terminal' || contact?.source === 'adsb-ground' || (contact?.source === 'adsb-history' && contact.historical===true)));
}
module.exports = { observedTraffic };
