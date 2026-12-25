'use strict';
// ATC Les Ailes Tricolores : contrôle aérien et trafic pour Microsoft Flight Simulator 2024.
// Il suit votre vol SimBrief de la porte à la porte, vous parle avec des voix de qualité (Azure),
// comprend vos réponses (clavier ou voix), reproduit des avions observés par ADS-B (modèles FSLTL)
// et range tout le monde sur les pistes.
const { app, BrowserWindow, ipcMain, dialog, shell, session, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const geo = require('./geo');
const RW = require('./runways');
const schedule = require('./schedule');
const { CruiseTraffic } = require('./cruise-traffic');
const { active: canUseCruiseRadio,createCruiseRadio }=require('./cruise-radio-bridge');
const { summary: summarizeTraffic } = require('./traffic-overview');
const { TerminalTraffic, supportsTerminalTraffic } = require('./terminal-traffic');
const { GroundTraffic,supportsGroundAirport }=require('./ground-traffic');
const {FlyItalySource}=require('./flyitaly-source');
const {AeroDataBox,keyValid:adbKeyValid,DAILY:adbDaily}=require('./aerodatabox');
const {HistoryTraffic}=require('./history-traffic');
const {playerAdmission}=require('./history-native');
const parkingAirlines=require('./parking-airlines');
const { observedTraffic } = require('./observed-traffic');
const fsltl = require('./fsltl');
const plan = require('./plan');
const simbrief = require('./simbrief');
const { Sim } = require('./sim');
const { importCsv, fetchSchedule, mergeFlights } = require('./real-schedule');
const initialSchedules = require('./data/horaires-initiaux');
const { Controller } = require('./controller');
const { enrichAirportFrequencies, auditAirportFrequencies } = require('./airport-frequencies');
const { topOfDescent } = require('./descent');
const { Voice, voiceFor } = require('./voice');
const PTT=require('./ptt-recognition');
const P = require('./phrases');
const { Metar } = require('./metar');
const { RunwayEvidence } = require('./live-runway-evidence');
const { LiveRunwaySource } = require('./live-runway-source');
const { observe } = require('./live-runway-infer');
const weatherRadar=require('./weather-radar');
const loadAirportPhoto=require('./airport-photo').createLoader();
const { Liaison } = require('./liaison');
const {makeFrame,readFrame}=require('./tracker-traffic');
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
  followRealRunways: false, liveCruiseTraffic: false, liveTerminalTraffic: false, liveTerminalNative: false, liveToulouseNative: false, liveGroundTraffic: true, historyTraffic: true, historyMotion: true, historyNative: true, historyMode: 'real', flyItalyCipher: '', aeroDataBoxEnabled:false,aeroDataBoxCipher:'',aeroDataBoxBudget:null,
  ptt: { kind: 'key', code: 'Space', pad: -1, button: -1 },
  microphoneId: '',
  traffic: true, radiusNm: 80, maxAi: 25, density: 70,
  community: ''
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
  for (const key of ['openskyId','openskySecret','liveSky','maxLive','extraAirports','airportTraffic','others','skipBooked','stuckMin','latTitles']) delete settings[key];
  if(!['real','sim','density'].includes(settings.historyMode)) settings.historyMode='real';
  settings.aeroDataBoxEnabled=settings.aeroDataBoxEnabled===true;
  delete settings.aeroDataBoxKey; // never persist plaintext from a legacy/manual edit
  settings.ptt = Object.assign({}, DEFAULTS.ptt, settings.ptt || {});
  settings.microphoneId=PTT.micId(settings.microphoneId);
}
function saveSettings() { fs.mkdirSync(dataDir(), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); }

let win = null;
let pushStatus = '';
let sim, cruise, terminal, ground, history, ctl, voice, liaison, gsx, clearanceAudio;
const metar = new Metar();
const {makeAdsbBudgetStore}=require('./adsb-budget');
const liveRunwaySource = new LiveRunwaySource({budgetStore:makeAdsbBudgetStore(()=>path.join(dataDir(),'adsb-budget.json'))});
let aeroDataBoxKey='';
const aeroDataBox=new AeroDataBox({enabled:()=>settings.aeroDataBoxEnabled===true,key:()=>aeroDataBoxKey,
 reserve:at=>{
  const day=new Date(at).toISOString().slice(0,10),b=settings.aeroDataBoxBudget;
  const used=b?.day===day&&Number.isInteger(b.used)&&b.used>=0?b.used:0;
  if(used>=adbDaily)return false;
  settings.aeroDataBoxBudget={day,used:used+1};
  try{saveSettings();return true;}catch{return false;}
 },model:r=>{const m=models.pick(r.airline,r.type,r.cs,null,{allowForeign:false});return m?.type===r.type&&m.livery===true;}});
