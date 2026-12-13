'use strict';
// ATC Les Ailes Tricolores : contrôle aérien et trafic pour Microsoft Flight Simulator 2024.
// Il suit votre vol SimBrief de la porte à la porte, vous parle avec des voix de qualité (Azure),
// comprend vos réponses (clavier ou voix), crée le trafic (avions LAT + autres compagnies, modèles FSLTL)
// et range tout le monde sur les pistes.
const { app, BrowserWindow, ipcMain, dialog, shell, session } = require('electron');
const fs = require('fs');
const path = require('path');
const geo = require('./geo');
const schedule = require('./schedule');
const fsltl = require('./fsltl');
const plan = require('./plan');
const simbrief = require('./simbrief');
const { Sim } = require('./sim');
const { Engine } = require('./engine');
const { Sky } = require('./sky');
const { OpenSky } = require('./opensky');
const { Company } = require('./company');
const { Controller } = require('./controller');
const { Voice, voiceFor } = require('./voice');
const { Metar } = require('./metar');
const { Liaison } = require('./liaison');
const { GsxRemote, bindPushback } = require('./gsx');
const AIRLINES = require('./data/compagnies.json');

const dataDir = () => app.getPath('userData');
const DEFAULTS = {
  simbriefUser: '', azureKey: '', azureRegion: 'francecentral', lang: 'auto', closed: '', hearOthers: true, radioEffect: true, myVoice: true, copilotMode: false, lowMemory: false, gsxStand: true, gsxPushback: true, testChannel: /-/.test(require('../package.json').version),
  ptt: { kind: 'key', code: 'Space', pad: -1, button: -1 },
  traffic: true, liveSky: true, maxLive: 8, radiusNm: 80, maxAi: 25, density: 70, others: true, skipBooked: true, stuckMin: 10,
  community: '', openskyId: '', openskySecret: '', extraAirports: '', latTitles: { A320: '', B77W: '' }
};
let settings = JSON.parse(JSON.stringify(DEFAULTS));
const settingsFile = () => path.join(dataDir(), 'reglages.json');

// Économie de mémoire : sans accélération graphique, Windows n'a pas de processus « GPU » en plus.
// Lu au tout début (avant l'ouverture de la fenêtre) ; un changement s'applique au prochain lancement.
try {
  const early = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  if (early.lowMemory === true) app.disableHardwareAcceleration();
} catch (e) { /* pas encore de réglages */ }
function loadSettings() {
  try { settings = Object.assign(JSON.parse(JSON.stringify(DEFAULTS)), JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))); } catch (e) { /* valeurs par défaut */ }
  settings.latTitles = Object.assign({ A320: '', B77W: '' }, settings.latTitles || {});
  settings.ptt = Object.assign({}, DEFAULTS.ptt, settings.ptt || {});
}
function saveSettings() { fs.mkdirSync(dataDir(), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); }

let win = null;
let pushStatus = '';
let sim, engine, sky, opensky, company, ctl, voice, liaison, gsx;
const metar = new Metar();
let models = new fsltl.Models([]);
let fsltlInfo = { found: false, files: [] };
let program = { list: schedule.BUNDLED.flights, source: 'intégré', at: 0 };
const others = new Map();
let othersErr = '';
let planErr = '';
let lastTraffic = [];
const logLines = [];
// Journal : 200 dernières lignes à l'écran, et tout dans un fichier par jour (Réglages › Ouvrir le journal)
const logFile = () => path.join(dataDir(), 'journaux', `atc-${new Date().toISOString().slice(0, 10)}.log`);
const log = (s) => {
  logLines.push(new Date().toISOString().slice(11, 19) + ' ' + s); if (logLines.length > 200) logLines.shift();
  try { fs.mkdirSync(path.dirname(logFile()), { recursive: true }); fs.appendFileSync(logFile(), new Date().toISOString() + ' ' + s + '\n'); } catch (e) { /* journal impossible */ }
};
const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };

// ---------- trafic (repris de Trafic LAT) ----------
function loadModels() {
  if (!settings.community) settings.community = fsltl.guessCommunity();
  const r = settings.community ? fsltl.loadFromCommunity(settings.community) : { found: false, files: [], models: new fsltl.Models([]) };
  models = r.models; fsltlInfo = { found: r.found, files: r.files };
  if (engine) engine.models = models;
  log(r.found ? 'FSLTL trouvé : ' + models.count.liveries + ' livrées' : 'FSLTL introuvable dans le dossier Community');
}
async function refreshProgram() {
  const r = await company.program();
  program = r.ok ? { list: r.list, source: 'serveur', at: Date.now() } : Object.assign({}, program, { at: Date.now() });
}
function airportsToFill(user) {
  const extra = String(settings.extraAirports || '').toUpperCase().split(/[\s,;]+/).filter((s) => /^[A-Z0-9]{4}$/.test(s));
  const p = ctl && ctl.plan ? [ctl.plan.origin.icao, ctl.plan.dest.icao] : [];
  const near = Object.entries(schedule.BUNDLED.airports).map(([icao, a]) => ({ icao, d: geo.nm(user, a) }))
    .filter((x) => x.d <= Math.max(settings.radiusNm, 40)).sort((a, b) => a.d - b.d).slice(0, 2).map((x) => x.icao);
  return [...new Set(p.concat(near, extra))].filter(Boolean).slice(0, 6);
}
const loading = new Set();
function loadOthers(user, simNow) {
  if (!settings.others || !opensky.configured) return;
  const day = new Date(schedule.dayStart(simNow)).toISOString().slice(0, 10);
  for (const icao of airportsToFill(user)) {
    const key = icao + '-' + day;
    if (others.has(key) || loading.has(key)) continue;
    loading.add(key);
    opensky.airportDay(icao, simNow).then((list) => { others.set(key, list); othersErr = ''; loading.delete(key); log(icao + ' : ' + list.length + ' vols réels chargés'); })
      .catch((e) => { othersErr = String(e.message || e); log('OpenSky ' + icao + ' : ' + othersErr); setTimeout(() => loading.delete(key), 15 * 60000); });
  }
}
let typing = false;
async function fillTypes(simNow) {
  if (typing) return;
  typing = true;
  try {
    const soon = [...others.values()].flat().filter((f) => !f.type && f.icao24 && f.dep - simNow < 2 * 3600000 && f.arr > simNow).slice(0, 6);
    for (const f of soon) { const t = await opensky.aircraftType(f.icao24); f.type = t || models.usualType(f.airline) || 'A320'; }
  } finally { typing = false; }
}
function allFlights(simNow) {
  const lat = schedule.latFlights(program.list, simNow);
  const day = new Date(schedule.dayStart(simNow)).toISOString().slice(0, 10);
  const seen = new Set(lat.map((f) => f.callsign));
  const mine = ctl && ctl.plan ? ctl.plan.callsign : '';
  const rest = [];
  for (const [k, list] of others) {
    if (!k.endsWith(day)) continue;
    for (const f of list) if (!seen.has(f.id)) { seen.add(f.id); rest.push(Object.assign(f, { airlineName: AIRLINES[f.airline] || f.airline })); }
  }
  // votre propre vol n'est jamais doublé par un avion IA
  return lat.concat(rest).filter((f) => f.callsign !== mine);
}

