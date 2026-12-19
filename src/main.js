'use strict';
// ATC Les Ailes Tricolores : contrôle aérien et trafic pour Microsoft Flight Simulator 2024.
// Il suit votre vol SimBrief de la porte à la porte, vous parle avec des voix de qualité (Azure),
// comprend vos réponses (clavier ou voix), crée le trafic (avions LAT + autres compagnies, modèles FSLTL)
// et range tout le monde sur les pistes.
const { app, BrowserWindow, ipcMain, dialog, shell, session } = require('electron');
const fs = require('fs');
const path = require('path');
const geo = require('./geo');
const RW = require('./runways');
const schedule = require('./schedule');
const { CruiseTraffic } = require('./cruise-traffic');
const { active: canUseCruiseRadio,createCruiseRadio }=require('./cruise-radio-bridge');
const { summary: summarizeTraffic } = require('./traffic-overview');
const { TerminalTraffic } = require('./terminal-traffic');
const { AirportTraffic, localAirport } = require('./airport-traffic');
const { airportGroundStatus } = require('./traffic-diagnostics');
const airportTraffic = new AirportTraffic();
const fsltl = require('./fsltl');
const plan = require('./plan');
const simbrief = require('./simbrief');
const { Sim } = require('./sim');
const { Engine } = require('./engine');
const { importCsv, fetchSchedule, mergeFlights, flightsForSim } = require('./real-schedule');
const initialSchedules = require('./data/horaires-initiaux');
const { Company } = require('./company');
const { Controller } = require('./controller');
const { topOfDescent } = require('./descent');
const { Voice, voiceFor } = require('./voice');
const P = require('./phrases');
const { Metar } = require('./metar');
const { RunwayEvidence } = require('./live-runway-evidence');
const { LiveRunwaySource } = require('./live-runway-source');
const { observe } = require('./live-runway-infer');
const weatherRadar=require('./weather-radar');
const { Liaison } = require('./liaison');
const { ClearanceAudio } = require('./clearance-audio');
const { GsxRemote, bindPushback } = require('./gsx');

const dataDir = () => app.getPath('userData');
const RADIO_BACKGROUND = 'Fond-Radio.jpg';
async function loadRadioBackground() {
  // Copie locale : on conserve le thème si une prochaine mise à jour ne contient pas la photo.
  const profile = path.join(dataDir(), RADIO_BACKGROUND);
  for (const candidate of [path.join(process.resourcesPath, RADIO_BACKGROUND), profile]) {
    try {
      const file = await fs.promises.stat(candidate);
      if (!file.isFile() || file.size < 4 || file.size > 5 * 1024 * 1024) continue;
      const image = await fs.promises.readFile(candidate);
      if (image.length > 5 * 1024 * 1024 || image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff) continue;
      if (candidate !== profile) {
        try {
          const saved = await fs.promises.readFile(profile).catch(() => null);
          if (!saved?.equals(image)) await fs.promises.writeFile(profile, image);
        } catch { /* afficher quand même le fond fourni avec l’installation */ }
      }
      return 'data:image/jpeg;base64,' + image.toString('base64');
    } catch { /* aucun fond personnalisé, ou fichier inaccessible */ }
  }
  return null;
}
const DEFAULTS = {
  simbriefUser: '', azureKey: '', azureRegion: 'francecentral', lang: 'auto', closed: '', hearOthers: true, radioEffect: true, myVoice: true, copilotMode: false, lowMemory: false, gsxStand: true, gsxPushback: true, testChannel: /-/.test(require('../package.json').version),
  followRealRunways: false, liveCruiseTraffic: false, liveTerminalTraffic: false, liveTerminalNative: false, airportTraffic: false,
  ptt: { kind: 'key', code: 'Space', pad: -1, button: -1 },
  traffic: true, radiusNm: 80, maxAi: 25, density: 70, others: true, skipBooked: true, stuckMin: 10,
  community: '', latTitles: { A320: '', B77W: '' }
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
  for (const key of ['openskyId','openskySecret','liveSky','maxLive','extraAirports']) delete settings[key];
  settings.latTitles = Object.assign({ A320: '', B77W: '' }, settings.latTitles || {});
  settings.ptt = Object.assign({}, DEFAULTS.ptt, settings.ptt || {});
}
function saveSettings() { fs.mkdirSync(dataDir(), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); }