let flyItalyKey='';
const flyItaly=new FlyItalySource({key:()=>flyItalyKey});
const liveGroundSource={async sampleGround(airport){
  const first=await liveRunwaySource.sampleGround(airport);
  const primary={...first,provider:'adsb.lol'};
  // Prefer existing validated feed; use the optional second network when
  // the first lacks sufficient usable civil ground reports. Do not mix
  // raw data collections or pretend an old report is new.
  const usable=r=>(r?.aircraft||[]).filter(a=>/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(a.flight||'')&&a.t&&Number.isFinite(a.gs)&&a.gs<=45).length;
  if(!flyItalyKey||first.status==='cooldown'||first.status==='ok'&&usable(first)>=6)return primary;
  const second=await flyItaly.ground(airport);
  return second.status==='ok'&&(first.status!=='ok'||usable(second)>usable(first))?second:primary;
}};
const liveRunwayEvidence = new RunwayEvidence();
let runwayPolling = false;
let runwayEpoch = 0;
let models = new fsltl.Models([]);
let fsltlInfo = { found: false, files: [] };
const airports = Object.fromEntries(Object.entries(schedule.BUNDLED.airports)
  .map(([icao,a])=>[icao,{icao,name:a.name,lat:a.lat,lon:a.lon,alt:0}]));
const observedAircraft = () => observedTraffic(settings.traffic,cruise?.aircraft(),terminal?.aircraft(),ground?.aircraft(),settings.historyTraffic?history?.aircraft():[]);
// The export is a read-only cache of a normal ATC controller observation.
// A newly imported OFP waits for its own completed traffic-loop pass.
let chartsTrafficContext=null,chartsTrafficCache=null;
function chartsTraffic(){
 return readFrame(chartsTrafficCache,{plan:ctl?.plan,revision:ctl?.flightRevision,handle:sim?.handle,
   enabled:settings.traffic,connected:!!sim?.connected&&!quitting,
   options:{adsb:settings.liveCruiseTraffic===true,'adsb-terminal':settings.liveTerminalTraffic===true,
    'adsb-ground':settings.liveGroundTraffic===true,'adsb-history':settings.historyTraffic===true}});
}

let importedSchedules = [];
let scheduleLoading = false;
const scheduleFile = () => path.join(dataDir(),'horaires-importes.json');
let planErr = '';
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
  log(r.found ? 'FSLTL trouvé : ' + models.count.liveries + ' livrées' : 'FSLTL introuvable dans le dossier Community');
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
  const plan = ctl.plan, flightRevision = ctl.flightRevision;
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
    voiceChain = voiceChain.then(() => pm).then((buf) => {
      if (flightRevision !== ctl.flightRevision) return;
      send('tx', { msg, audio: buf ? buf.toString('base64') : null });
    });
    return;
  }
  const v = voiceFor(key, lang, country);
  const p = voice.ready ? voice.speak(audioText, v, lang, busy ? '+15%' : '+6%').catch((e) => { log('voix : ' + e.message); return null; }) : Promise.resolve(null);
  if (ambient) {
    ambientChain = ambientChain.then(() => p).then(buf => {
      if (epoch !== radioEpoch || !settings.hearOthers || ctl.plan !== plan || ctl.station !== m.role ||
          ctl.current(ctl.lastUser).name !== m.station || ctl.current(ctl.lastUser).freq !== m.freq || Date.now() - m.at > 20000) return;
      log(`[radio IA] ${m.station} | ${m.from || m.to} | ${buf ? 'audio prêt' : 'texte seul'} | ${m.text}`);
      send('tx', { msg, audio: buf ? buf.toString('base64') : null });
    }).catch(e => log('Radio IA : ' + e.message));
    return;
  }
  voiceChain = voiceChain.then(() => p).then(buf => {
    if (flightRevision !== ctl.flightRevision) return;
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
  const flightRevision = ctl.flightRevision;
  const [d, a] = await Promise.all([ctl.dep ? null : sim.airportFull(ctl.plan.origin.icao), ctl.arr ? null : sim.airportFull(ctl.plan.dest.icao)]);
  if (!sim.connected || ctl.flightRevision !== flightRevision) return;
  for (const x of [d,a]) if (x) enrichAirportFrequencies(x);
  ctl.setAirports(d, a);
  for (const x of [d, a]) if (x) { airports[x.icao] = x; log(x.icao + ' : ' + x.runways.length + ' pistes, ' + auditAirportFrequencies(x)); }
  loadTaxi();
  if(a)loadArrivalNav(a);
}
let arrivalNavEpoch=0;
function loadArrivalNav(a) {
  // Independent optional requests; an unreadable STAR must not stall normal
  // airport/ILS services. Reject late packets after disconnect/plan change.
  const epoch=++arrivalNavEpoch;
  const valid=()=>sim.connected&&ctl.arr===a&&epoch===arrivalNavEpoch;
  sim.airportApproaches(a.icao).then(procedures=>{
    if(!valid())return;
    a.navApproaches=procedures||[];
    log(a.icao+' : procédures de finale MSFS '+(procedures?procedures.length+' reçues':'indisponibles'));
  }).catch(()=>{});
  sim.airportMissedApproaches(a.icao).then(rows=>{
    if(!valid())return;
    if(rows)a.navMissed={rows,source:'MSFS-navdata',at:Date.now()};
    else delete a.navMissed;
    ctl.setAirports(null,a);
    log(a.icao+' : procédures remise de gaz MSFS '+(rows?rows.length+' reçues':'indisponibles'));
    push();
  }).catch(()=>{});
  sim.airportStars(a.icao).then(procedures=>{
    if(!valid())return;
    a.navStars=procedures||[];
    ctl.setAirports(null,a);
    log(a.icao+' : STAR MSFS '+(procedures?procedures.length+' reçues':'indisponibles'));
    push();
  }).catch(()=>{});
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
      if(raw){
        ctl.setTaxi(icao,raw);
        const net=ctl.taxiNets.get(icao);
        if(net)sim.airportParkingAirlines(icao).then(records=>{
          if(!sim.connected||epoch!==taxiSceneEpoch||ctl.taxiNets.get(icao)!==net)return;
          const coded=parkingAirlines.apply(net,records);
          log(icao+' : '+(records?coded+' postes avec codes compagnies scène MSFS':'codes compagnies parking non disponibles'));
        }).catch(()=>{});
      }
      if (!ctl.taxiNets.has(icao)) taxiFailed.set(icao, Date.now());
      if (raw) { log(`${icao} : taxiways ${ctl.taxiNets.has(icao) ? 'chargés' : 'illisibles'} (${raw.points.length} points, ${raw.paths.length} chemins, ${raw.names.filter(Boolean).length} noms, ${raw.parkings.length} postes)`); }
      else log(icao + ' : taxiways indisponibles (roulage sans itinéraire)');
    }).finally(() => taxiLoading.delete(icao));
  }
}