// ---------- voix ----------
let voiceChain = Promise.resolve();
let ambientChain = Promise.resolve(), radioEpoch = 0;
const FR_AIRLINES = new Set(['LAT', 'AFR', 'HOP', 'TVF', 'CRL', 'FBU', 'FWI', 'CCM']);
function onTx(m) {
  const ambient = m.kind === 'ai' || m.kind === 'atc-ai';
  if (!ambient) {
    radioEpoch++;
    ambientChain = Promise.resolve();
  }
  const epoch = radioEpoch;
  const plan = ctl.plan;
  if (m.kind === 'atc' || m.kind === 'me') log(`[radio] ${m.kind === 'atc' ? m.station + ' → vous' : (m.byCopilot ? 'Copilote' : 'Vous') + ' → ' + m.station} : ${m.text}`);
  const lang = m.lang;
  let key, country;
  if (m.kind === 'ai') { key = m.voiceKey || 'pilot'; country = FR_AIRLINES.has(String(m.from || '').slice(0, 3)) ? 'fr' : ''; }
  else { key = m.station; country = /^LF/.test(ctl.stationApt || (ctl.plan && ctl.plan.origin.icao) || '') ? 'fr' : ''; }
  const busy = (ctl.aircraft || []).length > 12;
  const msg = Object.assign({}, m);
  if (m.kind === 'me') {
    // vos messages : lus par une voix de pilote si vous avez cliqué ou écrit (pas si vous avez parlé au micro),
    // dans leur forme prononcée (« 26 droite », pas « 26R »)
    // le copilote (mode copilote ou logiciel Copilote) parle avec sa propre voix : Rémy, comme dans le logiciel Copilote
    const read = (settings.myVoice || m.byCopilot) && !m.byVoice && voice.ready;
    const mine = m.byCopilot ? 'fr-FR-RemyMultilingualNeural' : lang === 'fr' ? 'fr-FR-MauriceNeural' : 'en-GB-OliverNeural';
    const pm = read ? voice.speak(m.say || m.text, mine, lang, '+4%').catch((e) => { log('voix : ' + e.message); return null; }) : Promise.resolve(null);
    voiceChain = voiceChain.then(() => pm).then((buf) => send('tx', { msg, audio: buf ? buf.toString('base64') : null }));
    return;
  }
  const v = voiceFor(key, lang, country);
  const p = voice.ready ? voice.speak(m.say || m.text, v, lang, busy ? '+15%' : '+6%').catch((e) => { log('voix : ' + e.message); return null; }) : Promise.resolve(null);
  if (ambient) {
    ambientChain = ambientChain.then(() => p).then(buf => {
      if (epoch !== radioEpoch || !settings.hearOthers || ctl.plan !== plan || ctl.station !== m.role ||
          ctl.current(ctl.lastUser).name !== m.station || Date.now() - m.at > 20000) return;
      log(`[radio IA] ${m.station} | ${m.from || m.to} | ${buf ? 'audio prêt' : 'texte seul'} | ${m.text}`);
      send('tx', { msg, audio: buf ? buf.toString('base64') : null });
    }).catch(e => log('Radio IA : ' + e.message));
    return;
  }
  voiceChain = voiceChain.then(() => p).then((buf) => send('tx', { msg, audio: buf ? buf.toString('base64') : null }));
}

// ---------- plan SimBrief et aéroports ----------
let lastSimConnected = null; // on n'écrit « En attente de MSFS » qu'au changement (pas toutes les 5 s)
let planLoading = null; // un seul chargement du plan à la fois
let planCancelled = false; // vol annulé : on ne recharge pas le plan tout seul
function loadPlan() {
  planCancelled = false;
  if (!planLoading) planLoading = loadPlanNow().finally(() => { planLoading = null; });
  return planLoading;
}
async function loadPlanNow() {
  try {
    // ATC_DEMO_OFP : fichier OFP SimBrief local, pour les essais sans compte
    const p = process.env.ATC_DEMO_OFP ? simbrief.parse(JSON.parse(fs.readFileSync(process.env.ATC_DEMO_OFP, 'utf8'))) : await simbrief.fetchPlan(settings.simbriefUser);
    ctl.setPlan(p);
    planErr = '';
    log('Plan SimBrief : ' + p.callsign + ' ' + p.origin.icao + ' → ' + p.dest.icao);
    await loadAirports();
    refreshMetars().catch(() => {});
  } catch (e) { planErr = String(e.message || e); log('SimBrief : ' + planErr); }
  push();
  return state();
}
async function loadAirports() {
  if (!ctl.plan || !sim.connected) return;
  const [d, a] = await Promise.all([ctl.dep ? null : sim.airportFull(ctl.plan.origin.icao), ctl.arr ? null : sim.airportFull(ctl.plan.dest.icao)]);
  ctl.setAirports(d, a);
  for (const x of [d, a]) if (x) { engine.airports[x.icao] = x; log(x.icao + ' : ' + x.runways.length + ' pistes, ' + x.freqs.length + ' fréquences'); }
  loadTaxi();
}
// réseau des taxiways (départ et arrivée), pour donner l'itinéraire de roulage « via … »
const taxiLoading = new Set(), taxiFailed = new Map();
function loadTaxi() {
  if (!ctl.plan || !sim.connected) return;
  for (const icao of [ctl.plan.origin.icao, ctl.plan.dest.icao]) {
    if (ctl.taxiNets.has(icao) || taxiLoading.has(icao) || Date.now() - (taxiFailed.get(icao) || 0) < 5 * 60000) continue;
    taxiLoading.add(icao);
    sim.airportTaxi(icao).then((raw) => {
      if (raw) ctl.setTaxi(icao, raw);
      if (!ctl.taxiNets.has(icao)) taxiFailed.set(icao, Date.now());
      if (raw) { log(`${icao} : taxiways ${ctl.taxiNets.has(icao) ? 'chargés' : 'illisibles'} (${raw.points.length} points, ${raw.paths.length} chemins, ${raw.names.filter(Boolean).length} noms, ${raw.parkings.length} postes)`); }
      else log(icao + ' : taxiways indisponibles (roulage sans itinéraire)');
    }).finally(() => taxiLoading.delete(icao));
  }
}

