'use strict';
// Liaison avec GSX Pro par son « Remote Control Server » (WebSocket local, port 8744 par défaut,
// à activer dans GSX : Settings > Network). Sert à préparer à GSX le poste donné par le contrôleur.
// Protocole : { type: 'subscribe', channels } ; { type: 'command', id, verb, args } → { type: 'result', id, ok, error } ;
// l'état arrive en { type: 'snapshot', ... } puis { type: 'patch', path, value }.

const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// « B12 » → reconnaît « Gate B 12 », « B12 (Medium) », « Stand B-12 » mais pas « B120 » ni « AB12 »
function standRegex(stand) {
  const m = /^([A-Z]*)(\d+)([A-Z]?)$/.exec(String(stand).toUpperCase());
  if (!m) return new RegExp(`\\b${String(stand).replace(/[^A-Z0-9]/gi, '')}\\b`, 'i');
  const [, letters, num, suf] = m;
  return new RegExp(`(^|[^A-Z0-9])${letters ? letters + '\\s*-?\\s*' : ''}0*${num}${suf ? '\\s*' + suf : ''}(?![0-9])`, 'i');
}

class GsxRemote extends EventEmitter {
  constructor(log, opts) {
    super();
    this.log = log || (() => {});
    this.o = opts || {};
    this.state = {};
    this.pending = new Map();
    this.n = 0;
    this.connected = false;
  }

  port() {
    try {
      const ini = fs.readFileSync(path.join(process.env.APPDATA || '', 'Virtuali', 'CouatlAddons.ini'), 'utf8');
      const m = /remote_server_port\s*=\s*(\d+)/.exec(ini);
      if (m) return Number(m[1]);
    } catch (e) { /* GSX absent ou réglage par défaut */ }
    return 8744;
  }

  start() {
    this.stopped = false;
    this._connect();
  }
  stop() {
    this.stopped = true;
    clearTimeout(this._retry);
    if (this.ws) this._disconnect(this.ws, false);
  }