// Explicit burst can only be armed at a real-time terminal of the current
// simulator flight. No persistent opt-in and no hidden request on launch.
function terminalBurstContext(now=Date.now()){
  const u=sim?.user,flight=ctl?.plan;
  if(!flight||!sim?.connected||!settings.traffic||!settings.liveTerminalTraffic||
    !Number.isFinite(u?.at)||now-u.at< -1000||now-u.at>9000||
    !Number.isFinite(u.simTime)||Math.abs(now-u.simTime)>900000||
    !Number.isFinite(u.lat)||!Number.isFinite(u.lon))return null;
  const airport=[ctl.arr,ctl.dep].filter(a=>supportsTerminalTraffic(a)&&geo.nm(u,a)<=32&&
    (u.onGround||Number.isFinite(u.alt)&&u.alt>=Math.max(-1000,a.alt-1000)&&u.alt<=a.alt+12000))
    .sort((a,b)=>geo.nm(u,a)-geo.nm(u,b))[0];
  return airport?{airport,flight}:null;
}
function synchronizeBurst(now=Date.now()){
  const context=terminalBurstContext(now);
  liveRunwaySource.syncTerminalBurst(context?.airport.icao??null,context?.flight??null);
  return liveRunwaySource.terminalBurstStatus();
}
// ---------- boucles ----------
let ticking = false;
async function trafficLoop() {
  if (ticking) return;
  ticking = true;
  try {
    const flight = ctl.plan;
    const revision=ctl.flightRevision,handle=sim.handle;
    const enabled = !!(flight && settings.liveCruiseTraffic && settings.traffic && sim.connected);
    const blocked = new Set([flight?.callsign].filter(Boolean));
    const groundAirport=()=>{const p=sim.user;if(!p)return null;
      const pool=[ctl.dep,ctl.arr].filter(a=>supportsGroundAirport(a)&&geo.nm(p,a)<=(p.onGround?5:8)&&(p.onGround||Number.isFinite(p.alt)&&p.alt-a.alt<3500));
      return pool.find(a=>a.icao===ground.airportIcao)||pool.sort((a,b)=>geo.nm(p,a)-geo.nm(p,b))[0]||null;
    };
    const nearbyAirport = () => [ctl.arr,ctl.dep].filter(a => supportsTerminalTraffic(a) && sim.user && geo.nm(sim.user,a)<=32)
      .sort((a,b)=>geo.nm(sim.user,a)-geo.nm(sim.user,b))[0] || null;
    const ga=groundAirport(),burst=synchronizeBurst();
    // Request a common airport snapshot only when both opted-in modes can
    // legitimately use it. A disabled mode never broadens the ground query.
    // In a user-armed burst, prepare the ground projection of the SAME 29-NM
    // report before landing; ground injection eligibility is still unchanged.
    const sharedApt=flight&&settings.traffic&&sim.connected&&settings.liveGroundTraffic&&settings.liveTerminalTraffic?
      (ga&&nearbyAirport()?.icao===ga.icao?ga.icao:burst.active&&nearbyAirport()?.icao===burst.icao?burst.icao:null):null;
    liveRunwaySource.setSharedAirport(sharedApt);
    const historyAirport=()=>{const p=sim.user;if(!p)return null;const pool=[ctl.dep,ctl.arr].filter(a=>supportsGroundAirport(a)&&geo.nm(p,a)<=12&&(p.onGround||Number.isFinite(p.alt)&&p.alt-a.alt<5500));return pool.find(a=>a.icao===history.airport)||pool.sort((a,b)=>geo.nm(p,a)-geo.nm(p,b))[0]||null;};
    const ha=historyAirport();
    await ground.tick({user:sim.user,airport:ga,geometry:()=>ctl.taxiNets?.get(ga?.icao)?.mapGeometry(),
      enabled:!!(flight&&settings.liveGroundTraffic&&settings.traffic&&sim.connected),
      now:Date.now(),maxAi:settings.maxAi,scheduled:terminal.count()+cruise.count()+history.count(),density:settings.density,
      blocked:new Set([...blocked,...terminal.claimed(),...cruise.claimed(),...history.claimed()]),
      contacts:observedTraffic(settings.traffic,terminal.aircraft(),cruise.aircraft(),history.aircraft()),currentUser:()=>sim.user,
      isCurrent:()=>!quitting&&!!ga&&sim.connected&&settings.liveGroundTraffic&&settings.traffic&&ctl.plan===flight&&groundAirport()===ga});
    await cruise.tick({user:sim.user,now:Date.now(),maxAi:settings.maxAi,scheduled:terminal.count()+ground.count()+history.count(),blocked:new Set([...blocked,...terminal.claimed(),...ground.claimed(),...history.claimed()]),enabled,
      radiusNm:settings.radiusNm,density:settings.density,
      allowRadio:canUseCruiseRadio(ctl),
      isCurrent:()=>!quitting && sim.connected && sim.user?.onGround===false && settings.liveCruiseTraffic && settings.traffic && ctl.plan===flight});
    const airport=nearbyAirport();
    const chooseEnds=()=>{
      if(!airport)return [];
      // Les arrivées observées peuvent utiliser une piste différente de celle du joueur.
      const all=RW.ends(airport.runways),closed=RW.closedSet(settings.closed,all);
      return all.filter(e=>!closed.has(e.name));
    };
    const ends=chooseEnds(), end=ends[0]||null, endsKey=ends.map(e=>e.name).sort().join(',');
    const nativeAllowed=()=>airport?.icao==='LFBO' ? settings.liveToulouseNative===true : airport?.icao==='LFPG' && settings.liveTerminalNative===true;
    await terminal.tick({user:sim.user,airport,end,ends,now:Date.now(),maxAi:settings.maxAi,scheduled:cruise.count()+ground.count()+history.count(),
      enabled:!!(flight && settings.liveTerminalTraffic && settings.traffic && sim.connected),density:settings.density,radiusNm:settings.radiusNm,
      blocked:new Set([...blocked,...cruise.claimed(),...ground.claimed(),...history.claimed()]),contacts:observedTraffic(settings.traffic,cruise.aircraft(),ground.aircraft(),history.aircraft()),currentUser:()=>sim.user,
      nativeEnabled:nativeAllowed(),nativeAllowed,continuityKey:flight,burstSession:burst.active&&airport?.icao===burst.icao?burst.id:null,
       burstCurrent:()=>{const s=synchronizeBurst();return s.active&&s.id===burst.id&&s.icao===airport?.icao;},scheduledFlights:nativeAllowed() ? mergeFlights(initialSchedules,importedSchedules) : [],airportDb:airports,
      isCurrent:()=>!quitting && sim.connected && sim.user && settings.liveTerminalTraffic && settings.traffic && ctl.plan===flight &&
        airport && end && nearbyAirport()===airport && chooseEnds().map(e=>e.name).sort().join(',')===endsKey});
    // Real observations always have priority. Reserve capacity and remove a
    // simulated historic stand when an actual matching flight is reported.
    const historyMode=settings.historyMode;
    const historyEnd=ha===ctl.dep?ctl.depRwy:ha===ctl.arr?ctl.arrRwy:null;
    const realGround=[...ground.contacts.values()].filter(c=>Date.now()-c.seenAt<=65000);
    const realInbound=(terminal.diagnosticDetected||[]).filter(c=>Date.now()-c.at<=105000);
    const nativeAdmitNow=()=>playerAdmission({phase:ctl.phase,flags:ctl.flags,own:sim.user,airport:ha,net:ctl.taxiNets?.get(ha?.icao),route:ctl.taxiRoute});
    await history.tick({enabled:!!(flight&&settings.historyTraffic&&settings.traffic&&sim.connected),
      airport:ha,user:sim.user,mode:historyMode,motionEnabled:settings.historyMotion===true,movementCurrent:()=>settings.historyMotion===true&&settings.historyMode===historyMode,nativeEnabled:settings.historyNative===true,nativeCurrent:()=>settings.historyNative===true&&settings.historyMode===historyMode&&historyEnd?.name===(ha===ctl.dep?ctl.depRwy:ha===ctl.arr?ctl.arrRwy:null)?.name,nativeAdmit:nativeAdmitNow(),nativeAdmitNow,nativeTaxiAdmit:()=>ctl.phase==='taxi'&&nativeAdmitNow(),nativeContacts:realGround.map(c=>({...c,onGround:true})),airportDb:airports,nativeEnds:{dep:historyEnd,arr:historyEnd},nativeHolds:()=>{try{return historyEnd?(ctl.taxiNets?.get(ha?.icao)?.holdingPoints(historyEnd)||[]).filter(h=>h.hold).map(h=>h.p):[];}catch{return [];}},closed:settings.closed,geometry:()=>ctl.taxiNets?.get(ha?.icao)?.mapGeometry(),taxiRoute:(p,previous,stand)=>{try{return historyEnd&&ctl.taxiNets?.get(ha?.icao)?.historicalTaxiToRunway(p,historyEnd,previous,stand)}catch{return null}},
      maxAi:Math.max(0,settings.maxAi-Math.min(4,Math.floor(settings.maxAi/2))),scheduled:ground.count()+terminal.count()+cruise.count(),density:settings.density,
      blocked:new Set([...blocked,...ground.claimed(),...terminal.claimed(),...cruise.claimed(),...realGround.map(c=>c.callsign),...realInbound.map(c=>c.callsign)]),
      blockedHex:new Set([...realGround,...realInbound].map(c=>c.hex)),contacts:observedTraffic(settings.traffic,ground.aircraft(),terminal.aircraft(),cruise.aircraft()),
      now:Date.now(),currentUser:()=>sim.user,continuityKey:flight,continuityCurrent:()=>!quitting&&sim.connected&&settings.historyNative===true&&settings.historyTraffic&&settings.traffic&&settings.historyMode===historyMode&&ctl.plan===flight,isCurrent:()=>!quitting&&!!ha&&sim.connected&&settings.historyTraffic&&settings.traffic&&ctl.plan===flight&&historyAirport()===ha});
    if(flight&&ctl.plan===flight&&ctl.flightRevision===revision&&sim.connected&&sim.handle===handle)
      chartsTrafficContext={plan:flight,revision,handle};
  } catch (e) { chartsTrafficContext=null;chartsTrafficCache=null;log('trafic : ' + (e.message || e)); } finally { ticking = false; }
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
    const age = Date.now() - sim.user?.at;
    // Un paquet retenu par SimConnect n'est pas une nouvelle position du vol.
    ctl.historyReservation=history?.reservation()||null;
    if (sim.connected && Number.isFinite(age) && age>=0 && age<=4000) {
      const own=sim.user,aircraft=observedAircraft(),plan=ctl.plan,revision=ctl.flightRevision,handle=sim.handle;
      // Strict missed rejoin does not interpret unavailable ADS-B/simulator
      // traffic coverage as a free runway. No additional polling is requested.
      const airport=plan?.dest?.icao, g=ground?.sampleStats, t=terminal?.sampleStats;
      ctl.missedTrafficEvidence=settings.traffic?{airport,
        groundAt:settings.liveGroundTraffic&&g?.airport===airport&&['ok','cooldown'].includes(ground?.status)?g.observedAt:null,
        terminalAt:settings.liveTerminalTraffic&&t?.airport===airport&&['ok','cooldown'].includes(terminal?.status)?t.observedAt:null}:null;
      ctl.tick(own,aircraft);
      if(chartsTrafficContext?.plan===plan&&chartsTrafficContext?.revision===revision&&chartsTrafficContext?.handle===handle&&ctl.plan===plan&&ctl.flightRevision===revision)
        chartsTrafficCache={plan,revision,handle,frame:makeFrame({plan,own,aircraft,enabled:settings.traffic,connected:sim.connected})};
      else chartsTrafficCache=null;
    }
    else {
      chartsTrafficCache=null;
      ctl.missedTrafficEvidence=null;
      liaison?.invalidateLive();
      if (ctl.lastUser) ctl.tick(null, []);
    }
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
  const adsbRows = observedTraffic(settings.traffic,cruise?.rows());
  const terminalRows = observedTraffic(settings.traffic,terminal?.rows());
  const groundRows=observedTraffic(settings.traffic,ground?.rows());
  const historyRows=observedTraffic(settings.traffic,settings.historyTraffic?history?.rows():[]);
  const now=Date.now();
  const trafficDiag=summarizeTraffic([terminal?.diagnostics?.(u,now),cruise?.diagnostics?.(u,now),ground?.diagnostics?.(u,now),history?.diagnostics?.(u,now)],
    {enabled:settings.traffic,connected:sim?.connected,models:fsltlInfo.found,now});
  const frameStats=settings.lowMemory && sim?.framePressure.state();
  const visible = observedAircraft(),burst=synchronizeBurst();
  // Observation-only, distinct from all simulator-confirmed positions. Never passed to ctl.tick, Charts, native traffic or radio.
  const terminalRadar=terminal?.radar.view({user:u,now,key:ctl?.plan,enabled:!!(settings.traffic&&settings.liveTerminalTraffic&&sim?.connected&&ctl?.plan),radiusNm:settings.radiusNm,
    blocked:new Set([ctl?.plan?.callsign,...visible.map(a=>a.callsign),...(terminal?.claimed()||[])].filter(Boolean))})||[];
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
    voice: { ready: voice && voice.ready, error: voice ? voice.error : '', recognition:PTT.context(ctl,settings.lang) },
    traffic: {
      diagnostics:trafficDiag,
      performance: frameStats || null, enabled: settings.traffic,
      sourceSnapshot:liveRunwaySource.diagnostics(visible),
      capacity:{max:settings.maxAi,density:settings.density,ground:ground?.count()||0,terminal:terminal?.count()||0,cruise:cruise?.count()||0,history:history?.count()||0},
      cruise: {enabled:settings.liveCruiseTraffic,status:cruise?.status,confirmed:adsbRows.length,sample:cruise?.sampleSummary||null},
      terminal: {enabled:settings.liveTerminalTraffic,status:terminal?.status,observed:terminal?.observed||0,confirmed:terminalRows.length,vectorConfirmed:visible.filter(a=>a.terminalVector===true).length,vectorStats:terminal?.vectors.stats||null,burst:{...burst,available:!!terminalBurstContext(now)},radarObservations:terminalRadar,sample:terminal?.sampleStats||null},
      ground:{enabled:settings.liveGroundTraffic,icao:ground?.airportIcao||null,status:ground?.status,observed:ground?.observed||0,confirmed:groundRows.length,sample:ground?.sampleStats||null},
      history:{enabled:settings.historyTraffic,mode:settings.historyMode,status:history?.status,icao:history?.airport,date:history?.date,eligible:history?.eligible||0,confirmed:historyRows.length,stats:history?.stats||null},
      fsltl: { found: fsltlInfo.found, count: models.count }, flights: adsbRows.concat(terminalRows,groundRows,historyRows)
    },
    aircraft: visible,
    settings: Object.assign({}, settings, { azureKey: settings.azureKey ? '••••••••' : '', flyItalyCipher:undefined,flyItalyKey:flyItalyKey?'••••••••':'',aeroDataBoxCipher:undefined,aeroDataBoxBudget:undefined,aeroDataBoxKey:aeroDataBoxKey?'••••••••':'' }),
    log: logLines.slice(-40)
  };
}