// ---------- boucles ----------
let ticking = false;
async function trafficLoop() {
  if (ticking) return;
  ticking = true;
  try {
    if (Date.now() - program.at > 10 * 60000) await refreshProgram();
    const u = sim.user;
    const now = u ? u.simTime : Date.now();
    if (u) { loadOthers(u, now); fillTypes(now).catch(() => {}); }
    engine.setBooked(company.flying);
    sky.update(u, settings);
    const nearby = sky.flights(u, ctl.plan?.callsign, settings.radiusNm);
    engine.setFlights(allFlights(now), nearby);
    lastTraffic = u && settings.traffic ? await engine.tick(now, u, Date.now()) : engine.view(now, u || null);
  } catch (e) { log('trafic : ' + (e.message || e)); } finally { ticking = false; }
}
function atcLoop() {
  try {
    if (sim.connected && ctl.plan && (!ctl.dep || !ctl.arr)) loadAirports().catch(() => {});
    else if (sim.connected && ctl.plan) loadTaxi();
    if (sim.user) ctl.tick(sim.user, engine.aircraft());
  } catch (e) { log('contrôle : ' + (e.message || e)); }
  push();
}
function push() { send('state', state()); }

// météo réelle (METAR) des aéroports de départ et d'arrivée, toutes les 10 minutes
async function refreshMetars() {
  if (!ctl || !ctl.plan) return;
  for (const icao of [ctl.plan.origin.icao, ctl.plan.dest.icao]) ctl.setMetar(icao, await metar.get(icao));
}

// point de début de descente (T/D) du plan SimBrief : le point « TOD » de la navlog,
// sinon le premier point de la descente
function topOfDescent(plan) {
  const f = plan.fixes || [];
  const t = f.find((x) => x.ident === 'TOD') || f.find((x) => x.stage === 'DES' && !/^(TOC|TOD)$/.test(x.ident));
  return t ? { lat: t.lat, lon: t.lon, alt: t.alt, ident: t.ident, estimated: t.ident !== 'TOD' } : null;
}

