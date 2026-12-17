'use strict';

const assert = require('node:assert/strict');
const { create } = require('../renderer/taxi-mini');

const sim = (gs, onGround = true, connected = true) => ({
  connected, user: { lat: 44.82, lon: -0.72, onGround, gs }
});
const show = create();
assert.equal(show(sim(0), 'gate'), false);
assert.equal(show(sim(5), 'push'), false);
assert.equal(show(sim(8), 'taxi'), true);
assert.equal(show(sim(0), 'holding'), true, 'conserver la carte au point d’attente');
assert.equal(show(sim(9), 'takeoff'), true, 'ne pas basculer sur la seule clairance');
assert.equal(show(sim(24), 'takeoff'), false, 'radar pendant la course, encore au sol');
assert.equal(show(sim(21), 'takeoff'), false, 'pas de clignotement');
assert.equal(show(sim(130, false), 'takeoff'), false);
assert.equal(show(sim(140, false), 'cruise'), false);
assert.equal(show(sim(95), 'landed'), false, 'pas de carte au toucher');
assert.equal(show(sim(12), 'parking'), true);
assert.equal(show(sim(0), 'parking'), true, 'conserver la carte lors d’une pause de roulage');
assert.equal(show(sim(0), 'done'), false);
assert.equal(show(sim(12, true, false), 'taxi'), false);
assert.equal(show(sim(36), 'taxi'), false, 'ne pas attendre la phase si la course a commencé');
assert.equal(show({ connected: true, user: { onGround: true } }, 'taxi'), false);
console.log('Vue Radio : bascule roulage, course au décollage et stationnement OK');