  _connect() {
    if (this.stopped || this.ws) return;
    clearTimeout(this._retry);
    const WS = this.o.WebSocket || globalThis.WebSocket;
    if (!WS) return;
    let ws;
    try { ws = new WS(`ws://127.0.0.1:${this.port()}/`); } catch (e) { return this._later(); }
    this.ws = ws; this.state = {};
    // Une tentative CONNECTING peut ne produire ni message ni fermeture lorsque
    // le serveur local redémarre. Libérer ce socket pour ne pas bloquer les essais.
    this._opening = setTimeout(() => {
      if (this.ws !== ws || this.connected) return;
      this.log('GSX : délai de connexion dépassé, nouvel essai');
      this._disconnect(ws);
    }, this.o.connectMs ?? 4000);
    ws.onopen = () => {
      if (this.ws !== ws || this.stopped) return;
      clearTimeout(this._opening);
      try { ws.send(JSON.stringify({ type: 'subscribe', channels: ['state', 'prompts', 'toasts'] })); }
      catch (e) { return this._disconnect(ws); }
      if (!this.connected) { this.connected = true; this.log('GSX relié (serveur de contrôle à distance)'); this.emit('status', true); }
    };
    ws.onmessage = (ev) => { if (this.ws !== ws) return; try { this._msg(JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data))); } catch (e) { /* message illisible */ } };
    ws.onclose = () => this._disconnect(ws, true, false);
    ws.onerror = () => this._disconnect(ws);
  }
  _disconnect(ws, retry = true, close = true) {
    if (this.ws !== ws) return;
    clearTimeout(this._opening);
    this.ws = null; this.state = {};
    if (this.connected) { this.connected = false; this.log('GSX non relié'); this.emit('status', false); }
    for (const [, p] of this.pending) p(null);
    this.pending.clear();
    if (close) { try { ws.close(); } catch (e) { /* déjà fermé */ } }
    if (retry && !this.ws) this._later();
  }
  _later() { clearTimeout(this._retry); if (!this.stopped) this._retry = setTimeout(() => this._connect(), this.o.retryMs ?? 3000); }

  _msg(m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'snapshot') { const s = Object.assign({}, m); delete s.type; this.state = s; return; }
    if (m.type === 'patch' && typeof m.path === 'string') {
      const k = m.path.replace(/^\//, '');
      if (m.value === null) delete this.state[k]; else this.state[k] = m.value;
      return;
    }
    if (m.type === 'result' && m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); p(m); }
  }

  cmd(verb, args, ms = 4000) {
    if (!this.ws || !this.connected) return Promise.resolve(null);
    const id = `${verb}.${++this.n}`;
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.pending.delete(id); resolve(null); }, ms);
      this.pending.set(id, (r) => { clearTimeout(t); resolve(r); });
      try { this.ws.send(JSON.stringify(args === undefined ? { type: 'command', id, verb } : { type: 'command', id, verb, args })); } catch (e) { clearTimeout(t); this.pending.delete(id); resolve(null); }
    });
  }

  menu() {
    const m = this.state.menu && typeof this.state.menu === 'object' ? this.state.menu : {};
    return { shown: this.state.menuShown === true, title: String(m.title || ''), header: String(m.header || ''), entries: Array.isArray(m.entries) ? m.entries.map(String) : [] };
  }
  async _waitMenu(pred, ms = 3000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const m = this.menu(); if (pred(m)) return m; await wait(150); }
    return null;
  }
  async _pick(i) { const r = await this.cmd('menu.pick', { index: i }, 1500); return !r || r.ok !== false; }

  // L'index GSX est dynamique. Ne jamais supposer que le départ est l'option 5.
  async requestPushback(valid) {
    const fail = why => ({ ok: false, why });
    if (this.pushBusy) return fail('demande déjà en cours');
    this.pushBusy = true;
    try {
      if (!valid()) return fail('avion non immobilisé au sol ou autorisation expirée');
      if (!this.connected) {
        if (!this.ws && !this.stopped) { clearTimeout(this._retry); this._connect(); }
        await this._waitMenu(() => this.connected || !valid(), 3000);
      }
      if (!this.connected) return fail('connexion indisponible. Vérifiez GSX > Settings > Network');
      const socket = this.ws;
      const active = () => valid() && this.connected && this.ws === socket;
      if (!active()) return fail('autorisation expirée');
      if (!this.menu().shown) {
        const reply = await this.cmd('menu.open', undefined, 2500);
        if (reply?.ok === false) return fail('ouverture du menu refusée');
      }
      const menu = await this._waitMenu(m => !active() || (m.shown && m.entries.length), 3000);
      if (!active() || !menu?.shown) return fail('menu GSX indisponible');
      const isRequest = label => {
        const s = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
          .replace(/^\s*\d+[.): -]+/, '').replace(/[-–—]/g,' ').replace(/\s+/g,' ').trim();
        return /^(?:(?:prepare for|request|start) push ?back(?: and (?:departure|start ?up))?|push ?back and departure|(?:preparer|demander|lancer) (?:le )?repoussage(?: et (?:le )?depart)?)[.!…]*$/.test(s);
      };
      const find = m => m.entries.map((s,i) => isRequest(s) ? i : -1).filter(i => i >= 0);
      const matches = find(menu);
      if (matches.length !== 1) return fail('choisissez le repoussage dans GSX (option absente ou ambiguë)');
      // Les mises à jour du menu et de sa visibilité peuvent arriver séparément.
      await wait(180);
      const live = this.menu(), indices = find(live), i = indices[0];
      if (!active() || !live.shown || indices.length !== 1 || live.entries[i] !== menu.entries[matches[0]] ||
          live.title !== menu.title || this.state.menu?.disabled?.[i]) return fail('option modifiée ou indisponible');
      const result = await this.cmd('menu.pick', { index: i }, 3500);
      if (!result) return fail('réponse non reçue. Vérifiez GSX avant toute autre action');
      if (result.ok !== true) return fail('demande refusée par GSX');
      return { ok: true };
    } finally { this.pushBusy = false; }
  }

  // Prépare le poste à GSX. Retour : { ok, how } ou { ok: false, why }
  async selectStand(stand) {
    if (!this.connected) return { ok: false, why: 'GSX non relié (active le serveur de contrôle à distance : GSX, Settings > Network)' };
    const re = standRegex(stand);
    // 1) commande directe de GSX
    const r = await this.cmd('gate.select', { gate: stand, force: false });
    if (r && r.ok) return { ok: true, how: 'commande directe' };
    this.log(`GSX : gate.select « ${stand} » refusé (${r ? JSON.stringify(r.error || r) : 'pas de réponse'}), essai par le menu`);
    // 2) par le menu : liste des postes, ou « recherche » d'un poste
    if (!this.menu().shown) { await this.cmd('menu.open'); await this._waitMenu((m) => m.shown && m.entries.length > 0); }
    const seen = [];
    for (let step = 0; step < 4; step++) {
      const m = this.menu();
      seen.push(`${m.title} [${m.entries.slice(0, 8).join(' | ')}]`);
      const hit = m.entries.findIndex((e) => re.test(e));
      if (hit >= 0) { await this._pick(hit); return { ok: true, how: 'menu (' + m.entries[hit] + ')' }; }
      const search = m.entries.findIndex((e) => /search/i.test(e) && /park|gate|position|stand/i.test(e));
      if (search >= 0) {
        await this._pick(search);
        await this._waitMenu((x) => this.state.search && this.state.search.active === true, 2000);
        await this.cmd('menu.search', { text: stand });
        const found = await this._waitMenu((x) => x.entries.some((e) => re.test(e)), 3000);
        if (found) { const i = found.entries.findIndex((e) => re.test(e)); await this._pick(i); return { ok: true, how: 'recherche (' + found.entries[i] + ')' }; }
        break;
      }
      const go = m.entries.findIndex((e) => /select (position|parking)|change parking|parking/i.test(e));
      if (go < 0) break;
      const before = m.title + m.entries.join('|');
      await this._pick(go);
      await this._waitMenu((x) => x.title + x.entries.join('|') !== before, 2500);
    }
    this.log('GSX : menus vus — ' + seen.join(' / '));
    return { ok: false, why: `poste ${stand} introuvable dans le menu de GSX` };
  }
}

function bindPushback(ctl, sim, gsx, settings, notify) {
  let lastData = 0;
  sim.on('user', () => { lastData = Date.now(); });
  sim.on('status', s => { if (!s.connected) lastData = 0; });
  ctl.on('pushApproved', async () => {
    if (!settings.gsxPushback) return;
    const plan = ctl.plan;
    const current = () => settings.gsxPushback && plan && ctl.plan === plan && ctl.phase === 'push';
    const valid = () => current() && sim.connected && Date.now() - lastData < 5000 &&
      sim.user?.onGround === true && Number.isFinite(sim.user.gs) && Math.abs(sim.user.gs) < 1;
    notify('Demande de repoussage en cours…');
    try {
      const r = await gsx.requestPushback(valid);
      if (current()) notify(r.ok ? 'Demande acceptée. Suivez les consignes de GSX pour la direction et le frein.' : r.why);
    } catch (e) { if (current()) notify('Connexion interrompue. Vérifiez le menu GSX.'); }
  });
}
module.exports = { GsxRemote, standRegex, bindPushback };