function state() {
  const u = sim && sim.user;
  const visible = engine ? engine.aircraft() : [];
  const ai = lastTraffic.filter((f) => f.kind === 'ai');
  return {
    version: app.getVersion(),
    gsxConnected: !!gsx?.connected, pushStatus: ctl?.phase === 'push' ? pushStatus : '',
    sim: { connected: !!(sim && sim.connected), user: u ? { lat: u.lat, lon: u.lon, ialt: u.ialt, gs: u.gs, onGround: u.onGround, wind: u.wind, simTime: u.simTime, hdg: u.hdg } : null },
    mapAvailable: !!ctl?.currentMap(), atc: ctl ? ctl.view() : null, planErr, copilote: !!(liaison && liaison.connected),
    route: ctl && ctl.plan ? (ctl.plan.fixes || []).map((f) => ({ ident: f.ident, lat: f.lat, lon: f.lon, stage: f.stage })) : [],
    tod: ctl && ctl.plan ? topOfDescent(ctl.plan) : null,
    planApts: ctl && ctl.plan ? { dep: ctl.plan.origin, arr: ctl.plan.dest } : null,
    airports: ctl ? { dep: ctl.dep && { icao: ctl.dep.icao, name: ctl.dep.name, lat: ctl.dep.lat, lon: ctl.dep.lon, runways: ctl.dep.runways }, arr: ctl.arr && { icao: ctl.arr.icao, name: ctl.arr.name, lat: ctl.arr.lat, lon: ctl.arr.lon, runways: ctl.arr.runways } } : {},
    voice: { ready: voice && voice.ready, error: voice ? voice.error : '' },
    traffic: {
      sky: { message:sky?.message, detected:sky?.detected || 0, injected:visible.filter(a=>a.live).length },
      enabled: settings.traffic, program: program.source, othersOn: settings.others, othersConfigured: opensky && opensky.configured, othersErr,
      fsltl: { found: fsltlInfo.found, count: models.count }, counts: { lat: ai.filter((f) => f.lat).length, others: ai.filter((f) => !f.lat).length }, flights: lastTraffic
    },
    aircraft: visible,
    settings: Object.assign({}, settings, { azureKey: settings.azureKey ? '••••••••' : '', openskySecret: settings.openskySecret ? '••••••••' : '' }),
    log: logLines.slice(-40)
  };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1300, height: 880, minWidth: 920, minHeight: 620, title: 'ATC', backgroundColor: '#EEF1F6',
    icon: path.join(__dirname, '..', 'build-res', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}

// un seul ATC à la fois (deux ATC se disputeraient le port de la liaison copilote et le trafic)
// Un autre fichier ATC (nouvelle version) lancé : l'ancien se ferme et laisse la place. Le même : on le remet devant.
const BUILD_ID = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
let gotLock = app.requestSingleInstanceLock({ build: BUILD_ID });
app.on('second-instance', (_e, _argv, _cwd, data) => {
  if (data && data.build && data.build !== BUILD_ID) { app.quit(); setTimeout(() => app.exit(0), 3000); return; }
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
});
async function waitForLock() {
  for (let i = 0; i < 20 && !gotLock; i++) { await new Promise((r) => setTimeout(r, 300)); gotLock = app.requestSingleInstanceLock({ build: BUILD_ID }); }
  return gotLock;
}

app.whenReady().then(async () => {
  if (!(await waitForLock())) { app.quit(); return; } // le même ATC tourne déjà : il est remis devant
  loadSettings();
  // micro autorisé pour le bouton « Parler »
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
  voice = new Voice(dataDir()); voice.setKey(settings.azureKey, settings.azureRegion);
  opensky = new OpenSky(dataDir()); sky = new Sky(opensky, log); opensky.setCredentials(settings.openskyId, settings.openskySecret);
  company = new Company(dataDir());
  sim = new Sim();
  loadModels(); saveSettings();
  const airports = {};
  for (const [icao, a] of Object.entries(schedule.BUNDLED.airports)) airports[icao] = { icao, name: a.name, lat: a.lat, lon: a.lon, alt: 0 };
  engine = new Engine({ sim, models, settings, airports, log, plans: (f, A, B) => plan.write(path.join(dataDir(), 'plans'), f.callsign, A, B) });
  ctl = new Controller({ settings: { lang: settings.lang, closed: settings.closed, hearOthers: settings.hearOthers, copilotMode: settings.copilotMode } });
  ctl.on('tx', onTx);
  const mapFile = path.join(require('os').homedir(), 'AppData', 'Local', 'LesAilesTricolores', 'atc-instructions.log');
  function sendMap(line) {
    if (!line) return false;
    try {
      fs.mkdirSync(path.dirname(mapFile), { recursive: true });
      fs.appendFileSync(mapFile, line + '\n', 'utf8');
      log('Carte de roulage envoyée au tracker : ' + line);
      return true;
    } catch (e) { log('Carte non envoyée : ' + e.message); return false; }
  }
  ctl.on('map', sendMap);
  ipcMain.handle('map-resend', () => sendMap(ctl.currentMap()));
  sim.on('user', user => { if (settings.traffic && sim.connected) engine.protectGround(user); });
  ctl.on('hold', (h) => engine.hold(h.icao, h.ms));
  liaison = new Liaison({ ctl, version: app.getVersion(), log });
  liaison.onChange = () => push();
  liaison.start();
  // GSX : le poste donné par le sol à l'arrivée est préparé dans GSX
  gsx = new GsxRemote(log);
  gsx.start();
  ctl.on('tx', () => { if (ctl.phase !== 'push') pushStatus = ''; });
  bindPushback(ctl, sim, gsx, settings, text => { pushStatus = text; log('GSX : ' + text); push(); });
  ctl.on('stand', ({ stand }) => {
    if (!settings.gsxStand || !stand) return;
    gsx.selectStand(stand).then((r) => log(r.ok ? `GSX : poste ${stand} préparé (${r.how})` : `GSX : poste ${stand} non préparé — ${r.why}`)).catch((e) => log('GSX : ' + e.message));
  });

  ipcMain.handle('state', () => state());
  ipcMain.handle('load-plan', () => loadPlan());
  ipcMain.handle('departure-sid', (_e, id, rwy) => { const ok = ctl.setDepartureSid(id, rwy); push(); return ok; });
  ipcMain.handle('say', (_e, text, intent, byVoice) => { const r = ctl.pilotSays(String(text || '').slice(0, 300), intent || null, !!byVoice); push(); return r; });
  ipcMain.handle('listen', async (_e, wav) => {
    try { return { text: await voice.listen(Buffer.from(wav), ctl.lang()) }; } catch (e) { return { error: String(e.message || e) }; }
  });
  // ATIS : texte + voix (une voix posée, sans effet de contrôleur pressé)
  ipcMain.handle('atis', async (_e, which) => {
    await refreshMetars().catch(() => {});
    const a = ctl.heardAtis(which === 'arr' ? 'arr' : 'dep');
    if (!a) return { error: 'Chargez d’abord votre plan SimBrief.' };
    push();
    let audio = null;
    if (voice.ready) {
      const v = a.lang === 'fr' ? 'fr-FR-JacquelineNeural' : 'en-GB-LibbyNeural';
      try { const buf = await voice.speak(a.say, v, a.lang, '-4%'); audio = buf.toString('base64'); } catch (e) { log('voix ATIS : ' + e.message); }
    }
    return { atis: a, audio };
  });
  ipcMain.handle('cancel-flight', () => { const cs = ctl.cancel(); planCancelled = true; planErr = ''; log('Vol annulé' + (cs ? ' : ' + cs : '')); push(); return state(); });
  ipcMain.handle('resync', () => { if (sim.user) ctl.resync(sim.user); push(); return state(); });
  ipcMain.handle('models', () => ({ found: fsltlInfo.found, count: models.count, community: settings.community }));
  ipcMain.handle('open-log', () => { log('--- journal ouvert ---'); shell.showItemInFolder(logFile()); });
  ipcMain.handle('browse', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Dossier Community de MSFS 2024', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    settings.community = r.filePaths[0]; loadModels(); saveSettings();
    return settings.community;
  });
  ipcMain.handle('voice-test', async () => {
    if (!voice.ready) return { error: 'Ajoutez d’abord votre clé Azure.' };
    try {
      const buf = await voice.speak('Tricolore 12 zéro 4, De Gaulle Tour, piste 26 droite, autorisé décollage, vent 2 5 0 degrés, 12 nœuds.', voiceFor('De Gaulle Tour', 'fr', 'fr'), 'fr', '+6%');
      return { audio: buf.toString('base64') };
    } catch (e) { return { error: e.message }; }
  });
  ipcMain.handle('save', (_e, s) => {
    const n = s || {};
    const num = (v, lo, hi, d) => { const x = +v; return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d; };
    const txt = (v, max) => String(v).trim().slice(0, max);
    if (typeof n.simbriefUser === 'string') settings.simbriefUser = txt(n.simbriefUser, 60);
    if (typeof n.azureKey === 'string' && n.azureKey && !/^•+$/.test(n.azureKey)) settings.azureKey = txt(n.azureKey, 200);
    if (typeof n.azureRegion === 'string' && n.azureRegion) settings.azureRegion = txt(n.azureRegion, 40);
    if (['auto', 'fr', 'en'].includes(n.lang)) settings.lang = n.lang;
    if (typeof n.closed === 'string') settings.closed = txt(n.closed, 120);
    for (const k of ['hearOthers', 'myVoice', 'radioEffect', 'traffic', 'others', 'liveSky', 'skipBooked', 'copilotMode', 'lowMemory', 'gsxStand', 'gsxPushback', 'testChannel']) if (k in n) settings[k] = !!n[k];
    if (n.ptt && typeof n.ptt === 'object') settings.ptt = { kind: n.ptt.kind === 'pad' ? 'pad' : 'key', code: txt(n.ptt.code || 'Space', 30), pad: num(n.ptt.pad, -1, 16, -1), button: num(n.ptt.button, -1, 64, -1) };
    if ('radiusNm' in n) settings.radiusNm = num(n.radiusNm, 10, 150, settings.radiusNm);
    if ('maxLive' in n) settings.maxLive = num(n.maxLive, 1, 20, settings.maxLive);
    if ('maxAi' in n) settings.maxAi = num(n.maxAi, 1, 60, settings.maxAi);
    if ('density' in n) settings.density = num(n.density, 0, 100, settings.density);
    if ('stuckMin' in n) settings.stuckMin = num(n.stuckMin, 3, 60, settings.stuckMin);
    if (typeof n.extraAirports === 'string') settings.extraAirports = txt(n.extraAirports, 60);
    if (typeof n.openskyId === 'string') settings.openskyId = txt(n.openskyId, 120);
    if (typeof n.openskySecret === 'string' && n.openskySecret && !/^•+$/.test(n.openskySecret)) settings.openskySecret = txt(n.openskySecret, 200);
    if (n.latTitles) for (const t of ['A320', 'B77W']) if (typeof n.latTitles[t] === 'string') settings.latTitles[t] = txt(n.latTitles[t], 200);
    voice.setKey(settings.azureKey, settings.azureRegion);
    if (opensky.creds.id !== settings.openskyId || opensky.creds.secret !== settings.openskySecret ||
        !settings.liveSky || !settings.others || !settings.traffic) sky.reset();
    opensky.setCredentials(settings.openskyId, settings.openskySecret);
    engine.setSettings(settings);
    ctl.setSettings({ lang: settings.lang, closed: settings.closed, hearOthers: settings.hearOthers, copilotMode: settings.copilotMode });
    if (!settings.traffic) engine.removeAll().catch(() => {});
    saveSettings();
    return state();
  });

  createWindow();
  sim.on('status', (s) => { if (!s.connected) { sky.reset(); engine.state.clear(); lastTraffic=[]; } if (s.connected !== lastSimConnected) { lastSimConnected = s.connected; log(s.connected ? 'MSFS 2024 connecté' : 'En attente de MSFS 2024'); } if (s.connected && settings.simbriefUser && !ctl.plan && !planCancelled) loadPlan(); push(); });
  sim.start();
  company.watchPilots().catch(() => {});
  refreshProgram().catch(() => {});
  if (settings.simbriefUser || process.env.ATC_DEMO_OFP) loadPlan();
  setInterval(atcLoop, 2000);
  setInterval(() => refreshMetars().catch(() => {}), 10 * 60000);
  setInterval(trafficLoop, 5000);
  setTimeout(trafficLoop, 1500);

  if (app.isPackaged) {
    try {
      const { autoUpdater } = require('electron-updater');
      autoUpdater.on('update-downloaded', (i) => send('update', { version: i.version }));
      // versions test : reçues seulement si « Recevoir les versions test » est coché (les autres pilotes ne les voient pas)
      const channel = () => { autoUpdater.allowPrerelease = !!settings.testChannel; autoUpdater.channel = settings.testChannel ? 'test' : 'latest'; autoUpdater.allowDowngrade = false; };
      channel();
      setInterval(channel, 60000);
      autoUpdater.checkForUpdates().catch(() => {});
      setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 4 * 3600000);
      ipcMain.handle('install-update', () => autoUpdater.quitAndInstall());
    } catch (e) { /* pas de mise à jour possible */ }
  }
});

// une erreur imprévue est notée dans le journal au lieu d'afficher une fenêtre d'erreur
process.on('uncaughtException', (e) => { try { log('erreur : ' + (e && e.message ? e.message : e)); } catch (err) { /* rien */ } });
process.on('unhandledRejection', (e) => { try { log('erreur : ' + (e && e.message ? e.message : e)); } catch (err) { /* rien */ } });

let quitting = false;
app.on('before-quit', async (e) => {
  if (quitting || !engine) return;
  e.preventDefault(); quitting = true;
  try { await Promise.race([engine.removeAll(), new Promise((r) => setTimeout(r, 2000))]); } catch (err) { /* rien */ }
  try { sim.stop(); } catch (err) { /* rien */ }
  app.quit();
});
app.on('window-all-closed', () => app.quit());