function createWindow() {
  // Match the existing NSIS AppUserModelID so Windows uses the ATC shortcut/icon, not a generic grouping.
  if (process.platform === 'win32') app.setAppUserModelId('fr.lesailestricolores.atc');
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
  try{if(settings.flyItalyCipher&&safeStorage.isEncryptionAvailable())flyItalyKey=safeStorage.decryptString(Buffer.from(settings.flyItalyCipher,'base64'));}catch{flyItalyKey='';}
  try{if(settings.aeroDataBoxCipher&&safeStorage.isEncryptionAvailable()){const k=safeStorage.decryptString(Buffer.from(settings.aeroDataBoxCipher,'base64'));if(adbKeyValid(k))aeroDataBoxKey=k;}}catch{aeroDataBoxKey='';}
  // micro autorisé pour le bouton « Parler »
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
  voice = new Voice(dataDir()); voice.setKey(settings.azureKey, settings.azureRegion);
  try {
    const saved = JSON.parse(fs.readFileSync(scheduleFile(),'utf8'));
    if (Array.isArray(saved)) importedSchedules = saved.filter(f => f?.id && Number.isFinite(f.dep) && Number.isFinite(f.arr));
  } catch { /* Pas encore de programme importé. */ }
  sim = new Sim();
  loadModels(); saveSettings();
  ctl = new Controller({ liveRunwayEvidence, settings: { lang: settings.lang, closed: settings.closed, hearOthers: settings.hearOthers, copilotMode: settings.copilotMode, traffic:settings.traffic===true, followRealRunways: settings.followRealRunways === true } });
  // Un horaire peut préciser l'origine d'un contact déjà observé, jamais créer un avion.
  const observedModel = c => models.pick(c.airline,c.type || models.usualType(c.airline) || 'A320',c.callsign);
  ground=new GroundTraffic({sim,source:liveGroundSource,model:c=>models.pick(c.airline,c.type,c.callsign,null,{allowForeign:false,exactType:true}),log});
  history=new HistoryTraffic({sim,source:flyItaly,model:c=>models.pick(c.airline,c.type,c.callsign,null,{allowForeign:false,exactType:true}),nativePlan:(f,c)=>plan.writeHistoryNative(path.join(dataDir(),'plans'),f,c),log});
  terminal = new TerminalTraffic({sim,source:liveRunwaySource,model:observedModel,
    vectorModel:c=>models.pick(c.airline,c.type,c.callsign,null,{allowForeign:false,exactType:true}),
    nativePlan:(c,origin,airport,end)=>plan.writeTerminal(path.join(dataDir(),'plans'),c.callsign,origin,airport,end,c),log});
  cruise = new CruiseTraffic({sim,source:liveRunwaySource,model:observedModel,log,
    ...createCruiseRadio(()=>ctl,()=>sim.user,()=>radioEpoch)});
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
  liaison = new Liaison({ ctl, version: app.getVersion(), log, clearanceAudio, isLive:()=>sim.connected, chartsTraffic });
  liaison.onChange = () => push();
  liaison.start();
  // GSX : le poste donné par le sol à l'arrivée est préparé dans GSX
  gsx = new GsxRemote(log);
  gsx.start();
  ctl.on('tx', () => { if (ctl.phase !== 'push') pushStatus = ''; });
  bindPushback(ctl, sim, gsx, settings, text => { pushStatus = text; log('GSX : ' + text); push(); });
  ctl.on('stand', ({ stand, airline }) => {
    if(stand)log('Poste '+stand+' : '+(airline?'préférence Air France (code scène '+airline+')':'affectation libre, aucun poste Air France éligible confirmé'));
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
  // La vue aérienne est un fond cartographique indépendant, jamais une source de navigation ATC.
  ipcMain.handle('airport-photo', (_e, icao) => {
    const apt=ctl?.plan&&[ctl.plan.origin,ctl.plan.dest].find(a=>a.icao===icao);
    if(!apt)return {ok:false,status:'Vue aérienne : chargez un plan SimBrief'};
    return loadAirportPhoto(apt);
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
  ipcMain.handle('say', (e, text, intent, byVoice, scope) => {
    if(byVoice&&(!win||e.sender!==win.webContents||typeof scope!=='string'||scope!==PTT.context(ctl,settings.lang)?.scope))return {error:'Le poste ou la langue a changé. Aucun message transmis ; recommencez.'};
    const r = ctl.pilotSays(String(text || '').slice(0, 300), intent || null, !!byVoice); push(); return r;
  });
  ipcMain.handle('listen', async (e, wav, scope) => {
    if(!win||e.sender!==win.webContents)return {status:'scope-changed'};
    return PTT.recognize({ctl,mode:settings.lang,voice,wav,scope,still:s=>!!win&&e.sender===win.webContents&&PTT.context(ctl,settings.lang)?.scope===s});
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
  ipcMain.handle('terminal-burst',async(event,activate)=>{
    if(!win||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||typeof activate!=='boolean')return {ok:false,reason:'context'};
    if(!activate){liveRunwaySource.stopTerminalBurst('stopped');await terminal.vectors.clear('arrêt demandé');push();return {ok:true,reason:'stopped'};}
    const context=terminalBurstContext();
    if(!context)return {ok:false,reason:'context'};
    const result=liveRunwaySource.startTerminalBurst(context.airport.icao,context.flight);push();return result;
  });
  ipcMain.handle('aerodatabox-test',async(event,icao)=>{
    if(!win||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)return {status:'disabled'};
    return aeroDataBox.test(typeof icao==='string'?icao.trim().toUpperCase():'');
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
    if (['real','sim','density'].includes(n.historyMode)) settings.historyMode=n.historyMode;
    if (['auto', 'fr', 'en'].includes(n.lang)) settings.lang = n.lang;
    if(typeof n.microphoneId==='string')settings.microphoneId=PTT.micId(n.microphoneId);
    if (typeof n.closed === 'string') settings.closed = txt(n.closed, 120);
    const wasFollowing = settings.followRealRunways;
    if(typeof n.flyItalyKey==='string'&&!/^•+$/.test(n.flyItalyKey)){
      const k=n.flyItalyKey.trim();
      if(!k){flyItalyKey='';settings.flyItalyCipher='';flyItaly.reset();}
      else if(k!==flyItalyKey&&/^[A-Za-z0-9._~+\/=-]{8,256}$/.test(k)){
        try{if(!safeStorage.isEncryptionAvailable())throw Error('Chiffrement indisponible');settings.flyItalyCipher=safeStorage.encryptString(k).toString('base64');flyItalyKey=k;flyItaly.reset();}
        catch{log('Clé FlyItalyADSB : chiffrement Windows indisponible, clé non enregistrée');}
      }
    }
    if(typeof n.aeroDataBoxKey==='string'&&!/^•+$/.test(n.aeroDataBoxKey)){
      const k=n.aeroDataBoxKey.trim();
      if(!k){aeroDataBoxKey='';settings.aeroDataBoxCipher='';aeroDataBox.reset();}
      else if(k!==aeroDataBoxKey&&adbKeyValid(k)){
        try{if(!safeStorage.isEncryptionAvailable())throw Error('Chiffrement indisponible');settings.aeroDataBoxCipher=safeStorage.encryptString(k).toString('base64');aeroDataBoxKey=k;aeroDataBox.reset();}
        catch{/* no plaintext fallback and no key in logs */}
      }
    }
    if(typeof n.aeroDataBoxEnabled==='boolean'&&settings.aeroDataBoxEnabled!==n.aeroDataBoxEnabled){settings.aeroDataBoxEnabled=n.aeroDataBoxEnabled;aeroDataBox.reset();}
    for (const k of ['historyTraffic', 'historyMotion', 'historyNative', 'liveGroundTraffic', 'liveTerminalNative', 'liveToulouseNative', 'liveTerminalTraffic', 'liveCruiseTraffic', 'followRealRunways', 'hearOthers', 'myVoice', 'radioEffect', 'traffic', 'copilotMode', 'lowMemory', 'gsxStand', 'gsxPushback', 'testChannel']) if (k in n) settings[k] = !!n[k];
    if (n.ptt && typeof n.ptt === 'object') settings.ptt = { kind: n.ptt.kind === 'pad' ? 'pad' : 'key', code: txt(n.ptt.code || 'Space', 30), pad: num(n.ptt.pad, -1, 16, -1), button: num(n.ptt.button, -1, 64, -1) };
    if ('radiusNm' in n) settings.radiusNm = num(n.radiusNm, 10, 150, settings.radiusNm);
    if ('maxAi' in n) settings.maxAi = num(n.maxAi, 1, 60, settings.maxAi);
    if ('density' in n) settings.density = num(n.density, 0, 100, settings.density);
    voice.setKey(settings.azureKey, settings.azureRegion);
    if(!settings.traffic||!settings.liveGroundTraffic||!settings.liveTerminalTraffic)liveRunwaySource.setSharedAirport(null);
    if(!settings.traffic||!settings.liveTerminalTraffic){liveRunwaySource.stopTerminalBurst('context');void terminal.vectors.clear('mode terminal désactivé');}
    sim.setTrafficFrames(settings.lowMemory);
    ctl.setSettings({ lang: settings.lang, closed: settings.closed, hearOthers: settings.hearOthers, copilotMode: settings.copilotMode, traffic:settings.traffic===true, followRealRunways: settings.followRealRunways === true });
    if (wasFollowing !== settings.followRealRunways) {
      runwayEpoch++;
      if (!settings.followRealRunways) { liveRunwayEvidence.reset(); ctl.observedSelection = {}; }
    }
    saveSettings();
    return state();
  });

  createWindow();
  sim.on('status', (s) => { if (!s.connected) { liveRunwaySource.stopTerminalBurst('context');liveRunwaySource.setSharedAirport(null); chartsTrafficContext=null; chartsTrafficCache=null; cruise.reset(); terminal.reset(); ground.reset(); history.reset(); runwayEpoch++; liveRunwayEvidence.reset(); } if (s.connected !== lastSimConnected) { lastSimConnected = s.connected; log(s.connected ? 'MSFS 2024 connecté' : 'En attente de MSFS 2024'); } if (s.connected && settings.simbriefUser && !ctl.plan && !planCancelled) loadPlan(); push(); });
  sim.setTrafficFrames(settings.lowMemory);
  sim.start();
  if (settings.simbriefUser || process.env.ATC_DEMO_OFP) loadPlan();
  sim.on('status', (s) => {
    if (!s.connected) {
      taxiSceneEpoch++; taxiFailed.clear(); ctl.invalidateTaxiScene(); liaison?.invalidateLive();
      arrivalNavEpoch++;
      if(ctl.arr){delete ctl.arr.navStars;delete ctl.arr.navApproaches;delete ctl.arr.navMissed;ctl.invalidateMissedProcedure();ctl.setAirports(null,ctl.arr);}
    }
    else if(ctl.arr)loadArrivalNav(ctl.arr);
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
  if (quitting || !cruise || !terminal) return;
  e.preventDefault(); quitting = true;
  try { await Promise.race([Promise.all([cruise.clear(),terminal.clear(),ground.clear(),history.clear()]), new Promise((r) => setTimeout(r, 2000))]); } catch (err) { /* rien */ }
  try { sim.stop(); } catch (err) { /* rien */ }
  app.quit();
});
app.on('window-all-closed', () => app.quit());

