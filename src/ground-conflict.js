'use strict';
const geo = require('./geo');

// Distance minimale prévue à court terme (mètres), en mouvement relatif.
function groundConflict(user, ai, now, horizon = 7) {
  if (!user?.onGround || !ai?.onGround || (ai.at != null && now - ai.at > 3500)) return false;
  if (![user.lat,user.lon,ai.lat,ai.lon].every(Number.isFinite)) return false;
  const d = geo.nm(user,ai) * geo.M_PER_NM;
  if (d < 32) return true;
  if (d > 600) return false;
  const parked = !(ai.gs > 0.5);
  if (parked && !(user.gs > 0.5)) return false;
  if (!parked && !Number.isFinite(ai.track ?? ai.hdg)) return false;
  if (user.gs > 0.5 && !Number.isFinite(user.track ?? user.hdg)) return false;
  const velocity = a => {
    const heading = (a.track ?? a.hdg ?? 0) * Math.PI / 180, speed = (a.gs || 0) * geo.M_PER_NM / 3600;
    return [speed * Math.sin(heading),speed * Math.cos(heading)];
  };
  const b = geo.bearing(user,ai) * Math.PI / 180;
  const [ax,ay] = velocity(ai), [ux,uy] = velocity(user);
  const age = Math.max(0, now - (ai.at ?? now)) / 1000;
  const x = d * Math.sin(b) + ax * age, y = d * Math.cos(b) + ay * age;
  const dx = ax-ux, dy = ay-uy, closing = -(x*dx+y*dy);
  if (closing <= 0) return !parked && d < 40 && dx*dx + dy*dy > 0.25;
  const t = Math.min(horizon, closing / (dx*dx + dy*dy));
  return Math.hypot(x+t*dx,y+t*dy) < (parked ? 36 : 60);
}

module.exports = { groundConflict };
