'use strict';
const geo = require('./geo');
// En repoussage le cap du nez peut être opposé au déplacement.
function groundTrack(old, pos) {
  if (!old?.onGround || !pos.onGround || !(pos.gs > 0.5)) return undefined;
  const dt = (pos.at - old.at) / 1000;
  if (!(dt >= 0.25 && dt <= 3.5)) return undefined;
  const metres = geo.nm(old, pos) * geo.M_PER_NM;
  if (!(metres > 0.3 && metres < 3 + pos.gs * 1.1 * dt)) return undefined;
  return geo.bearing(old, pos);
}
module.exports = { groundTrack };
