'use strict';
const { randomUUID } = require('node:crypto');

// Un seul ordre actif, rattaché à l'objet OFP et à la clairance exacte.
class ClearanceAudio {
  constructor(ctl, { now = Date.now, id = randomUUID } = {}) {
    this.ctl = ctl;
    this.now = now;
    this.id = id;
    this.tx = null;
  }

  begin() {
    this.tx = {
      plan: this.ctl.plan, clearance: this.ctl.clearancePlan,
      id: this.id(), at: this.now(), status: 'pending', mode: null, delivery: null,
      depQnh: this.ctl.weather('dep')?.qnh ?? null,
      clearedFt: this.ctl.clearedFt
    };
    return this.tx.id;
  }

  active(id) {
    const t = this.tx;
    return !!(t?.plan && t.clearance && (id == null || t.id === id) &&
      t.plan === this.ctl.plan && t.clearance === this.ctl.clearancePlan);
  }

  deliver(id, mode) {
    if (!this.active(id) || this.tx.status !== 'pending' || !['audio','text'].includes(mode)) return false;
    this.tx.delivery = mode;
    return true;
  }

  finish(id, outcome) {
    if (typeof id !== 'string' || !this.active(id) || this.tx.status !== 'pending') return false;
    if (outcome !== 'failed' && (!this.tx.delivery || outcome !== this.tx.delivery)) return false;
    this.tx.status = outcome === 'failed' ? 'failed' : 'complete';
    this.tx.mode = outcome === 'failed' ? null : outcome;
    return true;
  }

  abortPending() {
    if (this.active() && this.tx.status === 'pending') this.finish(this.tx.id, 'failed');
  }

  view() {
    if (!this.active()) return null;
    const {id, at, status, mode, depQnh, clearedFt} = this.tx;
    return {id, at, status, mode, depQnh, clearedFt};
  }
}
module.exports = { ClearanceAudio };
