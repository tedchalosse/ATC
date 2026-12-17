'use strict';

(function(root) {
  function create() {
    let course = false;
    return function(sim, phase) {
      const u = sim?.user;
      if (!sim?.connected || !u?.onGround || !Number.isFinite(u.lat) ||
          !Number.isFinite(u.lon) || !Number.isFinite(u.gs)) {
        course = false;
        return false;
      }
      if (!['taxi', 'holding', 'takeoff'].includes(phase)) {
        course = false;
        return phase === 'parking';
      }
      // La clairance « décollage » peut arriver à l'arrêt, avant l'alignement.
      // La vitesse confirme la course et le verrou évite un retour du plan
      // en cas de variation de vitesse pendant cette même phase.
      if (u.gs >= (phase === 'takeoff' ? 22 : 35)) course = true;
      return !course;
    };
  }
  if (typeof module !== 'undefined') module.exports = { create };
  else root.TaxiMini = { create };
})(globalThis);
