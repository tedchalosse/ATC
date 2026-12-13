'use strict';

const geo = require('./geo');

// Retrouve la branche du plan la plus proche. Seule la partie en avant est consultée.
function nextCenter(user, fixes, destination, find, active) {
  const valid = p => Number.isFinite(p?.lat) && Number.isFinite(p?.lon);
  if (!valid(user)) return null;
  const route = [...fixes.filter(valid), ...(valid(destination) ? [destination] : [])];
  let nearest = null;
  for (let i = 1; i < route.length; i++) {
    const start = route[i - 1], end = route[i];
    const length = geo.nm(start, end);
    if (length < 0.1) continue;
    const distance = geo.nm(start, user);
    const offset = geo.angle(geo.bearing(start, end), geo.bearing(start,user));
    const along = Math.max(0, Math.min(length, distance * Math.cos(offset * Math.PI / 180)));
    const point = geo.along(start, end, along / length);
    const gap = geo.nm(point, user);
    if (!nearest || gap < nearest.gap) nearest = {i, point, gap};
  }
  if (!nearest || nearest.gap > 35) return null;
  let start = nearest.point;
  let budget = 600;
  for (const end of route.slice(nearest.i)) {
    const length = geo.nm(start,end);
    for (let d = 0; d < length && d <= budget; d += 5) {
      const p = {...geo.along(start,end,d/length), ialt:user.ialt};
      // L’approche prend le relais dans la zone terminale de l’arrivée.
      if (valid(destination) && geo.nm(p,destination) < 45) return null;
      const station = find(p);
      if (station.base && station.base !== active) return station;
    }
    budget -= length;
    if (budget <= 0) break;
    start = end;
  }
  return null;
}

module.exports = { nextCenter };
