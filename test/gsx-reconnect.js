'use strict';
const assert = require('node:assert/strict');
const { GsxRemote } = require('../src/gsx');

class Socket {
  constructor(url) { this.url = url; this.sent = []; Socket.opened.push(this); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; } // Un socket bloqué peut ne pas signaler sa fermeture.
}
Socket.opened = [];
const rt = new GsxRemote(null, { WebSocket: Socket, connectMs: 65, retryMs: 20 });
const events = [];
rt.on('status', status => events.push(status));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(assertion) {
  const end = Date.now() + 1500;
  while (!assertion() && Date.now() < end) await wait(2);
  assert.ok(assertion(), 'délai de reconnexion dépassé');
}
(async () => {
  rt.start();
  rt.start();
  assert.equal(Socket.opened.length, 1, 'un seul socket en cours');
  const stalled = Socket.opened[0];
  await until(() => Socket.opened.length === 2);
  assert.equal(stalled.closed, true);
  stalled.onopen();
  stalled.onclose();
  assert.equal(rt.connected, false);
  assert.equal(stalled.sent.length, 0, 'un socket expiré ne peut plus souscrire');
  const connected = Socket.opened[1];
  connected.onopen();
  assert.equal(rt.connected, true);
  assert.equal(connected.sent[0].type, 'subscribe');
  const cmd = rt.cmd('menu.open');
  connected.onerror();
  assert.equal(await cmd, null, 'les commandes en cours se terminent à la perte de connexion');
  await until(() => Socket.opened.length === 3);
  Socket.opened[2].onopen();
  assert.deepEqual(events, [true, false, true]);
  rt.stop();
  await wait(90);
  assert.equal(rt.connected, false);
  assert.equal(Socket.opened.length, 3, 'aucune tentative après stop');
})().catch(err => { process.exitCode = 1; console.error(err); }).finally(() => rt.stop());