let win = null;
let pushStatus = '';
let sim, engine, cruise, terminal, company, ctl, voice, liaison, gsx, clearanceAudio;
const metar = new Metar();
const liveRunwaySource = new LiveRunwaySource();
const liveRunwayEvidence = new RunwayEvidence();
let runwayPolling = false;
let runwayEpoch = 0;
let models = new fsltl.Models([]);
let fsltlInfo = { found: false, files: [] };
let program = { list: schedule.BUNDLED.flights, source: 'intégré', at: 0 };
let importedSchedules = [];
let scheduleLoading = false;
const scheduleFile = () => path.join(dataDir(),'horaires-importes.json');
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
function addSchedules(flights) {
  const merged = mergeFlights(importedSchedules, flights);
  const recent = Date.now() - 90 * schedule.DAY;
  const kept = merged.filter(f => f.arr >= recent).slice(-20000);
  fs.mkdirSync(dataDir(), {recursive:true});
  const file = scheduleFile(), tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(kept));
  fs.renameSync(tmp,file);
  importedSchedules = kept;
  log(flights.length + ' vols programmés chargés · ' + kept.length + ' horaires importés en mémoire');
}
function allFlights(simNow) {
  const lat = schedule.latFlights(program.list, simNow);
  const airliners = settings.others ? mergeFlights(initialSchedules,importedSchedules) : [];
  const active = new Set([...engine.state].filter(([,state]) => state.objectId != null).map(([id])=>id));
  return flightsForSim(lat,airliners,simNow,ctl.plan?.callsign,active);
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
  const clearanceId = m.purpose === 'initial-clearance' ? clearanceAudio.begin() : null;
  // Revoir tous les messages à la sortie vocale : noms d'aéroports (IA, ATC et copilote)
  // sans modifier le texte OACI affiché à l'écran.
  const airportContext = [ctl.plan?.origin, ctl.plan?.dest, ctl.dep, ctl.arr].filter(Boolean);
  const audioText = P.spokenAirports(m.say || m.text, lang, airportContext);
  if (m.kind === 'me') {
    // vos messages : lus par une voix de pilote si vous avez cliqué ou écrit (pas si vous avez parlé au micro),
    // dans leur forme prononcée (« 26 droite », pas « 26R »)
    // le copilote (mode copilote ou logiciel Copilote) parle avec sa propre voix : Rémy, comme dans le logiciel Copilote
    const read = (settings.myVoice || m.byCopilot) && !m.byVoice && voice.ready;
    const mine = m.byCopilot ? 'fr-FR-RemyMultilingualNeural' : lang === 'fr' ? 'fr-FR-MauriceNeural' : 'en-GB-OliverNeural';
    const pm = read ? voice.speak(audioText, mine, lang, '+4%').catch((e) => { log('voix : ' + e.message); return null; }) : Promise.resolve(null);
    voiceChain = voiceChain.then(() => pm).then((buf) => send('tx', { msg, audio: buf ? buf.toString('base64') : null }));
    return;
  }
  const v = voiceFor(key, lang, country);
  const p = voice.ready ? voice.speak(audioText, v, lang, busy ? '+15%' : '+6%').catch((e) => { log('voix : ' + e.message); return null; }) : Promise.resolve(null);
  if (ambient) {
    ambientChain = ambientChain.then(() => p).then(buf => {
      if (epoch !== radioEpoch || !settings.hearOthers || ctl.plan !== plan || ctl.station !== m.role ||
          ctl.current(ctl.lastUser).name !== m.station || Date.now() - m.at > 20000) return;
      log(`[radio IA] ${m.station} | ${m.from || m.to} | ${buf ? 'audio prêt' : 'texte seul'} | ${m.text}`);
      send('tx', { msg, audio: buf ? buf.toString('base64') : null });
    }).catch(e => log('Radio IA : ' + e.message));
    return;
  }
  voiceChain = voiceChain.then(() => p).then(buf => {
    if (clearanceId && !clearanceAudio.deliver(clearanceId, buf ? 'audio' : 'text')) return;
    if (clearanceId && (!win || win.isDestroyed())) {
      clearanceAudio.finish(clearanceId, 'failed');
      return;
    }
    send('tx', { msg, audio: buf ? buf.toString('base64') : null, clearanceId });
  }).catch(e => {
    if (clearanceId) clearanceAudio.finish(clearanceId, 'failed');
    log('Radio : ' + e.message);
  });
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
let taxiSceneEpoch = 0;
function loadTaxi() {
  if (!ctl.plan || !sim.connected) return;
  for (const icao of [ctl.plan.origin.icao, ctl.plan.dest.icao]) {
    if (ctl.taxiNets.has(icao) || taxiLoading.has(icao) || Date.now() - (taxiFailed.get(icao) || 0) < 5 * 60000) continue;
    taxiLoading.add(icao);
    const epoch = taxiSceneEpoch;
    sim.airportTaxi(icao).then((raw) => {
      if (!sim.connected || epoch !== taxiSceneEpoch) return;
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
    engine.setBooked(company.flying);
    const scheduled = allFlights(now);
    const activeIds = new Set([...engine.state].filter(([,st])=>st.objectId!=null).map(([id])=>id));
    const extra = airportTraffic.update({
      enabled:settings.airportTraffic===true && settings.traffic && sim.connected, now, realNow:Date.now(), user:u,
      candidates:[ctl.dep,ctl.arr], airports:engine.airports, contacts:engine.aircraft().concat(terminal.aircraft()), scheduled, active:activeIds,
      density:settings.density, maxAi:settings.maxAi, radiusNm:settings.radiusNm, blocked:new Set([ctl.plan?.callsign,...engine.booked,...cruise.claimed(),...terminal.claimed()])
    });
    engine.setFlights(scheduled.concat(extra));
    lastTraffic = u && settings.traffic ? await engine.tick(now, u, Date.now()) : engine.view(now, u || null);
    const flight = ctl.plan;
    const enabled = !!(flight && settings.liveCruiseTraffic && settings.traffic && sim.connected);
    const active = [...engine.state.values()].filter(st=>st.objectId!=null);
    const blocked = new Set([flight?.callsign,...engine.booked,...engine.liveClaims()].filter(Boolean));
    await cruise.tick({user:sim.user,now:Date.now(),maxAi:settings.maxAi,scheduled:active.length+terminal.count(),blocked:new Set([...blocked,...terminal.claimed()]),enabled,
      radiusNm:settings.radiusNm,density:settings.density,
      allowRadio:canUseCruiseRadio(ctl),
      isCurrent:()=>!quitting && sim.connected && sim.user?.onGround===false && settings.liveCruiseTraffic && settings.traffic && ctl.plan===flight});
    const airport=ctl.arr?.icao==='LFPG' && sim.user && geo.nm(sim.user,ctl.arr)<=32 ? ctl.arr : ctl.dep?.icao==='LFPG' ? ctl.dep : null;
    const chooseEnd=()=>!airport ? null : airport===ctl.arr && ctl.arrRwy ? ctl.arrRwy :
      RW.chooseFor('arr',airport,ctl.weather(airport===ctl.arr?'arr':'dep')?.wind,{closed:settings.closed,pos:sim.user,time:sim.user?.simTime});
    const end=chooseEnd();
    await terminal.tick({user:sim.user,airport,end,now:Date.now(),maxAi:settings.maxAi,scheduled:active.length+cruise.count(),
      enabled:!!(flight && settings.liveTerminalTraffic && settings.traffic && sim.connected),density:settings.density,radiusNm:settings.radiusNm,
      blocked:new Set([...blocked,...cruise.claimed()]),contacts:engine.aircraft().concat(cruise.aircraft()),currentUser:()=>sim.user,
      nativeEnabled:settings.liveTerminalNative===true,nativeAllowed:()=>settings.liveTerminalNative===true,scheduledFlights:scheduled,airportDb:engine.airports,
      isCurrent:()=>!quitting && sim.connected && sim.user && settings.liveTerminalTraffic && settings.traffic && ctl.plan===flight &&
        airport && end && geo.nm(sim.user,airport)<=32 && chooseEnd()?.name===end.name});
  } catch (e) { log('trafic : ' + (e.message || e)); } finally { ticking = false; }
}
async function refreshLiveRunways() {
  if (runwayPolling || settings.followRealRunways !== true || !sim?.connected || !sim.user || !ctl?.plan) return;
  const { phase, dep, arr, plan } = ctl;
  const airports = [];
  if (dep?.runways?.length && !ctl.clearanceDeparture && ['gate', 'cleared', 'push'].includes(phase)) airports.push(dep);
  if (arr?.runways?.length && ['gate', 'cleared', 'push', 'taxi', 'holding', 'takeoff', 'departure', 'climb', 'cruise', 'descent'].includes(phase) &&
      geo.nm(sim.user, arr) <= 320 && !airports.some(a => a.icao === arr.icao)) airports.push(arr);
  if (!airports.length) return;
  runwayPolling = true;
  const epoch = runwayEpoch;
  try {
    for (const apt of airports) {
      if (!settings.followRealRunways || !sim.connected || epoch !== runwayEpoch || plan !== ctl.plan) break;
      const r = await liveRunwaySource.sample(apt);
      if (r.status !== 'ok' || !Number.isFinite(r.observedAt) ||
          !settings.followRealRunways || !sim.connected || epoch !== runwayEpoch || plan !== ctl.plan) continue;
      liveRunwayEvidence.ingest(apt.icao, observe(apt, r.aircraft, r.observedAt), Math.min(r.observedAt, Date.now()));
    }
  } catch { /* Pas de données fiables : conserver le moteur de pistes existant. */ }
  finally { runwayPolling = false; }
}
function atcLoop() {
  try {
    if (sim.connected && ctl.plan && (!ctl.dep || !ctl.arr)) loadAirports().catch(() => {});
    else if (sim.connected && ctl.plan) loadTaxi();
    if (sim.user) ctl.tick(sim.user, engine.aircraft().concat(cruise.aircraft(),terminal.aircraft()));
    refreshLiveRunways();
  } catch (e) { log('contrôle : ' + (e.message || e)); }
  push();
}
function push() { send('state', state()); }

// météo réelle (METAR) des aéroports de départ et d'arrivée, toutes les 10 minutes
async function refreshMetars() {
  if (!ctl || !ctl.plan) return;
  for (const icao of [ctl.plan.origin.icao, ctl.plan.dest.icao]) ctl.setMetar(icao, await metar.get(icao));
}

function state() {
  const u = sim && sim.user;
  const adsbRows = cruise?.rows() || [], terminalRows=terminal?.rows() || [];
  const now=Date.now();
  const scheduledDiagnostics=engine?.diagnostics?.(u,now) || [];
  const trafficDiag=summarizeTraffic([scheduledDiagnostics,terminal?.diagnostics?.(u,now),cruise?.diagnostics?.(u,now)],
    {enabled:settings.traffic,connected:sim?.connected,models:fsltlInfo.found,now});
  const frameStats=settings.lowMemory && sim?.framePressure.state();
  const visible = engine ? engine.aircraft().concat(cruise.aircraft(),terminal.aircraft()) : [];
  const ground=airportGroundStatus({user:u,airport:localAirport(u,[ctl?.dep,ctl?.arr]),positions:visible,
    diagnostics:scheduledDiagnostics,enabled:settings.traffic,connected:sim?.connected,models:fsltlInfo.found,
    airportEnabled:settings.airportTraffic,hasPlan:!!ctl?.plan,density:settings.density,maxAi:settings.maxAi,
    occupied:(engine?.state? [...engine.state.values()].filter(st=>st.objectId!=null).length : 0)+(terminal?.count()||0)+(cruise?.count()||0),now});
  const ai = lastTraffic.filter((f) => f.kind === 'ai').concat(adsbRows,terminalRows);
  return {
    version: app.getVersion(),
    gsxConnected: !!gsx?.connected, pushStatus: ctl?.phase === 'push' ? pushStatus : '',
    sim: { connected: !!(sim && sim.connected), user: u ? { lat: u.lat, lon: u.lon, alt: u.alt, ialt: u.ialt, gs: u.gs, onGround: u.onGround, wind: u.wind, simTime: u.simTime, hdg: u.hdg, magHdg: u.magHdg } : null },
    mapAvailable: !!ctl?.currentMap(), atc: ctl ? ctl.view() : null, planErr, copilote: !!(liaison && liaison.connected),
    route: ctl && ctl.plan ? (ctl.plan.fixes || []).map((f) => ({ ident: f.ident, lat: f.lat, lon: f.lon, stage: f.stage })) : [],
    tod: ctl && ctl.plan ? topOfDescent(ctl.plan) : null,
    planApts: ctl && ctl.plan ? { dep: ctl.plan.origin, arr: ctl.plan.dest } : null,
    airports: ctl ? { dep: ctl.dep && { icao: ctl.dep.icao, name: ctl.dep.name, lat: ctl.dep.lat, lon: ctl.dep.lon, runways: ctl.dep.runways }, arr: ctl.arr && { icao: ctl.arr.icao, name: ctl.arr.name, lat: ctl.arr.lat, lon: ctl.arr.lon, runways: ctl.arr.runways } } : {},
    mapAirports: Object.fromEntries([ctl?.plan?.origin.icao, ctl?.plan?.dest.icao].filter(Boolean).map(icao => [
      icao, ctl.taxiNets.has(icao) ? 'ready' : taxiFailed.has(icao) && !taxiLoading.has(icao) ? 'missing' : 'loading'
    ])),
    voice: { ready: voice && voice.ready, error: voice ? voice.error : '' },
    traffic: {
      diagnostics:trafficDiag,
      performance: frameStats || null, enabled: settings.traffic, program: program.source, othersOn: settings.others, cruise: {enabled:settings.liveCruiseTraffic,status:cruise?.status,confirmed:adsbRows.length}, terminal:{enabled:settings.liveTerminalTraffic,status:terminal?.status,observed:terminal?.observed||0,confirmed:terminalRows.length}, schedule: {base:initialSchedules.length, imported:importedSchedules.length,
        eligible:lastTraffic.filter(f=>!f.lat && f.source!=='airport-sim').length},
      airport: {enabled:settings.airportTraffic===true, icao:airportTraffic.icao, ground, confirmed:ai.filter(f=>f.source==='airport-sim').length},
      fsltl: { found: fsltlInfo.found, count: models.count }, counts: { lat: ai.filter((f) => f.lat).length, others: ai.filter((f) => !f.lat && f.source!=='airport-sim').length }, flights: adsbRows.concat(terminalRows,lastTraffic.filter(f=>f.source==='airport-sim'),lastTraffic.filter(f=>f.source!=='airport-sim'))
    },
    aircraft: visible,
    settings: Object.assign({}, settings, { azureKey: settings.azureKey ? '••••••••' : '' }),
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
  win.webContents.on('render-process-gone', () => clearanceAudio?.abortPending());
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) clearanceAudio?.abortPending();
  });
  win.on('closed', () => { clearanceAudio?.abortPending(); win = null; });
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
  try {
    const saved = JSON.parse(fs.readFileSync(scheduleFile(),'utf8'));
    if (Array.isArray(saved)) importedSchedules = saved.filter(f => f?.id && Number.isFinite(f.dep) && Number.isFinite(f.arr));
  } catch { /* Pas encore de programme importé. */ }
  company = new Company(dataDir());
  sim = new Sim();
  loadModels(); saveSettings();
  const airports = {};
  for (const [icao, a] of Object.entries(schedule.BUNDLED.airports)) airports[icao] = { icao, name: a.name, lat: a.lat, lon: a.lon, alt: 0 };
  const localRunway = f => {
    if (!f.airportRole) return {};
    const role = f.airportRole==='arrival' ? 'arr' : 'dep';
    const aptSide = ctl[role]?.icao===f.baseAirport ? role : role==='arr' && ctl.dep?.icao===f.baseAirport ? 'dep' : null;
    const apt = aptSide && ctl[aptSide];
    if (!apt?.runways?.length) return {};
    const closed = settings.closed;
    const ends = RW.ends(apt.runways), shut = RW.closedSet(closed,ends);
    const open = ends.filter(r=>!shut.has(r.name));
    const selected = aptSide===role && open.find(r=>r.name===ctl[role+'Rwy']?.name);
    const next = selected || RW.chooseFor(role,apt,ctl.weather(aptSide)?.wind,{closed,pos:sim.user,time:sim.user?.simTime});
    return next ? {[role]:next.name} : {};
  };
  engine = new Engine({ sim, models, settings, airports, log, extraCount:()=> (cruise?.count()||0)+(terminal?.count()||0),extraClaimed:()=>new Set([...(cruise?.claimed()||[]),...(terminal?.claimed()||[])]), plans: (f, A, B) => plan.write(path.join(dataDir(), 'plans'), f.callsign, A, B, localRunway(f)) });
  ctl = new Controller({ liveRunwayEvidence, settings: { lang: settings.lang, closed: settings.closed, hearOthers: settings.hearOthers, copilotMode: settings.copilotMode, followRealRunways: settings.followRealRunways === true } });
  // Réutilise les lectures ADS-B déjà activées, sans requête supplémentaire.
  const sourceWithScheduleMatch={
    sampleCruise:async (...args)=>{
      const sample=await liveRunwaySource.sampleCruise(...args);
      engine.reconcileLive(sample); return sample;
    },
    sampleTerminal:async (...args)=>{
      const sample=await liveRunwaySource.sampleTerminal(...args);
      engine.reconcileLive(sample); return sample;
    }
  };
  terminal = new TerminalTraffic({sim,source:sourceWithScheduleMatch,model:c=>engine.titleFor(c),
    nativePlan:(c,origin,airport,end)=>plan.writeTerminal(path.join(dataDir(),'plans'),c.callsign,origin,airport,end,c),log});
  cruise = new CruiseTraffic({sim,source:sourceWithScheduleMatch,model:c=>engine.titleFor(c),log,
    ...createCruiseRadio(()=>ctl,()=>sim.user)});
  clearanceAudio = new ClearanceAudio(ctl);
  ipcMain.on('clearance-audio-end', (event, id, result) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
    if (clearanceAudio.finish(id, result)) log('[radio] Clairance départ : ' + ({audio:'fin audio',text:'texte affiché',failed:'lecture non confirmée'}[result]));
  });
  ctl.on('descentDiagnostic', d => {
    const distance = Number.isFinite(d.distance) ? ', ' + Math.round(d.distance) + ' NM' : '';
    if (d.action === 'direct') return log(`Route ${d.airport}/${d.runway} : ${d.source}${distance}`);
    const status = d.ft == null ? 'maintien' : (d.action === 'resume' ? 'reprise à ' : '') + d.ft + ' ft';
    return log(`Descente ${d.airport}/${d.runway} : ${status} (${d.source}${distance})`);
  });
  ctl.on('arrivalDiagnostic', d => {
    if (d.reason === 'pilot-runway-request')
      log(`Arrivée : piste ${d.previous || 'non assignée'} → ${d.runway}, demande du pilote (${d.phase})`);
    const missed = { 'missed-climb-detected':'montée détectée', 'missed-pilot-reported':'annoncée par le pilote',
      'missed-runway-occupied':'ordonnée, piste occupée' }[d.reason];
    if (missed) log(`Remise de gaz : ${missed} · ${ctl.plan?.dest.icao || 'aéroport inconnu'} ${d.runway || ''} · ancienne autorisation annulée`);
  });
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
  liaison = new Liaison({ ctl, version: app.getVersion(), log, clearanceAudio });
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
  ipcMain.handle('radio-background', () => loadRadioBackground());
  ipcMain.handle('weather-radar', async (_event, range) => {
    const user=sim?.user;
    if(!sim?.connected || !user) return {ok:false,status:'WX : connectez MSFS 2024'};
    const result=await weatherRadar.load(user.lat,user.lon,Number(range));
    if(!result.ok) log('WX radar : '+result.status);
    return result;
  });
  ipcMain.handle('airport-map', (_e, icao) => {
    if (!ctl.plan || ![ctl.plan.origin.icao, ctl.plan.dest.icao].includes(icao)) return null;
    return ctl.taxiNets.get(icao)?.mapGeometry() || null;
  });
  ipcMain.handle('load-plan', () => loadPlan());
  ipcMain.handle('runway-choice', (_e, role, flight, choice) => {
    const r = ctl.setRunwayChoice(role, flight, choice);
    if (r.ok) log('Piste ' + (role === 'dep' ? 'départ' : 'arrivée') + ' : ' + (choice || 'automatique'));
    push();
    return r;
  });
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
  ipcMain.handle('import-schedule', async () => {
    if (scheduleLoading) return {error:'Un chargement est déjà en cours.'};
    scheduleLoading = true;
    try {
      const result = await dialog.showOpenDialog(win, {title:'Importer des horaires UTC',properties:['openFile'],
        filters:[{name:'Horaires CSV', extensions:['csv']}]});
      if (result.canceled) return {canceled:true};
      const file = result.filePaths[0];
      if ((await fs.promises.stat(file)).size > 2 * 1024 * 1024) return {error:'Choisis un CSV de moins de 2 Mo.'};
      const flights = importCsv(await fs.promises.readFile(file,'utf8'));
      addSchedules(flights);
      return {count:flights.length};
    } catch (e) { return {error:e.message}; }
    finally { scheduleLoading = false; }
  });
  ipcMain.handle('fetch-schedule', async (_e,args) => {
    if (scheduleLoading) return {error:'Un chargement est déjà en cours.'};
    scheduleLoading = true;
    try {
      const {flights,partial} = await fetchSchedule({
        key:String(args?.key || '').trim().slice(0,200),
        icao:String(args?.icao || '').trim().toUpperCase(),
        date:String(args?.date || ''), direction:args?.direction
      });
      if (flights.length) addSchedules(flights);
      return {count:flights.length,partial};
    } catch (e) { return {error:e.message}; }
    finally { scheduleLoading = false; }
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
    const wasFollowing = settings.followRealRunways;
    for (const k of ['liveTerminalNative', 'liveTerminalTraffic', 'airportTraffic', 'liveCruiseTraffic', 'followRealRunways', 'hearOthers', 'myVoice', 'radioEffect', 'traffic', 'others', 'skipBooked', 'copilotMode', 'lowMemory', 'gsxStand', 'gsxPushback', 'testChannel']) if (k in n) settings[k] = !!n[k];
    if (n.ptt && typeof n.ptt === 'object') settings.ptt = { kind: n.ptt.kind === 'pad' ? 'pad' : 'key', code: txt(n.ptt.code || 'Space', 30), pad: num(n.ptt.pad, -1, 16, -1), button: num(n.ptt.button, -1, 64, -1) };
    if ('radiusNm' in n) settings.radiusNm = num(n.radiusNm, 10, 150, settings.radiusNm);
    if ('maxAi' in n) settings.maxAi = num(n.maxAi, 1, 60, settings.maxAi);
    if ('density' in n) settings.density = num(n.density, 0, 100, settings.density);
    if ('stuckMin' in n) settings.stuckMin = num(n.stuckMin, 3, 60, settings.stuckMin);
    if (n.latTitles) for (const t of ['A320', 'B77W']) if (typeof n.latTitles[t] === 'string') settings.latTitles[t] = txt(n.latTitles[t], 200);
    voice.setKey(settings.azureKey, settings.azureRegion);
    engine.setSettings(settings);
    sim.setTrafficFrames(settings.lowMemory);
    ctl.setSettings({ lang: settings.lang, closed: settings.closed, hearOthers: settings.hearOthers, copilotMode: settings.copilotMode, followRealRunways: settings.followRealRunways === true });
    if (wasFollowing !== settings.followRealRunways) {
      runwayEpoch++;
      if (!settings.followRealRunways) { liveRunwayEvidence.reset(); ctl.observedSelection = {}; }
    }
    if (!settings.traffic) engine.removeAll().catch(() => {});
    saveSettings();
    return state();
  });

  createWindow();
  sim.on('status', (s) => { if (!s.connected) { engine.state.clear(); airportTraffic.reset(); cruise.reset(); terminal.reset(); lastTraffic=[]; runwayEpoch++; liveRunwayEvidence.reset(); } if (s.connected !== lastSimConnected) { lastSimConnected = s.connected; log(s.connected ? 'MSFS 2024 connecté' : 'En attente de MSFS 2024'); } if (s.connected && settings.simbriefUser && !ctl.plan && !planCancelled) loadPlan(); push(); });
  sim.setTrafficFrames(settings.lowMemory);
  sim.start();
  company.watchPilots().catch(() => {});
  refreshProgram().catch(() => {});
  if (settings.simbriefUser || process.env.ATC_DEMO_OFP) loadPlan();
  sim.on('status', (s) => {
    if (!s.connected) { taxiSceneEpoch++; taxiFailed.clear(); ctl.invalidateTaxiScene(); }
  });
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
  try { await Promise.race([Promise.all([engine.removeAll(),cruise.clear(),terminal.clear()]), new Promise((r) => setTimeout(r, 2000))]); } catch (err) { /* rien */ }
  try { sim.stop(); } catch (err) { /* rien */ }
  app.quit();
});
app.on('window-all-closed', () => app.quit());
