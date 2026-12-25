'use strict';
// Le contrôleur : suit votre vol de la porte à la porte (Prévol, Sol, Tour, Départ, Contrôle, Approche, Tour, Sol),
// répond à vos demandes, donne les instructions au bon moment, range tout le monde sur la piste
// et parle aussi aux avions IA autour de vous (sur la même fréquence).
const { EventEmitter } = require('events');
const geo = require('./geo');
const P = require('./phrases');
const fir = require('./fir');
const { nextCenter } = require('./next-center');
const descent = require('./descent');
const cdgInitial = require('./cdg-initial');
const lilleInitial=require('./lille-initial');
const haneda = require('./haneda');
const approach = require('./approach');
const goAround = require('./go-around');
const missedNav=require('./missed-approach-navdata');
const { sequence: sequenceArrival, order: arrivalOrder, aligned: alignedArrival, sceneAxes: arrivalSceneAxes } = require('./arrival-sequence');
const { vector: spacingVectorPlan } = require('./spacing-vector');
const { publishedInitialClimb } = require('./departure-climb');
const { runway, procedure } = require('./simbrief');
function speakSid(id, lang) {
  return id.replace(/(\d+)([A-Z]?)$/, (_, n, l) => ' ' + P.digits(n, lang) + (l ? ' ' + ATIS.LETTERS[l.charCodeAt(0)-65] : ''));
}
const RW = require('./runways');
const { eligibleRunway } = require('./live-runway-evidence');
const pilot = require('./pilot');
const { checkinLevel } = require('./checkin-level');
const { radioGreeting } = require('./radio-greeting');
const { groundConflict } = require('./ground-conflict');
const trafficRadio = require('./traffic-radio');
const ATIS = require('./atis');
const { TaxiNet, viaPhrase, sayName, parkingRadius } = require('./taxi');
const { progress: taxiProgress, crossingWatch } = require('./taxi-crossing');

// centres de contrôle (France : le plus proche ; ailleurs : par pays)
const ACC_FR = [['Paris', 48.9, 2.4], ['Reims', 49.3, 4.6], ['Brest', 48.2, -3.5], ['Bordeaux', 44.8, -0.6], ['Marseille', 43.6, 5.1]];
const ACC = { EG: 'London', ED: 'Langen', EB: 'Brussels', EH: 'Amsterdam', LS: 'Swiss', LE: 'Madrid', LI: 'Roma', LP: 'Lisboa', EI: 'Shannon',
  LO: 'Wien', LK: 'Praha', EP: 'Warszawa', EK: 'Copenhagen', ES: 'Sweden', EN: 'Norway', EF: 'Helsinki', LG: 'Athinai', LT: 'Ankara',
  GM: 'Casablanca', DA: 'Alger', DT: 'Tunis', LX: 'Gibraltar', LM: 'Malta', EL: 'Luxembourg', LJ: 'Ljubljana', LD: 'Zagreb', LH: 'Budapest' };

const PHASE_LABEL = {
  noplan: 'Pas de plan', gate: 'À la porte', cleared: 'Clearance reçue', push: 'Repoussage', taxi: 'Roulage', holding: 'Point d’arrêt',
  takeoff: 'Décollage', departure: 'Départ', climb: 'Montée', cruise: 'Croisière', descent: 'Descente', approach: 'Approche',
  final: 'Finale', landed: 'Atterri', parking: 'Roulage vers le parking', done: 'Arrivé'
};

function squawkFor(seed) {
  let h = 7; for (const c of String(seed)) h = (h * 33 + c.charCodeAt(0)) >>> 0;
  for (;;) {
    const code = [0, 1, 2, 3].map((i) => (h >>> (i * 3)) & 7).join('');
    if (!['7500', '7600', '7700', '2000', '1200', '7000', '0000'].includes(code) && code[0] !== '0') return code;
    h = (h * 1103515245 + 12345) >>> 0;
  }
}

// SIA AIP France AD 2 LFBD.18. MSFS peut fournir les anciens canaux 129.875 et 121.200.
const LFBD_APPROACH_NAMES = new Map([
  [119.275, 'Aquitaine'], [126.730, 'Aquitaine'], [129.875, 'Aquitaine'], [129.880, 'Aquitaine'],
  [121.200, 'Mérignac'], [121.205, 'Mérignac']
]);

class Controller extends EventEmitter {
  constructor(opts) {
    super();
    const o = opts || {};
    this.settings = Object.assign({ lang: 'auto', closed: '', hearOthers: true, copilotMode: false }, o.settings || {});
    this.liveRunwayEvidence = o.liveRunwayEvidence || null;
    this.now = o.now || (() => Date.now());
    this.delay = o.delay == null ? 2500 : o.delay; // temps de réponse du contrôleur (ms)
    this.copilotDelay = o.copilotDelay == null ? 900 : o.copilotDelay; // temps de réaction du copilote après la fin du message (ms)
    this.speechMsPerChar = o.speechMsPerChar == null ? 70 : o.speechMsPerChar; // durée de parole estimée du contrôleur
    this.reset();
  }

  reset() {
    this.flightRevision = (this.flightRevision || 0) + 1;
    // Une rotation ne réutilise ni la dernière trame, ni le trajet au sol de la précédente.
    this.lastUser = null; this.aircraft = []; this.taxiRunway = null; this.missedTrafficEvidence=null;
    for (const t of this.timers || []) clearTimeout(t); // réponses en attente du vol précédent : annulées
    this.manualSid = null; this.manualRunways = {}; this.clearanceDeparture = null; this.clearancePlan = null; this.plan = null; this.descentProfile = null; this.dep = null; this.arr = null;
    this.centerCur = null; this.centerChannel = null; this.centerAt = 0;
    this.phase = 'noplan'; this.station = 'clearance'; this.stationApt = null; this.stationAptKey = 'dep'; // nouveau vol : on repart du prévol du départ
    clearTimeout(this.copilotTimer);
    this.depRwy = null; this.arrRwy = null; this.observedSelection = {}; this.simbriefSelection = {}; this.squawk = null; this.initialAlt = null; this.clearedLevel = null; this.clearedFt = null;
    this.expect = null; this.lastToUser = null; this.timers = []; this.flags = {};
    this.arrivalSpacing = null;
    this.spacingVector = null;
    this.cdgArrival = null; this.cdgFinalClearance=null;
    this.departureTrafficWatch = { runway: null, blocked: new Map(), lost: new Set() };
    this.stepIdx = 0; this.aiState = new Map(); this.lastAi = 0; this.lastUserTx = 0; this.queue = [];
    this.holds = new Map(); this.log = []; this.taxiRoute = null; this.mapInstruction = null;
    this.taxiNets = this.taxiNets || new Map(); // réseau de roulage par aéroport (gardé d'un vol à l'autre)
    this.metars = this.metars || {}; this.letters = this.letters || new ATIS.Letters(); this.atisAck = {};
  }
  // annulation du vol par le pilote : plus de plan, plus de contrôle, plus de réponses en attente
  cancel() { const cs = this.plan && this.plan.callsign; this.reset(); return cs; }
  setSettings(s) { Object.assign(this.settings, s || {}); }

  // ---------- plan et aéroports ----------
  setPlan(plan) {
    const previous = this.plan;
    // Un OFP régénéré, même avec le même indicatif et les mêmes aéroports,
    // constitue une autre rotation. Sans date, ne conserver que le même dossier de route.
    const keep = previous && plan && previous.callsign === plan.callsign &&
      previous.origin.icao === plan.origin.icao && previous.dest.icao === plan.dest.icao &&
      (previous.generatedAt || null) === (plan.generatedAt || null) &&
      (previous.generatedAt != null || JSON.stringify([previous.route,previous.origin.runway,previous.dest.runway,previous.sid,previous.star]) ===
        JSON.stringify([plan.route,plan.origin.runway,plan.dest.runway,plan.sid,plan.star]));
    const protectingMissed=!keep&&previous&&plan&&previous.callsign===plan.callsign&&previous.origin.icao===plan.origin.icao&&
      previous.dest.icao===plan.dest.icao&&this.lastUser?.onGround===false&&
      (this.flags.missed?.strict||this.flags.missedStrictRejoin);
    if(protectingMissed){
      // A regenerated same-aircraft OFP in flight cannot silently end a missed approach.
      this.invalidateMissedProcedure();this.flightRevision++;this.manualSid=null;this.plan=plan;
    }
    else if (!keep) { this.reset(); this.plan = plan; this.squawk = squawkFor(plan.callsign + plan.origin.icao + plan.dest.icao); this.phase = 'gate'; }
    else {
      if(previous.dest.runway!==plan.dest.runway||previous.dest.approach!==plan.dest.approach)this.invalidateMissedProcedure();
      this.manualSid = null; this.plan = plan;
    }
    this.descentProfile = descent.profile(plan,this.arr);
  }
  setAirports(dep, arr) { if (dep) this.dep = dep; if (arr) { this.arr = arr; if(this.plan)this.descentProfile=descent.profile(this.plan,arr); } }
  // FMC confirmation is a pilot report, never a SimBrief or GPS assumption.
  invalidateMissedProcedure(){
    delete this.flags.missedConfirmation;
    if(this.flags.missed?.strict){this.flags.missed.procedure=null;this.flags.missed.completed=false;}
    if(this.flags.missedStrictRejoin){
      this.flags.missed=this.flags.missedStrictRejoin;
      this.flags.missed.procedure=null;this.flags.missed.completed=false;
      this.flags.ilsPending=false;this.flags.ilsReady=false;this.expect=null;
      delete this.flags.missedStrictRejoin;delete this.flags.missedRejoin;
    }
  }
  missedProfiles(){
    return missedNav.profiles(this.arr,this.plan,this.arrRwy?.name).filter(p=>this.now()-p.dataAt>=0&&this.now()-p.dataAt<12*3600000);
  }
  missedProfile(identity=this.flags.missed?.procedure?.identity||this.flags.missedStrictRejoin?.procedure?.identity||this.flags.missedConfirmation?.identity){
    return this.missedProfiles().find(p=>p.identity===identity)||null;
  }
  missedConfirmed(){
    const p=this.missedProfile(),s=this.flags.missedConfirmation;
    return p&&s&&s.identity===p.identity&&s.dataAt===p.dataAt&&s.revision===this.flightRevision&&
      this.now()-s.at>=0&&this.now()-s.at<15*60000?p:null;
  }
  missedFresh(user=this.lastUser){
    const t=user?.at??user?.seenAt;
    return user?.onGround===false&&Number.isFinite(t)&&t<=this.now()+1000&&this.now()-t<=8000&&Number.isFinite(user.ialt);
  }
  missedEvidenceFresh(kind){
    const e=this.missedTrafficEvidence,now=this.now(),t=e?.[kind+'At'];
    return this.settings.traffic===true&&e?.airport===this.plan?.dest.icao&&Number.isFinite(t)&&now-t>=0&&now-t<=17000;
  }
  // An approach clearance is not a landing clearance. Ground polling begins
  // inside 8 NM; require terminal evidence at rejoin and ground evidence
  // separately before authorizing landing.
  missedTrafficFresh(){return this.missedEvidenceFresh('terminal');}
  missedGroundFresh(){return this.missedEvidenceFresh('ground');}
  confirmMissedFmc(identity){
    const p=this.missedProfile(identity);
    if(!p||!this.missedFresh()||!this.phaseIs('approach','final')||this.flags.missed)return false;
    this.flags.missedConfirmation={identity:p.identity,dataAt:p.dataAt,revision:this.flightRevision,at:this.now()};
    return true;
  }
  confirmMissedDone(){
    const m=this.flags.missed,p=this.missedProfile();
    if(!m?.strict||m.stage!=='rejoin'||!m.procedure||!p||p.identity!==m.procedure.identity||p.dataAt!==m.procedure.dataAt||
      !m.terminalSeen||!this.missedFresh()||this.station!=='approach'||this.flags.needCheckin)return false;
    m.completed=true;return true;
  }
  // réseau de roulage lu dans le simulateur
  setTaxi(icao, raw) {
    const apt = [this.dep, this.arr].find((a) => a && a.icao === icao);
    try { const n = new TaxiNet(raw, apt && apt.runways); if (n.ok) {
      this.taxiNets.set(icao, n);
      if (this.phase === 'taxi' && icao === this.plan?.origin.icao && this.lastUser &&
          !this.taxiRoute && this.depRwy && this.depRwy.name === this.taxiRunway) {
        const r = n.toRunway(this.lastUser, this.depRwy);
        if (r) {
          this.taxiRoute = { points: [this.lastUser, ...r.points], via: r.via, to: 'piste ' + this.taxiRunway, source: 'msfs', scenePoints:r.points, sceneNames:r.names, holdingConfirmed:r.holdingConfirmed, crossings:r.crossings };
          if (r.via?.length) this.sendMap('taxi to holding point runway ' + this.taxiRunway, r.via);
        }
      }
    } } catch (e) { /* réseau illisible : roulage sans « via » */ }
  }
  taxiNet(aptKey) { const apt = this.aptFor(aptKey); return apt ? this.taxiNets.get(apt.icao) : null; }

  invalidateTaxiScene() {
    this.taxiNets.clear();
    this.taxiRoute = null; this.mapInstruction = null;
    delete this.flags.parkedSince; delete this.flags.parkedSample; delete this.flags.crossingWatch;
  }

  lang(where) {
    const l = this.settings.lang;
    if (l === 'fr' || l === 'en') return l;
    // sans lieu précisé : la langue du poste qu'on a en ce moment (approche de Heathrow = anglais, même venant de Paris)
    let apt = where;
    if (!apt) {
      if (this.station === 'center') apt = this.centerIcao(this.centerCur || this.centerName(this.lastUser));
      else { const a = this.aptFor(this.stationAptKey || 'dep'); apt = a && a.icao; }
    }
    apt = apt || this.stationApt || (this.plan && this.plan.origin.icao) || '';
    return /^LF/.test(apt) ? 'fr' : 'en';
  }

  aptFor(which) { return which === 'arr' ? this.arr : this.dep; }
  freqOf(apt, role) {
    if (!apt || !apt.freqs) return null;
    // À LFBD, Aquitaine assure l’approche principale ; Mérignac intervient sur instruction.
    if (role === 'approach' && apt.icao === 'LFBD') {
      const primary = apt.freqs.find(f => f.type === 'approach' && (f.mhz === 119.275 || f.mhz === 129.880 || f.mhz === 129.875));
      if (primary) return primary;
      const aquitaine = apt.freqs.find(f => f.type === 'approach' && (LFBD_APPROACH_NAMES.get(f.mhz) === 'Aquitaine' || P.stationBase(f.name) === 'Aquitaine'));
      if (aquitaine) return aquitaine;
    }
    const order = { clearance: ['clearance', 'ground', 'tower'], ground: ['ground', 'tower'], tower: ['tower', 'ctaf', 'unicom'],
      departure: ['departure', 'approach'], approach: ['approach', 'departure'] }[role] || [role];
    for (const t of order) { const f = apt.freqs.find((x) => x.type === t); if (f) return f; }
    return null;
  }
  baseOf(apt) {
    if (!apt) return '';
    const f = apt.freqs && apt.freqs.find((x) => x.name && !/atis/i.test(x.name));
    return P.stationBase((f && f.name) || apt.name || apt.icao) || apt.icao;
  }
  centerName(pos) {
    const known = fir.centerAt(pos);
    if (known) return known;
    if (this.centerCur) return this.centerCur;
    const icao = (this.plan && (pos && this.arr && geo.nm(pos, this.arr) < geo.nm(pos, this.dep || this.arr) ? this.plan.dest.icao : this.plan.origin.icao)) || '';
    if (/^LF/.test(icao) && pos) {
      const list = ACC_FR.map(([n, la, lo]) => ({ n, d: geo.nm(pos, { lat: la, lon: lo }) })).sort((a, b) => a.d - b.d);
      // on garde le centre actuel tant qu'un autre n'est pas nettement plus proche (pas de va-et-vient à la frontière)
      const cur = this.centerCur && list.find((x) => x.n === this.centerCur);
      if (cur && cur.d - list[0].d < 20) return cur.n;
      return list[0].n;
    }
    return ACC[icao.slice(0, 2)] || '';
  }
  // un aéroport du pays d'un centre (pour savoir quelle langue il parle)
  centerIcao(name) {
    const id = fir.centerId(name);
    if (id) return id;
    if (ACC_FR.some(([n]) => n === name)) return 'LFFF';
    const p = this.plan;
    for (const icao of p ? [p.dest.icao, p.origin.icao] : []) if (ACC[String(icao).slice(0, 2)] === name) return icao;
    const pre = Object.keys(ACC).find((k) => ACC[k] === name);
    return pre ? pre + 'XX' : undefined;
  }
  stationInfo(role, aptKey, pos) {
    const apt = this.aptFor(aptKey);
    const lang = this.lang(apt ? apt.icao : undefined);
    if (role === 'center') {
      const n = pos ? this.centerName(pos) : this.centerCur || this.centerName(this.lastUser);
      // langue du centre : celle de son pays (London Control en anglais, Paris Contrôle en français)
      const lang = this.lang(this.centerIcao(n));
      const freq = pos ? fir.frequency(n,pos) : this.centerChannel;
      const combined = fir.combinedInfo(n,freq);
      const callSign = combined?.name || (n === 'Shanwick Oceanic' && freq === 127.9 ? 'Shanwick Radio' : n);
      return { role, apt: null, base: n, name: n ? (/Oceanic|Radio|Radar|Control|Contrôle|OAC/i.test(callSign) ? callSign : P.station(callSign, 'center', lang)) : (lang === 'fr' ? 'Contrôle' : 'Center'), freq, lang, freqSource: combined?.source || (freq ? 'Canal documenté' : null) };
    }
    const f = this.freqOf(apt, role);
    let base = f?.type === role ? P.stationBase(f.name) : '';
    if (apt?.icao === 'LFBD') {
      if (['tower', 'ground', 'clearance'].includes(role)) base = 'Mérignac';
      if (role === 'approach') base = LFBD_APPROACH_NAMES.get(f?.mhz) || base || 'Mérignac';
    }
    return { role, apt: apt && apt.icao, name: P.station(base || this.baseOf(apt), role, lang), freq: f ? f.mhz : null, lang, freqSource: f ? (f.source === 'ourairports' ? 'OurAirports (secours, simulation)' : 'MSFS') : null };
  }
  current(pos) { return this.stationInfo(this.station, this.stationAptKey || 'dep', this.station === 'center' && this.centerCur ? null : pos); }

  // pistes en service : celle du départ est figée dès la clairance, celle de l'arrivée dès l'approche
  // météo d'un aéroport : celle du simu si vous y êtes (au sol ou très près et bas), sinon le METAR réel
  setMetar(icao, m) { if (icao) this.metars[String(icao).toUpperCase()] = m || null; }
  weather(which) {
    const apt = this.aptFor(which); if (!apt) return null;
    const u = this.lastUser;
    const near = u && geo.nm(u, apt) < (u.onGround ? 5 : 15) && (u.onGround || (u.agl != null && u.agl < 3000));
    if (near && u.wind) return { wind: u.wind, temp: u.wx && u.wx.temp, qnh: u.wx && u.wx.qnh, visKm: u.wx && u.wx.visKm, cavok: false, clouds: [], source: 'simu' };
    const m = this.metars[apt.icao];
    if (m) return Object.assign({ source: 'metar' }, m);
    return null;
  }
  // pistes en service : celle du départ est figée dès la clairance, celle de l'arrivée dès l'approche
  observedRunway(apt, role, wind, closed) {
    if (!this.settings.followRealRunways || !apt || !this.liveRunwayEvidence) return null;
    const obs = this.liveRunwayEvidence.get(apt.icao, role, this.now());
    const end = eligibleRunway(apt, obs, wind, closed);
    return end ? { end, obs } : null;
  }
  runwayChoiceFlight() {
    const p = this.plan;
    return p ? JSON.stringify([p.callsign, p.origin.icao, p.dest.icao, p.generatedAt || null]) : null;
  }

  runwayChoiceLocked(role) {
    if (role === 'dep') return (!!this.clearanceDeparture?.rwy && !this.departureClosed()) || !this.phaseIs('gate','cleared');
    if (!this.arrivalRunway() && this.phaseIs('gate','cleared','push','taxi','holding','takeoff','departure','climb','cruise','descent','approach')) return false;
    return !!(this.flags.arrivalCommittedRunway || this.flags.arrivalBriefRunway || this.flags.trackerArrival ||
      this.flags.ilsPending || this.flags.ilsReady) ||
      !this.phaseIs('gate','cleared','push','taxi','holding','takeoff','departure','climb','cruise','descent');
  }

  openRunwayEnds(role) {
    const all = RW.ends(this.aptFor(role)?.runways);
    const closed = RW.closedSet(this.settings.closed, all);
    return all.filter(end => !closed.has(end.name));
  }

  manualRunway(role) {
    const selected = this.manualRunways[role];
    if (!selected) return null;
    const valid = this.aptFor(role)?.icao === selected.icao &&
      this.openRunwayEnds(role).find(end => end.name === selected.name);
    if (!valid) delete this.manualRunways[role];
    return valid || null;
  }

  runwayChoices() {
    const flight = this.runwayChoiceFlight();
    if (!flight) return null;
    const sources = this.explainObservedRunways();
    return Object.fromEntries(['dep', 'arr'].map(role => {
      const apt = this.aptFor(role), wx = this.weather(role), wind = wx?.wind;
      const speed = Number.isFinite(wind?.kt) && wind.kt >= 0 ? wind.kt : null;
      const dir = !wind?.vrb && Number.isFinite(wind?.dir) ? wind.dir : null;
      const ends = this.openRunwayEnds(role);
      return [role, { flight, icao: apt?.icao, locked: this.runwayChoiceLocked(role),
        active: sources?.[role]?.runway || null, source: sources?.[role]?.source || 'unavailable',
        manual: this.manualRunway(role)?.name || null,
        wind: speed == null ? null : { kt: speed, dir, gust: wind.gust || null, source: wx.source },
        ends: ends.map(end => ({ name: end.name, m: Math.round(end.lengthM),
          face: speed === 0 ? 0 : dir == null || speed == null ? null : Math.round(RW.headwind(end, wind)),
          cross: speed === 0 ? 0 : dir == null || speed == null ? null :
            Math.round(Math.abs(speed * Math.sin((dir - end.hdg) * Math.PI / 180))) })) }];
    }));
  }

  setRunwayChoice(role, flight, choice) {
    if (!['dep','arr'].includes(role) || !this.plan || flight !== this.runwayChoiceFlight())
      return { ok:false, error:'Le vol a changé. Vérifie le plan chargé.' };
    if (this.runwayChoiceLocked(role))
      return { ok:false, error:'Le choix manuel est verrouillé à cette phase du vol.' };
    const apt = this.aptFor(role);
    const ends = this.openRunwayEnds(role);
    if (!apt || !ends.length || typeof choice !== 'string' || (choice && !ends.some(end => end.name === choice)))
      return { ok:false, error:'Cette piste est indisponible ou fermée.' };
    if (choice) this.manualRunways[role] = { icao: apt.icao, name: choice };
    else delete this.manualRunways[role];
    this.runways();
    if (role === 'dep' && this.manualSid?.rwy !== this.depRwy?.name) this.manualSid = null;
    return { ok:true };
  }

  usableRunway(role, value) {
    const name = runway(value);
    if (!name) return false;
    const all = RW.ends(this.aptFor(role)?.runways);
    // Même hors ligne, une fermeture explicitement saisie est opposable.
    // Le seuil réciproque ne peut être déduit que lorsque la scène le confirme.
    const explicitlyClosed = [].concat(this.settings.closed || []).flatMap(x=>String(x).toUpperCase().split(/[\s,;/]+/)).includes(name);
    return !explicitlyClosed && !RW.closedSet(this.settings.closed, all).has(name) &&
      (!all.length || all.some(end => end.name === name));
  }

  plannedRunwayName(role) {
    const planned = role === 'dep' ? this.plan?.origin?.runway : this.plan?.dest?.runway;
    return this.usableRunway(role, planned) ? runway(planned) : '';
  }

  plannedOpenRunway(role) {
    const name = this.plannedRunwayName(role);
    return this.openRunwayEnds(role).find(end => end.name === name) || null;
  }

  arrivalRunway() {
    const name = this.arrRwy?.name;
    return name && this.usableRunway('arr', name) ? name : (!name ? this.plannedRunwayName('arr') : '');
  }

  explainObservedRunways() {
    if (!this.plan) return null;
    return Object.fromEntries(['dep', 'arr'].map(role => {
      const used = this.observedSelection[role];
      const locked = role === 'dep' ? !!this.clearanceDeparture?.rwy
        : !!(this.flags.arrivalCommittedRunway || this.flags.arrivalBriefRunway);
      const value = role === 'dep' ? this.departureRunway() : this.arrivalRunway();
      const selected = this.usableRunway(role, value) ? value : null;
      const confirmed = role === 'dep' ? this.clearanceDeparture : this.flags.trackerArrival;
      if (selected && confirmed?.rwy === selected && confirmed.source) {
        return [role, {source: confirmed.source, runway: selected, locked, count: used?.count, at: used?.at}];
      }
      const recent = used && this.now() - used.at <= 4 * 60 * 1000;
      if (this.manualRunways[role]?.name === selected && selected) return [role, { source: 'manual', runway: selected, locked }];
      return [role, used?.runway === selected && (recent || locked)
        ? { source: 'observed', runway: used.runway, count: used.count, at: used.at, locked }
        : selected && (this.simbriefSelection[role] === selected || (!used && this.plannedRunwayName(role) === selected)) ? { source: 'simbrief', runway: selected, locked }
        : { source: 'unavailable', locked }];
    }));
  }
  runwayAssignment(role) {
    const row = this.explainObservedRunways()?.[role];
    if (!row?.runway) return null;
    const issued = role === 'dep' ? this.clearanceDeparture : this.flags.trackerArrival;
    const confirmed = issued?.rwy === row.runway && this.usableRunway(role, row.runway);
    return { runway: row.runway, source: confirmed && issued.source ? issued.source : row.source,
      status: confirmed ? (role === 'dep' ? 'cleared' : issued.status) : 'planned',
      reason: confirmed ? issued.reason || null : null, previous: confirmed ? issued.previous || null : null };
  }

  runways() {
    const closed = this.settings.closed;
    const cleared = this.clearanceDeparture?.rwy;
    if (cleared) {
      // La prévision (vent/Max) n'est plus une source d'affectation après clairance.
      this.depRwy = RW.ends(this.dep?.runways || []).find(r => r.name === cleared) ||
        (this.depRwy?.name === cleared ? this.depRwy : null);
    } else if (this.dep && this.dep.runways && (!this.depRwy || this.phaseIs('gate', 'cleared', 'push'))) {
      const w = this.weather('dep'), wind = w?.wind?.dir != null ? w.wind : null;
      const manual = this.manualRunway('dep');
      const observed = !manual && this.observedRunway(this.dep, 'dep', wind, closed);
      const planned = this.plannedOpenRunway('dep');
      this.depRwy = manual || observed?.end || planned || null;
      this.observedSelection.dep = observed?.obs || null;
      this.simbriefSelection.dep = !manual && !observed && planned?.name===this.depRwy?.name ? planned?.name || null : null;
    }
    if (this.arr && this.arr.runways && (!this.arrRwy || this.phaseIs('gate', 'cleared', 'push', 'taxi', 'holding', 'takeoff', 'departure', 'climb', 'cruise', 'descent'))) {
      const w = this.weather('arr');
      const wind = Number.isFinite(w?.wind?.dir) && Number.isFinite(w?.wind?.kt) ? w.wind : null;
      const all = RW.ends(this.arr.runways);
      const shut = RW.closedSet(closed, all);
      const manual = this.manualRunway('arr');
      const observed = !manual && this.observedRunway(this.arr, 'arr', wind, closed);
      const planned = this.plannedOpenRunway('arr');
      const candidate = manual || observed?.end || planned;
      const wasLocked = this.flags.arrivalCommittedRunway || this.flags.arrivalBriefRunway;
      this.arrRwy = manual || this.stableArrivalRunway(all, shut, candidate);
      if (manual) this.observedSelection.arr = null;
      else if (observed && this.arrRwy?.name === observed.end.name) this.observedSelection.arr = observed.obs;
      else if (!wasLocked || wasLocked !== this.arrRwy?.name) this.observedSelection.arr = null;
      if (manual || (observed && this.arrRwy?.name===observed.end.name)) this.simbriefSelection.arr=null;
      else if (!observed && planned?.name===this.arrRwy?.name && candidate?.name===planned?.name &&
               this.observedSelection.arr?.runway!==this.arrRwy?.name) this.simbriefSelection.arr=planned?.name || null;
      else if (!wasLocked || wasLocked!==this.arrRwy?.name) this.simbriefSelection.arr=null;
    }
  }

  stableArrivalRunway(all, shut, candidate) {
    const next = candidate?.name && !shut.has(candidate.name) ? candidate : null;
    const locked = this.flags.arrivalCommittedRunway || this.flags.arrivalBriefRunway;
    if (!locked) return next;
    const current = all.find(end => end.name === locked && !shut.has(end.name));
    if (current) return current;
    if (next) this.flags.arrivalCommittedRunway = next.name;
    return next;
  }

  // ---------- ATIS ----------
  atis(which) {
    if (!this.plan) return null;
    this.runways();
    const apt = this.aptFor(which);
    const icao = apt ? apt.icao : (which === 'arr' ? this.plan.dest.icao : this.plan.origin.icao);
    const lang = this.lang(icao);
    const rwy = which === 'arr' ? this.arrivalRunway() : this.departureRunway();
    const letter = this.letters.get(icao, (this.lastUser && this.lastUser.simTime) || this.now(), rwy);
    const f = apt && apt.freqs && apt.freqs.find((x) => x.type === 'atis');
    const closedPairs = [...new Set(RW.ends((apt && apt.runways) || []).filter((e) => RW.closedSet(this.settings.closed, RW.ends(apt.runways)).has(e.name)).map((e) => e.pair))];
    const name = apt ? (P.stationBase(apt.name) || icao) : icao;
    const b = ATIS.build({ lang, name, letter, now: (this.lastUser && this.lastUser.simTime) || this.now(), depRwy: which === 'dep' ? rwy : null,
      arrRwy: which === 'arr' ? rwy : null, closed: closedPairs, wx: this.weather(which) || {} });
    return Object.assign(b, { icao, which, lang, freq: f ? f.mhz : null, station: name + ' ATIS', source: (this.weather(which) || {}).source || 'aucune' });
  }
  heardAtis(which) { const a = this.atis(which); if (a) { this.flags.atisHeard = Object.assign({}, this.flags.atisHeard, { [which]: a.letter }); } return a; }
  atisPart(which, lang) {
    const a = this.atis(which); if (!a) return [];
    const w = this.weather(which);
    const fr = lang === 'fr';
    const out = [fr ? `information ${a.letter} en vigueur` : `information ${a.letter} is current`];
    if (w && w.qnh) out.push(',', { text: `QNH ${w.qnh}`, say: `QNH ${P.digits(String(w.qnh), lang)}` });
    out.push(',');
    return out;
  }
  handoff(role, aptKey) { this.station = role; this.stationAptKey = aptKey; this.flags.needCheckin = true; }
  // passage d'un centre de contrôle au suivant en route (Bordeaux → Paris → London…)
  centerHandoff(user) {
    if (this.station !== 'center' || !this.centerCur || this.expect || this.flags.needCheckin) return false;
    if (this.now() - (this.centerAt || 0) < 90000) return false;
    const next = this.stationInfo('center', null, user);
    if (!next.base || (next.base === this.centerCur && (!next.freq || next.freq === this.centerChannel))) return false;
    const cur = this.current();
    const fr = cur.lang === 'fr';
    this.say('center', null, [fr ? `contactez ${next.name}` : `contact ${next.name}`, next.freq ? P.freq(next.freq, fr ? 'fr' : 'en') : '', ',', fr ? 'au revoir' : 'good day']);
    this.centerCur = next.base; this.centerChannel = next.freq; this.centerAt = this.now();
    this.handoff('center', null);
    return true;
  }
  // « MARSEILLE PROVENCE » → « Marseille » (nom de ville dit à la radio)
  city(which) {
    const p = this.plan && (which === 'dest' ? this.plan.dest : this.plan.origin);
    const apt = which === 'dest' ? this.arr : this.dep;
    const names = { LFPG: 'Paris Charles de Gaulle', LFPO: 'Paris Orly', EGLL: 'London Heathrow', EGKK: 'London Gatwick', KJFK: 'New York Kennedy', KLAX: 'Los Angeles', KSFO: 'San Francisco' };
    if (p && names[p.icao]) return names[p.icao];
    const raw = (p && p.name) || (apt && apt.name) || (p && p.icao) || '';
    const w = String(raw).replace(/[-–/(),]/g, ' ').trim().split(/\s+/)[0] || '';
    return /^[A-Z0-9]{4}$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  }
  phaseIs(...p) { return p.includes(this.phase); }

  // ---------- émission des messages ----------
  // kind : 'atc' (contrôleur vers vous), 'me' (vous), 'atc-ai' (contrôleur vers un avion IA), 'ai' (pilote IA)
  tx(kind, station, msg, extra) {
    const m = Object.assign({ kind, station: station.name, role: station.role, freq: station.freq, lang: station.lang, text: msg.text, say: msg.say, at: this.now() }, extra || {});
    this.log.push(m); if (this.log.length > 300) this.log.shift();
    this.emit('tx', m);
    if (kind === 'atc') { this.lastToUser = m; this.scheduleCopilot(); }
    return m;
  }

  // ---------- mode copilote : réponses automatiques ----------
  // Une fois la clearance demandée par le pilote, le copilote collationne, se présente sur
  // chaque nouvelle fréquence et demande les paliers proposés. Les demandes (repoussage,
  // roulage, prêt au départ) restent au pilote.
  copilotActive() { return !!(this.settings.copilotMode && this.plan && !this.phaseIs('noplan', 'gate')); }
  scheduleCopilot() {
    if (!this.copilotActive()) return;
    clearTimeout(this.copilotTimer);
    // on laisse le contrôleur finir de parler (durée estimée d'après le message), puis un temps de réaction
    const m = this.lastToUser;
    const talk = m ? String(m.say || m.text || '').length * this.speechMsPerChar : 0;
    this.copilotTimer = setTimeout(() => this.copilotReply(), talk + this.copilotDelay + Math.random() * 700 * (this.copilotDelay ? 1 : 0));
    this.timers.push(this.copilotTimer);
  }
  copilotReply() {
    if (!this.copilotActive()) return;
    const s = this.suggestions();
    const pick = s.find((x) => x.intent === 'readback') || (this.flags.needCheckin && s.find((x) => x.intent === 'checkin'));
    if (pick) { this.pilotSays(pick.text, pick.intent, false, true); return; }
    if (this.ackExpectedApproach()) return;
    const offer = this.stepOffer();
    if (offer) this.copiloteDemande('level', offer.fl, true);
  }
  // Une annonce « attendez » n'est jamais traitée comme une clairance.
  // On répond à la radio uniquement, sans repasser par le parseur d'ordres.
  ackExpectedApproach() {
    const m = this.lastToUser, a = m?.expectedApproach;
    if (!a || this.flags.expectedApproachAck === m || this.expect || this.flags.needCheckin ||
        !this.phaseIs('cruise', 'descent') || this.station !== 'center' ||
        this.arrRwy?.name !== a.rwy || this.now() - m.at > 120000) return false;
    const station = this.current(this.lastUser);
    if (station.name !== m.station || station.freq !== m.freq) return false;
    this.flags.expectedApproachAck = m;
    const txIndex = this.log.lastIndexOf(m);
    if (txIndex < 0 || this.log.slice(txIndex + 1).some(x => x.kind === 'me' && !x.byCopilot && x.station === m.station)) return false;
    const lang = station.lang, fr = lang === 'fr';
    const star = a.star ? { text:a.star, say:speakSid(a.star,lang) } : null;
    const parts = [fr ? 'Attendons' : 'Expecting'];
    if (star) parts.push(fr ? 'l’arrivée' : 'arrival', star, ',');
    parts.push(fr ? (a.ils ? 'approche ILS piste' : 'approche piste') :
      (a.ils ? 'ILS approach runway' : 'approach runway'), P.runway(a.rwy,lang), ',', P.callsign(this.plan.callsign,lang));
    return this.tx('me', station, P.join(parts), { byCopilot:true, acknowledgement:'expected-approach' });
  }
  later(ms, fn) { const t = setTimeout(fn, ms); this.timers.push(t); }
  me(intentText) { return P.callsign(this.plan.callsign, this.lang()); }

  // le contrôleur parle au pilote, et attend éventuellement un collationnement
  say(stationRole, aptKey, parts, required, then, meta) {
    const st = this.stationInfo(stationRole, aptKey, stationRole === 'center' && this.centerCur ? null : this.lastUser);
    const cs = P.callsign(this.plan.callsign, st.lang);
    const msg = P.join([cs, ','].concat(parts));
    this.station = stationRole; this.stationAptKey = aptKey;
    this.stationApt = st.apt || this.stationApt;
    const initialClimb = ['initial-clearance','initial-clearance-correction'].includes(meta?.purpose) ? this.initialAlt : null;
    const elements = required ? parts.flatMap(part=>part?.readback ? [part.readback] : []) : [];
    const verticals = elements.filter(x=>['alt','fl'].includes(x.kind) && required.includes(String(x.ft ?? x.fl)));
    const vertical = !initialClimb && verticals.length===1 ? verticals[0] : null;
    const runways = elements.filter(x=>x.kind==='runway' && required.includes(x.runway)).map(x=>x.runway);
    const headings = required ? pilot.headings(pilot.norm(msg.text)).filter(h=>required.some(r=>/^\d+$/.test(r) && Number(r)===h)) : [];
    const squawks = elements.filter(x=>x.kind==='squawk' && required.includes(x.code)).map(x=>x.code);
    const direct = required && pilot.directRequested(pilot.norm(msg.text));
    const directFix = direct && required.includes(direct) ? direct : null;
    this.expect = required ? { required, msg, then, station:st, initialClimb, vertical, runways, headings, squawks, directFix,
      ...(meta?.purpose==='taxi-clearance' ? {taxiReadback: true} : {}) } : null;
    return this.tx('atc', st, msg, meta);
  }
  respond(fn) { this.later(this.delay, fn); }

  repeatInstruction() {
    const requestedOn = this.current(this.lastUser);
    const sameChannel = (a,b) => a && a.role === b.role && a.name === b.name && a.freq === b.freq;
    return this.respond(() => {
      const current = this.current(this.lastUser);
      if (!sameChannel(requestedOn,current)) return;
      const pending = this.expect && sameChannel(this.expect.station,current) ? this.expect.correction || this.expect.msg : null;
      const last = this.lastToUser;
      const message = pending || (sameChannel(last && { role:last.role,name:last.station,freq:last.freq },current) && !last.noRepeat ? last : null);
      const reply = message || P.join([P.callsign(this.plan.callsign,current.lang), ',',
        current.lang === 'fr' ? 'aucune instruction précédente sur cette fréquence' : 'no previous instruction on this frequency']);
      // Rejoue l'audio, sans renvoyer les métadonnées de la clairance au copilote.
      this.tx('atc',current,reply,{noRepeat:!message});
    });
  }

  // ---------- ce que dit le pilote ----------
  // text : ce qu'il a dit/écrit ; fromButton : message tout prêt (intention connue)
  pilotSays(text, intentHint, byVoice, byCopilot) {
    if (!this.plan) return { ok: false, error: 'Chargez d’abord votre plan SimBrief.' };
    let missedOffer=null;
    if(['missedfmc','misseddone'].includes(intentHint)){
      if(byCopilot)return {ok:false,error:'Confirmation pilote requise'};
      missedOffer=this.suggestions().find(x=>x.intent===intentHint&&x.text===text);
      if(!missedOffer)return {ok:false,error:'Confirmation non disponible'};
    }
    const st = this.current(this.lastUser);
    const taxiVoice = (!intentHint || intentHint==='readback') && this.taxiReadbackVoice(text,st);
    this.tx('me', st, { text, say: taxiVoice || this.spoken(text, st.lang) }, { byVoice: !!byVoice, byCopilot: !!byCopilot });
    this.lastUserTx = this.now();
    const heard = ATIS.letterIn(text);
    if (heard) this.atisAck[this.phaseIs('gate', 'cleared', 'push', 'taxi', 'holding', 'takeoff', 'departure', 'climb') ? 'dep' : 'arr'] = heard;
    // Only the explicit, currently offered pilot action can confirm FMC or
    // completion; never a copilot-generated readback or a guessed intent.
    if(missedOffer){
      const ok=intentHint==='missedfmc'?this.confirmMissedFmc(missedOffer.identity):this.confirmMissedDone();
      if(ok&&intentHint==='misseddone')this.say('approach','arr',[st.lang==='fr'?'reçu, attendez nouvelle approche':'roger, expect another approach']);
      return {ok,intent:intentHint};
    }
    const p = pilot.parse(text);
    if (intentHint) p.intent = intentHint;
    this.handle(p);
    return { ok: true, intent: p.intent };
  }

  // Un collationnement de roulage garde les noms OACI déjà préparés par le Sol,
  // sans réinterpréter un indicatif, une piste ou tout autre texte.
  taxiReadbackVoice(text, station) {
    const e=this.expect;
    if (!e?.taxiReadback || e.station.name!==station.name || e.station.freq!==station.freq ||
        e.station.role!==station.role || e.station.lang!==station.lang) return null;
    const compact = value => String(value).trim().replace(/\s+/g,' ').toLowerCase();
    if (compact(text)!==compact(this.readbackText())) return null;
    const cs=P.callsign(this.plan.callsign,station.lang).say;
    const prefix=cs+', ';
    if (!e.msg.say.startsWith(prefix)) return null;
    const spoken=P.pilotReadback(e.msg.say.slice(prefix.length),station.lang);
    return spoken.charAt(0).toUpperCase()+spoken.slice(1).replace(/[.]$/,'')+', '+cs;
  }

  // ce que la voix du pilote prononce : indicatif, pistes, niveaux, transpondeur comme à la radio
  spoken(text, lang) {
    const cs = P.callsign(this.plan.callsign, lang);
    let t = String(text).split(cs.text).join(cs.say);
    const id = this.clearanceDeparture?.sid;
    if (id) t = t.split(id).join(speakSid(id, lang));
    t = t.replace(/QNH (\d{3,4})/g, (_, q) => 'QNH ' + P.digits(q, lang));
    t = t.replace(/\b(\d{2}[LRC])\b/g, (m) => P.runway(m, lang).say);
    t = t.replace(/\b(niveau|flight level|FL) ?(\d{2,3})\b/gi, (m, w, n) => P.level(+n, lang).say);
    t = t.replace(/\b(\d{3,5}) ft\b/gi, (_, ft) => P.altitude(+ft, lang).say);
    t = t.replace(/\b(transpondeur|squawk) (\d{4})\b/gi, (m, w, n) => w + ' ' + P.digits(n, lang));
    t = t.replace(/\b(\d{3}\.\d{1,3})\b/g, (m) => P.freq(+m, lang).say);
    return P.spokenAirports(t, lang, [this.plan?.origin, this.plan?.dest, this.dep, this.arr].filter(Boolean));
  }

  // messages tout prêts selon la phase (boutons de l'interface)
  suggestions() {
    if (!this.plan) return [];
    const lang = this.lang();
    const fr = lang === 'fr';
    const cs = P.callsign(this.plan.callsign, lang).text;
    const st = this.current(this.lastUser).name;
    const out = [];
    const add = (intent, text) => out.push({ intent, text });
    if (this.expect) add('readback', this.readbackText());
    switch (this.phase) {
      case 'gate': {
        const L = this.flags.atisHeard && this.flags.atisHeard.dep;
        add('clearance', fr ? `${st}, ${cs}, à destination de ${this.plan.dest.icao}${L ? ', avec l’information ' + L : ''}, demandons la clearance` : `${st}, ${cs}, IFR to ${this.plan.dest.icao}${L ? ', with information ' + L : ''}, request clearance`); break;
      }
      case 'cleared':
        if (this.station === 'clearance') add('clearance', fr ? `${cs}, demandons une nouvelle clairance` : `${cs}, request revised clearance`);
        add('pushback', fr ? `${st}, ${cs}, demandons repoussage et mise en route` : `${st}, ${cs}, request pushback and startup`);
        add('taxi', fr ? `${st}, ${cs}, demandons le roulage` : `${st}, ${cs}, request taxi`); break;
      case 'push': add('taxi', fr ? `${st}, ${cs}, demandons le roulage` : `${st}, ${cs}, request taxi`); break;
      case 'taxi': case 'holding': add('ready', fr ? `${st}, ${cs}, point d’arrêt piste ${this.depRwy ? this.depRwy.name : ''}, prêt au départ` : `${st}, ${cs}, holding point runway ${this.depRwy ? this.depRwy.name : ''}, ready for departure`); break;
      case 'departure': case 'climb': case 'final': case 'landed': case 'parking':
        if (this.flags.needCheckin) add('checkin', this.checkinText()); break;
      case 'approach':
        if (this.flags.needCheckin) add('checkin', this.checkinText());
        else if (!this.expect && !this.flags.ilsReady && !this.flags.ilsPending && !this.flags.missed && !this.flags.missedRejoin)
          add('descent', fr ? `${st}, ${cs}, demandons la poursuite de la descente` : `${st}, ${cs}, request further descent`);
        break;
      case 'cruise': {
        if (this.flags.needCheckin) add('checkin', this.checkinText());
        const s = this.plan.steps[this.stepIdx];
        if (s) add('level', fr ? `${st}, ${cs}, demandons niveau ${s.fl}` : `${st}, ${cs}, request flight level ${s.fl}`);
        add('descent', fr ? `${st}, ${cs}, prêts pour la descente` : `${st}, ${cs}, ready for descent`); break;
      }
      case 'descent':
        if (this.flags.needCheckin) add('checkin', this.checkinText());
        else if (!this.expect && ['center', 'approach'].includes(this.station)) add('descent', fr ? `${st}, ${cs}, demandons la poursuite de la descente` : `${st}, ${cs}, request further descent`);
        break;
      default: break;
    }
    if (!this.flags.missed && this.lastUser?.onGround===false &&
        (this.phaseIs('approach','final') || this.phase==='descent' && this.station==='approach')) {
      add('goaround', fr ? `${st}, ${cs}, remettons les gaz` : `${st}, ${cs}, going around`);
    }
    const missed=this.flags.missed;
    if(!missed&&this.phaseIs('approach','final')&&this.missedFresh()){
      for(const p of this.missedProfiles())if(p.identity!==this.missedConfirmed()?.identity)
        out.push({intent:'missedfmc',identity:p.identity,text:fr?`Je confirme au FMC ${p.label}`:`I confirm FMC ${p.label}`});
    }
    if(missed?.strict&&missed.stage==='rejoin'&&missed.procedure&&missed.terminalSeen&&!missed.completed&&
      this.station==='approach'&&!this.flags.needCheckin&&this.missedFresh())
      add('misseddone',fr?`Procédure interrompue terminée, prêt pour une nouvelle approche ${missed.procedure.label}`:
        `Missed approach completed, ready for another ${missed.procedure.label} approach`);
    add('sayagain', fr ? `${st}, ${cs}, répétez` : `${st}, ${cs}, say again`);
    const seen = new Set();
    return out.filter((x) => (seen.has(x.text) ? false : seen.add(x.text)));
  }
  checkinText() {
    const lang = this.lang(); const fr = lang === 'fr';
    const cs = P.callsign(this.plan.callsign, lang).text;
    const st = this.current(this.lastUser).name;
    const u = this.lastUser || {};
    const level=checkinLevel(u,this.clearedLevel,this.clearedFt,lang,this.now());
    const lvl=level?', '+level:'';
    const greeting=radioGreeting(u,lang,this.now());
    const L = this.station === 'approach' && this.flags.atisHeard && this.flags.atisHeard.arr;
    const info = L ? (fr ? `, avec l’information ${L}` : `, information ${L}`) : '';
    return `${st}, ${cs}${greeting?', '+greeting:''}${lvl}${info}`;
  }
  readbackText() {
    const e = this.expect; if (!e) return '';
    const cs = P.callsign(this.plan.callsign, this.lang()).text;
    if (e.fieldOnly) return `${e.fieldOnly.label} ${e.fieldOnly.value.text}, ${cs}`;
    if (e.climbOnly) {
      const phrase=P.pilotReadback('climb '+this.levelPart(e.initialClimb,this.lang()).text,this.lang());
      return this.lang()==='fr' ? `Montons ${this.levelPart(e.initialClimb,'fr').text}, ${cs}` :
        `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}, ${cs}`;
    }
    if (e.verticalOnly) {
      const lang=this.lang();
      const label=e.vertical.kind==='alt' ? 'Altitude ' : '';
      const phrase=this.levelPart(e.vertical,lang).text;
      return `${label}${phrase.charAt(0).toUpperCase()+phrase.slice(1)}, ${cs}`;
    }
    let t = e.msg.text.replace(new RegExp('^' + cs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ',\\s*'), '');
    if (this.phase === 'cleared') t = t.replace(/^(?:negative, I say again:|négatif, je répète :)\s*/i, '').replace(/^information [^,]+,\s*/i, '');
    t = t.replace(/^(bonjour|hello),?\s*/i, '');
    t = P.pilotReadback(t, this.lang());
    return `${t.charAt(0).toUpperCase()}${t.slice(1).replace(/[.]$/, '')}, ${cs}`;
  }

  radioReply(parts) {
    const current=this.current(this.lastUser);
    return this.tx('atc',current,P.join([P.callsign(this.plan.callsign,current.lang),',',...parts]));
  }

  // Une demande de changement ne doit pas être exécutée sur la fréquence
  // suivante ou sur un autre plan après le délai de réponse radio.
  sameRadioChannel(a,b) { return !!a && !!b && a.role===b.role && a.name===b.name && a.freq===b.freq; }

  respondToChange(fn) {
    const plan=this.plan, station=this.current(this.lastUser);
    return this.respond(()=>{
      if (this.plan!==plan) return;
      const now=this.current(this.lastUser);
      if (this.sameRadioChannel(now,station)) fn();
    });
  }

  onUnableSpeed() {
    if(this.trySpacingVector?.()) return;
    return this.radioReply([this.lang()==='fr' ? 'reçu, vitesse non réalisable, annoncez votre vitesse réalisable' :
      'roger, unable speed, advise speed you can maintain']);
  }

  onDirectRequest(fix) {
    if(fix && this.tryDirectRequest?.(fix)) return;
    const fr=this.lang()==='fr';
    return this.radioReply([fix ? (fr ? 'direct non disponible, clairance inchangée' : 'unable direct, clearance unchanged') :
      (fr ? 'précisez le point demandé' : 'say requested waypoint')]);
  }

  onRunwayRequest(runway) {
    if(this.tryRequestedRunway?.(runway)) return;
    const fr=this.lang()==='fr';
    return this.radioReply([runway ? (fr ? 'changement de piste non disponible, clairance inchangée' : 'unable runway change, clearance unchanged') :
      (fr ? 'précisez la piste demandée' : 'say requested runway')]);
  }

  handle(p) {
    const fr = this.lang() === 'fr';
    if (p.intent === 'none') return;
    if (p.intent === 'sayagain') return this.repeatInstruction();
    if (p.intent === 'goaround') return this.onGoAround();
    if (p.intent === 'unableclearance') return this.respondToChange(()=>this.radioReply([fr ?
      'reçu, clairance non collationnée, annoncez votre contrainte ou vos intentions' :
      'roger, clearance not read back, advise your limitation or intentions']));
    if (p.intent === 'unablespeed') return this.respondToChange(() => this.onUnableSpeed());
    if (p.intent === 'requestdirect') return this.respondToChange(() => this.onDirectRequest(p.fix || null));
    if (p.intent === 'requestrunway') return this.respondToChange(() => this.onRunwayRequest(p.runway || null));
    if (p.intent === 'confirmlevel') {
      const ft = this.clearedFt, fl = this.clearedLevel;
      return this.respondToChange(() => this.tx('atc', this.current(this.lastUser), P.join([
        P.callsign(this.plan.callsign, this.lang()), ',',
        Number.isFinite(ft) ? (fr ? 'clairance en vigueur' : 'current clearance') :
          (fr ? 'pas de niveau autorisé enregistré' : 'no assigned level recorded'),
        Number.isFinite(ft) ? (Number.isFinite(fl) ? P.level(fl, this.lang()) : P.altitude(ft, this.lang())) : ''
      ])));
    }
    if (p.intent === 'radiocheck') return this.respondToChange(() => this.radioReply([fr ? 'je vous reçois cinq sur cinq' : 'read you five']));
    // collationnement attendu
    if (this.expect && (p.intent === 'readback' || p.intent === 'checkin' && !this.flags.needCheckin)) {
      const e = this.expect;
      if (e.station && !this.sameRadioChannel(e.station,this.current(this.lastUser))) return;
      const issued = this.phase === 'cleared' && this.clearanceDeparture;
      const compact = p.norm.replace(/\s/g, '');
      const sid = issued && issued.sid;
      const spoken = sid && pilot.wordsToDigits(pilot.norm(speakSid(sid, 'en'))).replace(/\s/g, '');
      const wrongSid = sid && !compact.includes(sid.toLowerCase()) && !compact.includes(spoken);
      const approachRunway = this.flags.ilsPending ? this.arrRwy?.name : null;
      const readbackRunway = approachRunway || issued?.rwy;
      const side = readbackRunway?.slice(2);
      const variants = { L: ['l','left','gauche'], R: ['r','right','droite'], C: ['c','center','centre'] };
      const wrongSide = side && !e.runways?.includes(readbackRunway) && !variants[side].some(s => compact.includes(readbackRunway.slice(0,2)+s));
      const heardRunways = e.runways?.length ? pilot.readbackRunways(p.norm) : [];
      const runwayFieldsCorrect = !e.runways?.length || (!/\b(?:ou|or)\b/.test(p.norm) && heardRunways.length>0 &&
        heardRunways.every(r=>e.runways.includes(r)) && e.runways.every(r=>heardRunways.includes(r)));
      const heardHeadings = e.headings?.length ? pilot.headings(p.norm) : [];
      const headingFieldsCorrect = !e.headings?.length || (heardHeadings.length>0 &&
        heardHeadings.every(h=>e.headings.includes(h)) && e.headings.every(h=>heardHeadings.includes(h)));
      const heardSquawks = e.squawks?.length ? pilot.squawks(p.norm) : [];
      const squawkCorrect = !e.squawks?.length || (heardSquawks.length>0 &&
        heardSquawks.every(x=>e.squawks.includes(x)) && e.squawks.every(x=>heardSquawks.includes(x)));
      const directCorrect = !e.directFix || pilot.directRequested(p.norm)===e.directFix;
      const typed = [e.vertical && String(e.vertical.ft ?? e.vertical.fl), ...e.runways||[], ...e.squawks||[], ...(e.headings||[]).map(String),e.directFix].filter(Boolean);
      const otherRequired = e.required.filter(x=>!typed.includes(x));
      const fieldChecks = [
        {kind:'runway', valid:!wrongSide && runwayFieldsCorrect, values:e.runways || [], label:fr?'Piste':'Runway', make:x=>P.runway(x,this.lang())},
        {kind:'heading', valid:headingFieldsCorrect, values:e.headings || [], label:fr?'Cap':'Heading', make:x=>({text:String(x).padStart(3,'0'),say:P.digits(String(x).padStart(3,'0'),this.lang())})},
        {kind:'squawk', valid:squawkCorrect, values:e.squawks || [], label:fr?'Transpondeur':'Squawk', make:x=>P.squawk(x,this.lang())}
      ];
      const baseCorrect = !wrongSid && directCorrect &&
        (!approachRunway || (compact.includes('ils') && (e.runways?.includes(approachRunway) || compact.includes(approachRunway.slice(0,2))))) &&
        pilot.readbackOk(p, otherRequired);
      const otherItemsCorrect=baseCorrect && fieldChecks.every(x=>x.valid);
      const vertical = e.initialClimb || e.vertical;
      const verticalCorrect = pilot.verticalReadbackOk(p,vertical,!e.initialClimb);
      // Une correction ciblée d'un autre champ ne doit ni effacer la clairance
      // en vigueur ni accepter une nouvelle erreur dans les éléments répétés.
      const wrongFields=fieldChecks.filter(x=>!x.valid);
      const otherSpoken = field => (
        (field!=='runway' && /\b(?:piste|runway|ils)\b/.test(p.norm)) ||
        (field!=='heading' && /\b(?:cap|heading)\b/.test(p.norm)) ||
        (field!=='squawk' && /\b(?:transpondeur|squawk)\b/.test(p.norm)) ||
        /\b(?:niveau|fl|level|altitude|pieds|feet|ft|sid|depart|departure|direct|franchissons|crossing)\b/.test(p.norm)
      );
      const correctingOne = e.fieldOnly && !otherSpoken(e.fieldOnly.kind);
      const correction = correctingOne ? fieldChecks.find(x=>x.kind===e.fieldOnly.kind) :
        !e.climbOnly && !e.verticalOnly && baseCorrect && verticalCorrect && wrongFields.length===1 && wrongFields[0].values.length===1 ? wrongFields[0] : null;
      if (correction) {
        if (!correctingOne || !correction.valid) {
          e.climbOnly=false; e.verticalOnly=false;
          e.fieldOnly={kind:correction.kind,label:correction.label,value:correction.make(correction.values[0])};
          const st=this.current(this.lastUser), label=correction.label.toLowerCase();
          e.correction=P.join([P.callsign(this.plan.callsign,st.lang),',',fr?'négatif':'negative',',',
            correction.label,e.fieldOnly.value,',',fr?`collationnez uniquement ${correction.kind==='runway'?'la piste':correction.kind==='heading'?'le cap':'le transpondeur'}`:`read back ${label} only`]);
          return this.respond(()=>{
            if(this.expect===e && this.sameRadioChannel(st,this.current(this.lastUser))) this.tx('atc',st,e.correction);
          });
        }
        this.expect=null;
        if(e.then) this.respondToChange(()=>{if(!this.expect)e.then();});
        return;
      }
      delete e.fieldOnly;
      // Seul le champ vertical est redemandé si les autres champs étaient justes.
      // Si le pilote redit une autre partie de la clairance, celle-ci est revalidée.
      const onlyVertical = (e.climbOnly || e.verticalOnly) &&
        !/\b(?:piste|runway|ils|transpondeur|squawk|sid|depart|departure|cap|heading|franchissez|franchissons|cross|crossing)\b/.test(p.norm);
      if ((otherItemsCorrect && !verticalCorrect) || onlyVertical) {
        if (!verticalCorrect) {
          if (e.initialClimb) e.climbOnly = true;
          else e.verticalOnly = true;
          const field = e.initialClimb ? (fr ? 'montée initiale' : 'initial climb') :
            vertical.kind==='alt' ? 'altitude' : (fr ? 'niveau' : 'level');
          const lang=this.lang();
          const phrase=this.levelPart(vertical,lang);
          const parts = [fr ? 'négatif' : 'negative', ',', e.initialClimb || vertical.kind==='alt' ? field : '',
            phrase, ',', fr ? (e.initialClimb ? 'collationnez la montée initiale' : 'collationnez uniquement ' + (field==='altitude' ? 'l’altitude' : 'le niveau')) :
              (e.initialClimb ? 'read back initial climb' : 'read back '+field+' only')];
          const st=this.current(this.lastUser);
          e.correction=P.join([P.callsign(this.plan.callsign,st.lang),',',...parts]);
          return this.respond(() => {
            if (this.expect !== e || !this.sameRadioChannel(st,this.current(this.lastUser))) return;
            this.tx('atc',st,e.correction);
          });
        }
      } else if (!otherItemsCorrect) {
        e.climbOnly=false; e.verticalOnly=false; delete e.correction;
        this.respond(() => {
          if (this.expect !== e || !this.sameRadioChannel(e.station,this.current(this.lastUser))) return;
          const st=this.current(this.lastUser);
          const remainder=t=>t.split(', ').slice(1).join(', ').replace(/^(negative, I say again:|négatif, je répète :) /i, '');
          const full=P.join([P.callsign(this.plan.callsign,st.lang),',',
            fr ? 'négatif, je répète :' : 'negative, I say again:', {text:remainder(e.msg.text),say:remainder(e.msg.say)}]);
          this.tx('atc',st,full,e.initialClimb ? {purpose:'initial-clearance-correction'} : null);
        });
        return;
      }
      this.expect = null;
      if (e.then) this.respondToChange(() => { if (!this.expect) e.then(); });
      return;
    }
    if (p.intent === 'descent' && this.expect) return;
    if (p.intent !== 'readback' && p.intent !== 'checkin') {
      if (this.flags.ilsPending) return;
      this.expect = null;
    }
    switch (p.intent) {
      case 'clearance': return this.respond(() => this.giveClearance());
      case 'pushback': {
        const requested = /\b(push ?back|repouss\w*)\b/.test(p.norm) &&
          !/\b(cancel\w*|annul\w*|stop|hold|negative|negatif|pas|no|not|sans|unable|termin\w*|complete\w*|fin|maintenez)\b/.test(p.norm);
        if (!requested && /push ?back|repouss/.test(p.norm)) {
          this.flags.pushRequest = null;
          return;
        }
        const ticket = {};
        this.flags.pushRequest = ticket;
        return this.respond(() => {
          if (this.flags.pushRequest === ticket) this.givePushback(requested);
        });
      }
      case 'taxi': return this.respond(() => this.giveTaxi());
      case 'ready': return this.respond(() => this.onReady());
      case 'level': return this.respond(() => this.onLevelRequest(p.level));
      case 'descent': return this.respond(() => this.giveDescent(true));
      case 'checkin': return this.respond(() => this.onCheckin());
      default: {
        if (this.flags.needCheckin) return this.respond(() => this.onCheckin());
        return undefined;
      }
    }
  }

  // ---------- instructions ----------
  initialClimb(departure = this.departureInfo()) {
    const icao = this.plan.origin.icao.toUpperCase();
    // À Heathrow, la procédure publiée est suivie sans niveau inventé à la clairance.
    if (icao === 'EGLL' && departure.sid) return null;
    const known = publishedInitialClimb({ icao, rwy: departure.rwy, sid: departure.sid, aircraft: this.plan.aircraft });
    const cruise = this.plan.initialFl > 0 ? this.plan.initialFl * 100 : Infinity;
    if (known && (known.fl ? known.fl * 100 : known.ft) <= cruise) return known;
    const elev = (this.dep && this.dep.alt) || 0;
    if (elev > 3000) return { kind: 'alt', ft: Math.ceil((elev + 5000) / 1000) * 1000, source: 'fallback' };
    return { kind: 'fl', fl: Math.min(70, this.plan.initialFl || 70), source: 'fallback' };
  }
  levelPart(c, lang) { return c.kind === 'fl' ? P.level(c.fl, lang) : P.altitude(c.ft, lang); }

  departureRunway() {
    return this.clearanceDeparture?.rwy || this.depRwy?.name || this.plannedRunwayName('dep');
  }

  departureClosed() {
    const rwy = this.departureRunway();
    return !!rwy && RW.closedSet(this.settings.closed, RW.ends(this.dep?.runways || [])).has(rwy);
  }

  holdForClosure(role) {
    const lang = this.lang(this.plan.origin.icao);
    const rwy = this.departureRunway();
    return this.say(role, 'dep', [lang === 'fr' ? 'maintenez position, piste' : 'hold position, runway',
      P.runway(rwy, lang), lang === 'fr' ? 'fermée, attendez une nouvelle clairance' : 'closed, expect an amended clearance']);
  }

  departureInfo() {
    const rwy = runway(this.departureRunway());
    const manual = !!rwy && this.manualSid?.rwy === rwy;
    const sid = manual ? this.manualSid.sid : (rwy && rwy === runway(this.plan?.origin.runway) ? procedure(this.plan?.sid) : '');
    return { rwy, sid, manual };
  }
  setDepartureSid(value, expected) {
    if (!this.plan || !this.phaseIs('gate','cleared')) return false;
    this.runways();
    const { rwy } = this.departureInfo();
    const sid = procedure(value);
    if (!rwy || rwy !== expected || typeof value !== 'string' || (value && (!sid || value.toUpperCase().trim() !== sid))) return false;
    this.manualSid = sid ? { rwy, sid } : null;
    return true;
  }

  giveClearance() {
    if (!this.phaseIs('gate', 'cleared')) return;
    if (this.clearanceDeparture?.rwy && this.departureClosed()) {
      const available = RW.ends(this.dep?.runways || []);
      const closed = RW.closedSet(this.settings.closed, available);
      if (!available.some(r => !closed.has(r.name))) return this.holdForClosure('clearance');
      this.clearanceDeparture = null;
      this.depRwy = null;
    }
    this.runways();
    const lang = this.lang(this.plan.origin.icao); const fr = lang === 'fr';
    const rwy = this.departureRunway();
    if (!rwy) return this.say('clearance', 'dep', [fr ? 'aucune piste de départ confirmée, indiquez la piste souhaitée' : 'no departure runway confirmed, report requested runway']);
    const source = this.explainObservedRunways()?.dep?.source;
    this.clearanceDeparture = { ...this.departureInfo(), ...(source ? { source } : {}) };
    const c = this.initialClimb(this.clearanceDeparture);
    this.initialAlt = c;
    this.clearedFt = c ? (c.kind === 'fl' ? c.fl * 100 : c.ft) : null;
    this.clearedLevel = c?.kind === 'fl' ? c.fl : null;
    const dest = this.city('dest');
    this.clearancePlan = { callsign: this.plan.callsign, origin: this.plan.origin.icao, dest: this.plan.dest.icao, generatedAt: this.plan.generatedAt || null };
    const id = this.clearanceDeparture.sid;
    const format = name => fr ? `départ ${name}` : `${name} departure`;
    const sid = id ? { text: format(id), say: format(speakSid(id, lang)) } : (fr ? 'départ radar' : 'radar vectors departure');
    const gnd = this.stationInfo('ground', 'dep');
    this.phase = 'cleared';
    const cur = this.atis('dep');
    const info = cur && this.atisAck.dep !== cur.letter ? this.atisPart('dep', lang) : [];
    this.say('clearance', 'dep', [...info, fr ? `autorisé ${dest}` : `cleared to ${dest}`, ',', sid, ',', fr ? 'piste' : 'runway', P.runway(rwy, lang), ',',
      ...(c ? [fr ? 'montée initiale' : 'climb', this.levelPart(c, lang), ','] : []), fr ? 'transpondeur' : 'squawk', P.squawk(this.squawk, lang)],
    [rwy, this.squawk], () => this.say('clearance', 'dep', [fr ? 'collationnement correct' : 'readback correct', gnd.freq ? ',' : '',
      gnd.freq ? (fr ? 'rappelez prêt au repoussage sur' : 'call ready for pushback on') : '', gnd.freq ? P.freq(gnd.freq, lang) : '']) && this.handoff('ground', 'dep'), { purpose: 'initial-clearance' });
  }

  givePushback(requested = true) {
    if (this.phaseIs('gate')) return this.say('clearance', 'dep', [this.lang() === 'fr' ? 'demandez d’abord votre clearance' : 'request your clearance first']);
    if (!this.phaseIs('cleared')) return undefined;
    if (this.departureClosed()) return this.holdForClosure('ground');
    this.runways();
    const lang = this.lang(this.plan.origin.icao); const fr = lang === 'fr';
    this.phase = 'push';
    const dir = this.pushDirection(lang);
    const approval = this.say('ground', 'dep', [fr ? 'repoussage et mise en route approuvés' : 'pushback and startup approved'].concat(dir ? [',', dir] : []), ['']);
    if (requested) { this.sendMap('pushback approved'); this.emit('pushApproved'); }
    return approval;
  }

  // Sens du repoussage : à la fin du push l'avion est à peu près en travers de sa porte (cap ± 90°).
  // On choisit le côté qui met le nez vers la piste de départ (son seuil), comme le ferait le sol.
  pushDirection(lang) {
    const u = this.lastUser, e = this.depRwy;
    if (!u || u.hdg == null || !e || !e.threshold) return null;
    const to = geo.bearing(u, e.threshold);
    const diff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
    const nose = [(u.hdg + 90) % 360, (u.hdg + 270) % 360].sort((a, b) => diff(a, to) - diff(b, to))[0];
    const i = Math.round(nose / 90) % 4;
    return lang === 'fr' ? ['face au nord', 'face à l’est', 'face au sud', 'face à l’ouest'][i] : ['facing north', 'facing east', 'facing south', 'facing west'][i];
  }

  // Les traversées identifiées sur le graphe réel ne font pas partie de la
  // clairance générale. Le tracé reste visible, mais le sol exige un arrêt
  // avant la piste, puis surveille les contacts sur les deux sens.
  crossingNotice(lang) {
    const first=this.taxiRoute?.crossings?.[0];
    if(!first)return [];
    return [',',lang==='fr'?'maintenez avant piste':'hold short runway',P.runway(first.rwy,lang),',',
      lang==='fr'?'attendez l’autorisation de traversée':'await crossing clearance'];
  }
  crossingState(user) {
    const route=this.taxiRoute;
    if(!route?.crossings?.length)return null;
    if(this.flags.crossingWatch?.route!==route)this.flags.crossingWatch={route,index:0,watch:new Map()};
    const state=this.flags.crossingWatch;
    const crossing=route.crossings[state.index];
    if(!crossing)return null;
    const p=taxiProgress(route.scenePoints||route.points,user);
    // Position sur la voie confirmée; aucun saut de branche sur une position ambiguë.
    if(!p)return {...state,crossing,p:null};
    if(p.m>crossing.exitM+65&&Number.isFinite(user.at)&&this.now()-user.at<=3500&&user.at<=this.now()+1000){
      state.index++;state.watch.clear();delete state.clearSince;delete state.authorized;delete state.told;
      delete state.lastSample;delete state.clearSamples;delete state.reason;
      return this.crossingState(user);
    }
    return {state,crossing,p};
  }
  monitorCrossing(user,side) {
    const c=this.crossingState(user);
    if(!c||!c.p)return false;
    const {state,crossing,p}=c;
    const now=this.now(),lang=this.lang(),fr=lang==='fr';
    const allEnds=RW.ends(this.aptFor(side)?.runways||[]);
    const ends=allEnds.filter(r=>r.pair===crossing.pair);
    if(!ends.length)return false;
    // Une fois engagé, il ne faut pas provoquer un arrêt sur la bande.
    if(ends.some(e=>{const q=RW.project(e,user);return q.along>=0&&q.along<=e.lengthM&&Math.abs(q.cross)<=e.widthM/2+5;}))return false;
    const remaining=crossing.entryM-p.m;
    if(remaining>180||remaining<0)return false;
    if(this.expect||!Number.isFinite(user.at)||now-user.at>3500||user.at>now+1000)return !state.authorized;
    const contacts=(this.aircraft||[]).filter(a=>a.callsign!==this.plan.callsign &&
      Number.isFinite(a.at??a.seenAt)&&now-(a.at??a.seenAt)<=3500&&(a.at??a.seenAt)<=now+1000&&
      Number.isFinite(a.lat)&&Number.isFinite(a.lon)&&typeof a.onGround==='boolean').map(a=>({...a,agl:Number.isFinite(a.alt)?a.alt-(this.aptFor(side)?.alt||0):null}));
    const blocked=ends.flatMap(e=>{
      const st=this.runwayTraffic(e,side,contacts,5);
      // Une finale clairement mieux alignée sur une piste parallèle ne bloque
      // pas cette bande. En cas d’ambiguïté, garder les deux possibilités.
      const final=st.final.filter(a=>!allEnds.some(other=>other.pair!==e.pair &&
        geo.angle(other.hdg,e.hdg)<=10 && RW.project(other,a).along<0 &&
        Math.abs(RW.project(other,a).cross)+70<Math.abs(RW.project(e,a).cross)));
      return [...st.on,...final];
    });
    const watched=crossingWatch(state.watch,blocked,contacts,now);
    const isClosed=ends.some(e=>RW.closedSet(this.settings.closed,ends).has(e.name));
    const reserved=ends.some(e=>this.runwayTraffic(e,side,contacts,5).reserved);
    if(blocked.length||watched.length||isClosed||reserved){
      delete state.clearSince;delete state.clearSamples;
      const revoked=state.authorized;state.authorized=false;
      const lost=watched.length&&!blocked.length;
      const reason=isClosed?'closed':lost?'lost':'traffic';
      if(!state.told||revoked||state.reason!==reason){
        state.told=true;state.reason=reason;
        const m=this.say('ground',side,[fr?'maintenez avant piste':'hold short runway',P.runway(crossing.rwy,lang),',',
          isClosed?(fr?'piste fermée':'runway closed'):lost?(fr?'contact trafic perdu, traversée non confirmée':'traffic contact lost, crossing not confirmed'):(fr?'trafic piste ou finale':'runway or arrival traffic')],[crossing.rwy]);
        if(this.expect)this.expect.runways=[crossing.rwy];
        return !!m;
      }
      return true;
    }
    if(state.authorized)return false;
    // Deux observations distinctes à l'arrêt, près de la piste ; aucun
    // déblocage sur un seul tick répété ni en roulant vers la bande.
    if(remaining>125||!Number.isFinite(user.gs)||user.gs>2){
      delete state.clearSince;delete state.clearSamples;
      if(!state.told){state.told=true;state.reason='stop';
        this.say('ground',side,[fr?'maintenez avant piste':'hold short runway',P.runway(crossing.rwy,lang),',',fr?'attendez l’autorisation de traversée':'await crossing clearance'],[crossing.rwy]);
        if(this.expect)this.expect.runways=[crossing.rwy];}
      return true;
    }
    if(state.lastSample===user.at)return true;
    state.lastSample=user.at;
    if(!state.clearSince)state.clearSince=now;
    state.clearSamples=(state.clearSamples||0)+1;
    if(state.clearSamples<2||now-state.clearSince<3000)return true;
    state.authorized=true;delete state.told;
    this.say('ground',side,[fr?'autorisé à traverser piste':'cleared to cross runway',P.runway(crossing.rwy,lang),',',fr?'puis poursuivez le roulage':'then continue taxi'],[crossing.rwy]);
    if(this.expect)this.expect.runways=[crossing.rwy];
    return true;
  }
  // Veille du Sol pendant un roulage déjà autorisé, hors piste.
  monitorTaxi(user) {
    const arrival = this.phase === 'parking';
    if ((!arrival && this.phase !== 'taxi') || this.station !== 'ground' || !user.onGround) {
      delete this.flags.taxiHold;
      return false;
    }
    if (user.gs > 40 || RW.ends(this.aptFor(arrival?'arr':'dep')?.runways||[]).some(e=>{const q=RW.project(e,user);return q.along>=0&&q.along<=e.lengthM&&Math.abs(q.cross)<=e.widthM/2+5;})) {
      delete this.flags.taxiHold;
      return false;
    }
    const now = this.now(), hold = this.flags.taxiHold;
    if (this.expect || (user.at && now - user.at > 3500)) return !!hold;
    const side = arrival ? 'arr' : 'dep', lang = this.lang(), fr = lang === 'fr';
    // Un arrêt ne suffit pas à libérer la voie. Projeter aussi la reprise à faible vitesse.
    const moving = user.gs > 1;
    const restart = { ...user, gs: 10, track: user.hdg };
    const conflict = this.aircraft.find(a => a.callsign !== this.plan.callsign &&
      (groundConflict(user, a, now, 14) || (hold && !moving && groundConflict(restart, a, now, 12))));
    if (conflict) {
      if (!hold) {
        this.flags.taxiHold = { since: now };
        this.say('ground', side, [fr ? 'maintenez position, trafic' : 'hold position, traffic', P.callsign(conflict.callsign, lang)]);
      } else delete hold.clearSince;
      return true;
    }
    if (!hold) return this.monitorCrossing(user,side);
    if (!hold.clearSince) hold.clearSince = now;
    if (now - hold.clearSince >= 6000) {
      delete this.flags.taxiHold;
      const next=this.crossingState(user);
      this.say('ground', side, [fr ? 'trafic dégagé, reprenez le roulage' : 'traffic clear, continue taxi',
        ...(next&&!next.state?.authorized?[',',fr?'maintenez avant piste':'hold short runway',P.runway(next.crossing.rwy,lang)]:[])]);
    }
    return true;
  }

  nearbyGroundTraffic() {
    const u = this.lastUser; if (!u) return null;
    return (this.aircraft || []).filter((a) => a.callsign!==this.plan?.callsign && a.onGround && a.gs > 3 &&
      (!Number.isFinite(a.at??a.seenAt)||this.now()-(a.at??a.seenAt)<=3500&&(a.at??a.seenAt)<=this.now()+1000) && geo.nm(u, a) < 0.35).sort((a, b) => geo.nm(u, a) - geo.nm(u, b))[0] || null;
  }

  // L'interface du tracker lit ce format indépendant de la langue radio.
  sendMap(target, via) {
    const cs = String(this.plan?.callsign || '').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'LAT';
    const names = (via || []).map(x => x.twy || (x.rwy ? 'cross runway ' + x.rwy : '')).filter(Boolean);
    const line = '[Instruction] ' + cs + ', ' + target + (names.length ? ', via ' + names.join(', ') : '');
    if (/[\r\n]/.test(line)) return;
    this.mapInstruction = line;
    this.emit('map', line);
  }
  currentMap() {
    if (!this.phaseIs('push','taxi','holding','parking','landed')) return null;
    if (this.phaseIs('parking','landed') && !this.mapInstruction?.includes('taxi to stand ')) return null;
    return this.mapInstruction;
  }

  giveTaxi() {
    if (this.phaseIs('gate')) return this.say('clearance', 'dep', [this.lang() === 'fr' ? 'demandez d’abord votre clearance' : 'request your clearance first']);
    if (!this.phaseIs('cleared', 'push')) return undefined;
    this.runways();
    if (this.departureClosed()) return this.holdForClosure('ground');
    const lang = this.lang(this.plan.origin.icao); const fr = lang === 'fr';
    const rwy = this.departureRunway();
    const t = this.nearbyGroundTraffic();
    this.phase = 'taxi';
    this.taxiRoute = null; this.mapInstruction = null; this.taxiRunway = rwy; delete this.flags.crossingWatch;
    // itinéraire réel par les taxiways de l'aéroport (si le simulateur a donné le réseau)
    let via = null;
    const net = this.taxiNet('dep');
    if (net && this.lastUser && this.depRwy) {
      try { const r = net.toRunway(this.lastUser, this.depRwy); if (r) { this.taxiRoute = { points: [{ lat: this.lastUser.lat, lon: this.lastUser.lon }].concat(r.points), via: r.via, to: 'piste ' + rwy, source: 'msfs', scenePoints:r.points, sceneNames:r.names, holdingConfirmed:r.holdingConfirmed, crossings:r.crossings }; via = viaPhrase(r.via, lang, Array.isArray(r.crossings)); } } catch (e) { /* pas d'itinéraire */ }
    }
    if (rwy) this.sendMap('taxi to holding point runway ' + rwy, this.taxiRoute?.via);
    return this.say('ground', 'dep', [fr ? 'roulez point d’arrêt piste' : 'taxi to holding point runway', P.runway(rwy, lang), via ? ',' : '', via, ...this.crossingNotice(lang),
      t ? (fr ? `, attention ${P.callsign(t.callsign, lang).text} qui roule à proximité` : `, caution ${P.callsign(t.callsign, lang).text} taxiing nearby`) : ''], [...new Set([rwy,this.taxiRoute?.crossings?.[0]?.rwy].filter(Boolean))], null, {purpose:'taxi-clearance'});
  }

  runwayContacts(aptKey, now = null) {
    const elev = this.aptFor(aptKey)?.alt || 0;
    return (this.aircraft || []).filter(a => Number.isFinite(a.lat) && Number.isFinite(a.lon) &&
      typeof a.onGround === 'boolean' &&
      (now == null || !Number.isFinite(a.at ?? a.seenAt) || (now - (a.at ?? a.seenAt) >= 0 && now - (a.at ?? a.seenAt) <= 8000)))
      .map(a => ({...a, agl:Number.isFinite(a.alt) ? a.alt - elev : null}));
  }

  runwayTraffic(e, aptKey, list, finalNm) {
    const st=RW.traffic(e,list,{finalNm,axes:RW.ends(this.aptFor(aptKey)?.runways)});
    // Un avion natif juste hors de la bande reste bloquant jusqu’au dégagement
    // confirmé. Aucun effet sur une piste parallèle ou un autre aéroport.
    const apt=this.aptFor(aptKey)?.icao;
    for(const a of list) {
      if((a.source!=='adsb-terminal'&&!a.nativeHistory)||a.to!==apt||!e.pair||a.nativeStrip!==e.pair||a.nativeStage!=='rollout'||st.on.includes(a)) continue;
      if(st.on.some(o=>o.objectId!=null&&o.objectId===a.objectId))continue;
      st.on.push(a);
    }
    const reservation=this.historyReservation;
    st.reserved=!!(reservation&&reservation.airport===apt&&e.pair&&reservation.pair===e.pair);
    st.free=!st.on.length&&!st.reserved;
    return st;
  }

  runwayStatus(e, aptKey, finalNm) {
    if (!e) return { free: true, on: [], final: [] };
    return this.runwayTraffic(e,aptKey,this.runwayContacts(aptKey,this.now()),finalNm || 4);
  }

  departureTraffic(e) {
    const now = this.now(), runway = e ? this.plan.origin.icao + '/' + e.name : null;
    const watch = this.departureTrafficWatch;
    if (runway !== watch.runway) { watch.runway = runway; watch.blocked.clear(); watch.lost.clear(); }
    if (!e) return { free: true, on: [], final: [], uncertain: [], lost: false };
    const list = this.runwayContacts('dep', now);
    const st = this.runwayTraffic(e,'dep',list,4);
    const keyOf = a => a.objectId != null ? 'obj:' + a.objectId : a.callsign ? 'cs:' + a.callsign : null;
    const keys = new Set(list.map(keyOf).filter(Boolean));
    for (const key of keys) watch.lost.delete(key);
    const obstructing = new Set();
    for (const a of [...st.on, ...st.final]) {
      const key = keyOf(a);
      if (!key) continue;
      obstructing.add(key);
      const at = a.at ?? a.seenAt;
      watch.blocked.set(key, { contact:a, at:Number.isFinite(at) ? at : now, live:Number.isFinite(at) });
    }
    const uncertain = [];
    for (const [key, prev] of watch.blocked) {
      if (obstructing.has(key)) continue;
      // Une position récente hors de la zone libère immédiatement. Un trou radio
      // seul ne libère pas la piste ; passé le délai, on ne libère pas automatiquement.
      if (keys.has(key)) watch.blocked.delete(key);
      else if (now - prev.at > 20000) {
        watch.blocked.delete(key);
        if (prev.live) watch.lost.add(key);
      } else uncertain.push(prev.contact);
    }
    return {...st, uncertain, lost:watch.lost.size > 0};
  }

  onReady() {
    if (this.flags.taxiHold || this.crossingState(this.lastUser)) return;
    if (this.phaseIs('taxi', 'push', 'cleared') && this.station !== 'tower') {
      if (this.departureClosed()) return this.holdForClosure('ground');
      const tw = this.stationInfo('tower', 'dep');
      const fr = tw.lang === 'fr';
      this.phase = 'holding';
      const m = this.say(this.station, 'dep', [fr ? 'contactez la Tour' : 'contact Tower', tw.freq ? P.freq(tw.freq, tw.lang) : '']);
      this.handoff('tower', 'dep');
      return m;
    }
    if (this.phaseIs('holding', 'taxi')) { this.flags.needCheckin = false; this.phase = 'holding'; return this.tryTakeoff(true); }
    return undefined;
  }

  tryTakeoff(asked) {
    if (this.departureClosed()) {
      if (asked || !this.flags.departureClosureHold) {
        this.flags.departureClosureHold = true;
        this.flags.waitTakeoff = false;
        return this.holdForClosure('tower');
      }
      return undefined;
    }
    this.flags.departureClosureHold = false;
    const e = this.depRwy;
    const st = this.departureTraffic(e);
    const lang = this.lang(this.plan.origin.icao); const fr = lang === 'fr';
    const rwy = this.departureRunway();
    if (!st.free || st.final.length || st.uncertain.length) {
      if (asked || !this.flags.toldHold) {
        this.flags.toldHold = true; this.flags.waitTakeoff = true;
        const who = st.on[0] || st.final[0] || st.uncertain[0];
        const reason = st.reserved&&!st.on.length&&!st.final.length ? (fr ? 'piste réservée au mouvement IA' : 'runway reserved for AI movement') : st.on.length ? (st.on[0].lowPass
          ? (fr ? 'trafic au-dessus de la piste' : 'traffic over the runway')
          : st.on[0].predictedCrossing ? (fr ? 'trafic convergeant vers la piste' : 'traffic approaching the runway')
          : (fr ? 'trafic sur la piste' : 'traffic on the runway')) : st.final.length
          ? (fr ? `trafic en finale à ${st.final[0].distNm} nautiques` : `traffic on final, ${st.final[0].distNm} miles`)
          : (fr ? 'confirmation de piste libre en attente' : 'waiting to confirm runway clear');
        return this.say('tower', 'dep', [fr ? 'maintenez avant piste' : 'hold short runway', P.runway(rwy, lang), ',', reason, who && who.callsign ? `, ${P.callsign(who.callsign, lang).text}` : ''], [rwy]);
      }
      return undefined;
    }
    if (!asked && st.lost) {
      this.flags.waitTakeoff = false; this.flags.toldHold = false;
      this.departureTrafficWatch.lost.clear();
      return this.say('tower', 'dep', [fr ? 'maintenez avant piste' : 'hold short runway', P.runway(rwy, lang), ',',
        fr ? 'contact trafic perdu, rappelez prêt au départ' : 'traffic contact lost, report ready for departure again'], [rwy]);
    }
    this.flags.waitTakeoff = false; this.flags.toldHold = false;
    this.departureTrafficWatch.blocked.clear();
    this.departureTrafficWatch.lost.clear();
    this.phase = 'takeoff';
    this.emit('hold', { icao: this.plan.origin.icao, ms: 3 * 60000 });
    const w = this.lastUser && this.lastUser.wind;
    return this.say('tower', 'dep', [fr ? 'piste' : 'runway', P.runway(rwy, lang), ',', fr ? 'autorisé décollage' : 'cleared for takeoff', ',', P.wind(w, lang)], [rwy]);
  }

  onCheckin() {
    this.flags.needCheckin = false;
    const u = this.lastUser || {};
    const lang = this.lang(); const fr = lang === 'fr';
    if (this.phaseIs('holding')) return this.tryTakeoff(true);
    if (this.phaseIs('departure')) {
      const fl = Math.min(this.plan.initialFl || 150, 150);
      this.phase = 'climb'; this.clearedLevel = fl; this.clearedFt = fl * 100;
      this.beginClimbClearance(this.clearedFt, u);
      return this.say('departure', 'dep', [fr ? 'identifié, montez' : 'radar contact, climb', P.level(fl, lang)], [String(fl)]);
    }
    if (this.phaseIs('climb', 'cruise') && this.station === 'center') {
      this.phase = 'cruise';
      const fl = this.plan.initialFl;
      if (u.ialt != null && u.ialt < fl * 100 - 300 && this.clearedLevel !== fl) { this.clearedLevel = fl; this.clearedFt = fl * 100; this.beginClimbClearance(this.clearedFt,u); return this.say('center', null, [fr ? 'identifié, montez' : 'radar contact, climb', P.level(fl, lang)], [String(fl)]); }
      return this.say('center', null, [fr ? 'identifié' : 'radar contact']);
    }
    if (this.phaseIs('descent') && this.station === 'center') return this.say('center', null, [fr ? 'identifié' : 'radar contact']);
    if (this.station === 'approach' && this.flags.missed?.stage === 'contact') {
      this.flags.missed.stage = 'rejoin';
      const rwy = this.arrRwy?.name;
      if (rwy) this.recordTrackerArrival(rwy, 'expected');
      if(this.flags.missed.strict){
        const p=this.flags.missed.procedure;
        return this.say('approach','arr',[p?(fr?'identifié, poursuivez la remise de gaz publiée, annoncez la procédure terminée avant une nouvelle approche':'radar contact, continue published missed approach, report completion before another approach'):
          (fr?'identifié, procédure non vérifiée, annoncez vos intentions ; nouvelle approche non confirmée':'radar contact, procedure unverified, advise intentions; no approach clearance')]);
      }
      if (!approach.ilsProfile(this.plan?.dest.icao, rwy, this.arr, this.plan?.dest.approach)) {
        return this.say('approach','arr',[fr ?
          'identifié, poursuivez la procédure publiée si disponible, annoncez vos intentions ; nouvelle approche non confirmée' :
          'radar contact, continue the published procedure if available, advise intentions; no approach clearance']);
      }
      return this.say('approach','arr',[fr ? 'identifié, poursuivez la procédure publiée, attendez une nouvelle approche' :
        'radar contact, continue the published procedure, expect another approach', rwy ? ',' : '', rwy ? (fr ? 'piste' : 'runway') : '', rwy ? P.runway(rwy,lang) : '']);
    }
    if (this.station === 'approach' && this.flags.missed) return;
    if (this.station === 'approach' && (this.phaseIs('descent') || this.flags.approachCheckin)) {
      const rwy = this.arrivalRunway();
      if (!rwy) return this.say('approach', 'arr', [fr ? 'identifié, aucune piste d’arrivée confirmée, indiquez la piste souhaitée' : 'radar contact, no arrival runway confirmed, report requested runway']);
      delete this.flags.approachCheckin;
      this.phase = 'approach';
      const former = this.flags.trackerArrival?.rwy;
      const changed = former && former !== rwy && !this.usableRunway('arr', former);
      const reason = changed ? [fr ? 'piste' : 'runway', P.runway(former,lang),
        fr ? 'indisponible' : 'unavailable', ','] : [];
      this.recordTrackerArrival(rwy, 'expected');
      const cur = this.atis('arr');
      const info = cur && this.atisAck.arr !== cur.letter ? this.atisPart('arr', lang) : [];
      const ils = this.arr?.ilsRunways?.includes(rwy);
      if (ils) {
        return this.say('approach', 'arr', [...info, ...reason, fr ? 'identifié, attendez approche ILS piste' : 'radar contact, expect ILS approach runway', P.runway(rwy, lang)], [rwy]);
      }
      return this.say('approach', 'arr', [...info, ...reason, fr ? 'identifié, attendez approche piste' : 'radar contact, expect approach runway', P.runway(rwy, lang)], [rwy]);
    }
    if (this.phaseIs('final')) return this.tryLanding(true);
    if (this.phaseIs('landed', 'parking')) {
      this.phase = 'parking';
      const city = this.city('dest');
      // poste libre et itinéraire par les taxiways
      const net = this.taxiNet('arr');
      let r = null;
      if (net && this.lastUser) {
        const now=this.now();
        const busy = k => (this.aircraft||[]).some(a=>a.callsign!==this.plan.callsign && a.onGround===true &&
          [a.lat,a.lon].every(Number.isFinite) && (!Number.isFinite(a.at??a.seenAt)||now-(a.at??a.seenAt)<=8000&&(a.at??a.seenAt)<=now+1000) &&
          geo.nm(a,k)*geo.M_PER_NM < Math.max(30,Math.min(55,k.radius||30)));
        const radius=parkingRadius(this.plan?.aircraft);
        // LAT is a virtual carrier; use the scene's Air France codes for its A320 family.
        const af=/^(?:LAT|AFR)/.test(this.plan?.callsign||'')&&/^(?:A318|A319|A320|A321|A20N|A21N)$/.test(this.plan?.aircraft||'');
        try { r = net.toStand(this.lastUser,busy,radius||18,af?['AFR','AF']:[],!!radius); } catch (e) { r = null; }
      }
      if (r && r.stand) {
        this.taxiRoute = { points: r.points, names: r.names, via: r.via, to: 'poste ' + r.stand,
          crossings:r.crossings, stand: r.stand, standPos: r.standPos, standLinked: r.standLinked, gate: r.gate, airline:r.airline||null, source: 'msfs' };
        delete this.flags.parkedSince; delete this.flags.crossingWatch;
        this.sendMap('taxi to stand ' + r.stand, r.via);
        this.emit('stand', { icao: this.arr && this.arr.icao, stand:r.stand, airline:r.airline||null }); // pour préparer le poste dans GSX
        const via = viaPhrase(r.via, lang, Array.isArray(r.crossings));
        const finish = r.standLinked ? '' : (fr ? ', dernier raccord non vérifié, suivez le marquage près du poste' : ', final connection unverified, follow the stand markings');
        return this.say('ground', 'arr', [fr ? 'roulez poste' : 'taxi to stand', { text: r.stand, say: sayName(r.stand, lang) }, via ? ',' : '', via, ...this.crossingNotice(lang), finish, city ? (fr ? ', bienvenue à ' + city : ', welcome to ' + city) : ''], [r.stand,...(r.crossings?.length?[r.crossings[0].rwy]:[])], null, {purpose:'taxi-clearance'});
      }
      this.taxiRoute = null; this.mapInstruction = null; delete this.flags.parkedSince;
      return this.say('ground', 'arr', [fr ? `roulez vers votre poste de stationnement${city ? ', bienvenue à ' + city : ''}, itinéraire non confirmé par la scène` : `taxi to your stand${city ? ', welcome to ' + city : ''}, scenery route not confirmed`]);
    }
    return this.say(this.station, this.stationAptKey || 'dep', [fr ? 'reçu' : 'roger']);
  }

  onLevelRequest(fl) {
    if (this.flags.pendingLevel === fl) this.flags.pendingLevel = null;
    if (!Number.isInteger(fl) || fl < 10 || fl > 600 || !this.phaseIs('climb', 'cruise', 'departure')) return undefined;
    const lang = this.lang(); const fr = lang === 'fr';
    const u = this.lastUser || {};
    const lo = Math.min(u.ialt || 0, fl * 100) - 1000, hi = Math.max(u.ialt || 0, fl * 100) + 1000;
    const conflict = (this.aircraft || []).find((a) => !a.onGround && a.alt != null && a.alt > lo && a.alt < hi && geo.nm(u, a) < 10);
    const role = this.station === 'center' || this.phaseIs('cruise') ? 'center' : 'departure';
    if (conflict) {
      this.flags.levelWanted = fl; this.flags.levelAskedAt = this.now();
      return this.say(role, role === 'center' ? null : 'dep', [fr ? `maintenez, trafic ${P.callsign(conflict.callsign, lang).text}, rappel dans quelques minutes` : `maintain present level, traffic ${P.callsign(conflict.callsign, lang).text}, expect higher shortly`]);
    }
    this.flags.levelWanted = null; this.clearedLevel = fl; this.clearedFt = fl * 100;
    if(this.clearedFt>(u.ialt||0))this.beginClimbClearance(this.clearedFt,u);
    else delete this.flags.climbAssignment;
    const s = this.plan.steps[this.stepIdx];
    if (s && fl >= s.fl) this.stepIdx++;
    return this.say(role, role === 'center' ? null : 'dep', [fl * 100 > (u.ialt || 0) ? (fr ? 'montez' : 'climb') : (fr ? 'descendez' : 'descend'), P.level(fl, lang)], [String(fl)]);
  }

  tryDirectRequest(fix) {
    if (!this.plan || !this.phaseIs('descent', 'approach') || this.station !== 'approach' ||
        this.expect || this.flags.needCheckin || this.flags.ilsPending || this.flags.ilsReady || this.flags.goAroundAt || this.flags.missed || this.flags.missedStrictRejoin ||
        this.arrivalSpacing?.issuedAt || !this.arrRwy ||
        RW.closedSet(this.settings.closed,RW.ends(this.arr?.runways || [])).has(this.arrRwy.name)) return false;
    const fr = this.lang() === 'fr', lang = fr ? 'fr' : 'en';
    const target = typeof fix === 'string' ? fix.toUpperCase() : null;
    const result = descent.directCandidate(this.descentProfile, this.plan, this.arrRwy.name, this.lastUser,
      this.clearedFt, this.aircraft || [], target);
    if (!result.fix) {
      const reasons = {
        procedure: ['procédure ou point non vérifié', 'procedure or fix not verified'],
        'skipped-fix': ['point précédent à conserver sur la STAR', 'preceding STAR fix must be retained'],
        restriction: ['contrainte d’altitude à conserver', 'altitude restriction must be retained'],
        geometry: ['position incompatible avec ce direct', 'position unsuitable for direct routing'],
        traffic: ['trafic sur la trajectoire', 'traffic on the proposed track']
      };
      this.emit('descentDiagnostic', { airport:this.plan.dest.icao, runway:this.arrRwy.name, ft:null, action:'direct', source:'direct refusé : ' + result.reason });
      this.say('approach','arr',[fr ? 'direct impossible' : 'unable direct', ',', reasons[result.reason][fr ? 0 : 1],
        ',', fr ? 'poursuivez l’arrivée' : 'continue the arrival']);
      return true;
    }
    const ident = result.fix.ident;
    this.emit('descentDiagnostic', { airport:this.plan.dest.icao, runway:this.arrRwy.name, ft:this.clearedFt, action:'direct', source:'direct autorisé : ' + ident });
    // Le direct laisse la STAR et ses contraintes intactes ; l'appareil n'est
    // pas piloté par l'ATC. Le pilote choisit/configure le direct dans MSFS.
    this.say('approach','arr',[fr ? 'direct' : 'proceed direct', ident, ',',
      fr ? 'puis poursuivez l’arrivée, restrictions inchangées' : 'then continue the arrival, restrictions unchanged'], [ident]);
    return true;
  }

  matchesArrivalProcedure(rwy = this.arrivalRunway()) {
    if (this.descentProfile?.haneda) return rwy === '34L';
    const planned=runway(this.plan?.dest?.runway);
    return !!planned && rwy===planned;
  }

  cdgFloor(user=this.lastUser,end=this.arrRwy) {
    if(this.clearedFt===4000&&this.cdgFinalClearance&&this.cdgFinalClearance===cdgInitial.routeKey(this.plan,end))return null;
    return cdgInitial.floor(this.plan,end,user,this.cdgArrival,this.now());
  }

  descentHold() {
    if(Number.isFinite(this.lastUser?.at)&&(this.lastUser.at>this.now()+1000||this.now()-this.lastUser.at>6000))return {code:'telemetry'};
    if(this.station==='approach'&&!this.flags.missed&&!this.flags.missedRejoin){const reason=cdgInitial.hold(this.plan,this.arrRwy,this.lastUser,this.clearedFt,this.cdgArrival,this.now());if(reason)return reason;}
    if(this.station==='approach'&&this.flags.ilsTooHigh&&this.arrRwy&&this.lastUser&&!this.flags.missed&&!this.flags.missedRejoin) {
      const rwy=this.arrRwy.name, profile=approach.ilsProfile(this.plan?.dest.icao,rwy,this.arr,this.matchesArrivalProcedure(rwy)?this.plan?.dest.approach:undefined);
      const offer=approach.extensionOffer(this.plan?.dest.icao,rwy,profile,approach.finalGeometry(this.arrRwy,this.lastUser),this.lastUser);
      if(offer)return {code:'extension',ident:String(offer.minRejoin)};
    }
    const planned = this.plan?.dest.runway;
    return descent.holdReason(this.descentProfile, this.lastUser, this.clearedFt,
      planned ? this.matchesArrivalProcedure() : null);
  }

  descentHoldText(reason, fr) {
    if(reason.code==='extension')return [fr?'approche rallongée nécessaire, envisagez un retour sur l’axe à partir de':'extended approach required, plan to rejoin final no closer than',{text:reason.ident,say:P.digits(reason.ident,fr?'fr':'en')},fr?'nautiques du seuil, dernière clairance inchangée, annoncez vos intentions':'miles from threshold, last clearance unchanged, advise intentions'];
    if(reason.code==='via-extension')return [fr?'VIA non confirmée ou descente à préparer, prévoyez si nécessaire un retour sur l’axe à partir de':'arrival VIA unconfirmed or descent to prepare, if needed plan to rejoin final no closer than',{text:reason.ident,say:P.digits(reason.ident,fr?'fr':'en')},fr?'nautiques du seuil, dernière clairance inchangée, annoncez votre VIA ou vos intentions':'miles from threshold, last clearance unchanged, advise your VIA or intentions'];
    if(reason.code==='via-unconfirmed')return [fr?'VIA de l’arrivée non confirmée, dernière clairance inchangée, annoncez votre VIA ou attendez le guidage':'arrival VIA unconfirmed, last clearance unchanged, advise your VIA or expect vectors'];
    if(reason.code==='night-plan')return [fr?'si vous suivez la LORNI trois Yankee prévue, maintenez le niveau sept zéro jusqu’à':'if following the planned LORNI three Yankee, maintain flight level seven zero until',reason.ident,',',fr?'confirmez votre VIA':'confirm your VIA'];
    if (reason.code === 'star') return [fr ? 'jusqu’au point' : 'until', reason.ident, ',',
      fr ? 'la contrainte de l’arrivée reste en vigueur' : 'arrival restriction remains in force'];
    const messages = {
      'off-route': ['route non confirmée, vérifiez votre arrivée', 'route not confirmed, check your arrival'],
      telemetry: ['télémétrie simulateur indisponible, dernière clairance inchangée','simulator telemetry unavailable, last clearance unchanged'],
      'before-tod': ['point de descente pas encore atteint', 'top of descent not reached yet'],
      'existing-clearance': ['rejoignez d’abord le niveau autorisé', 'reach your cleared level first'],
      runway: ['la procédure prévue ne correspond pas à la piste, attendez le guidage', 'planned procedure does not match the runway, expect vectors'],
      unavailable: ['pas de niveau inférieur confirmé, attendez la suite de la clairance', 'no lower level confirmed, expect further clearance']
    };
    return [(messages[reason.code] || messages.unavailable)[fr ? 0 : 1]];
  }

  noteDescentHold(reason, distance) {
    const changed = this.flags.descentHoldReason?.code !== reason.code ||
      this.flags.descentHoldReason?.ident !== reason.ident;
    this.flags.descentHoldReason = reason;
    if(this.cdgArrival&&['via-extension','extension'].includes(reason.code)&&Number.isFinite(+reason.ident))this.cdgArrival.extensionMin=+reason.ident;
    if (changed) this.emit('descentDiagnostic', { airport:this.plan.dest.icao, runway:this.arrRwy?.name || '?',
      ft:null, action:'hold', source:'maintien : ' + reason.code + (reason.ident ? ' ' + reason.ident : '') + (this.cdgArrival? ' · VIA prévue '+cdgInitial.intent(this.plan)+' · heure IAF '+(this.cdgArrival.nightAtIaf===true?'nuit':this.cdgArrival.nightAtIaf===false?'hors créneau':'non confirmée')+' · segment '+(this.cdgArrival.p?.leg??'hors corridor')+' · progression après PG562 '+(this.cdgArrival.afterSeen?'corroborée':'non corroborée') : ''), distance });
  }

  descentTarget() {
    if (!this.descentProfile || !this.lastUser || this.lastUser.onGround || this.flags.ilsPending || this.flags.ilsReady || this.flags.goAroundAt || this.flags.missedRejoin) return null;
    if(Number.isFinite(this.lastUser.at)&&(this.lastUser.at>this.now()+1000||this.now()-this.lastUser.at>6000))return null;
    const plannedRunway = runway(this.plan.dest.runway);
    const matches = this.matchesArrivalProcedure();
    if(this.station==='approach'&&this.phaseIs('descent','approach')&&matches&&(!this.flags.missed&&!this.flags.missedRejoin)) {
      const bridge=cdgInitial.target(this.plan,this.arrRwy,this.lastUser,this.clearedFt,this.cdgArrival,this.now());
      const lilleBridge=lilleInitial.target(this.plan,this.arrRwy,this.lastUser,this.clearedFt);
      if(lilleBridge&&(descent.minimumAhead(this.descentProfile,this.lastUser)||0)<=lilleBridge.fl*100)return lilleBridge;
      if(bridge&&(descent.minimumAhead(this.descentProfile,this.lastUser)||0)<=bridge.fl*100)return bridge;
    }
    const target = descent.nextClearance(this.descentProfile, this.lastUser, this.clearedFt, matches, this.arr?.alt || 0);
    const cdgFloor=this.station==='approach'&&!this.flags.missed&&!this.flags.missedRejoin?this.cdgFloor():null;
    if (target&&(!cdgFloor||target.fl*100>=cdgFloor)) return target;
    if (this.descentProfile.haneda && matches) return null;
    const profile = this.arrRwy && approach.ilsProfile(this.plan?.dest.icao, this.arrRwy.name, this.arr, matches?this.plan?.dest.approach:undefined);
    const enroute = this.station === 'center' && this.phaseIs('cruise', 'climb', 'descent');
    const beforeApproach = this.station === 'approach' && this.phaseIs('descent', 'approach') &&
      !this.flags.ilsPending && !this.flags.ilsReady && !this.flags.goAroundAt &&
      this.arr && this.lastUser && geo.nm(this.lastUser, this.arr) <= 45;
    return enroute || beforeApproach
      ? descent.enrouteFallback(this.descentProfile, this.lastUser, this.clearedFt, this.arr,
        { runwayMatches: !plannedRunway || matches, profileFt: profile?.ft })
      : null;
  }

  handoffForDescent(noLevel = false) {
    if (this.station === 'approach' || this.expect || this.flags.needCheckin) return undefined;
    const a = this.stationInfo('approach', 'arr');
    const fr = a.lang === 'fr';
    if (noLevel) {
      // Changer de fréquence est permis sans niveau calculé, mais jamais
      // laisser croire qu'une descente a été autorisée.
      this.phase = 'approach';
      this.flags.approachCheckin = true;
    }
    const reason = noLevel ? this.descentHold() : null;
    const descending = reason?.code === 'existing-clearance';
    if (reason) this.noteDescentHold(reason, this.arr && this.lastUser ? geo.nm(this.lastUser,this.arr) : null);
    const tx = this.say(this.station, this.stationAptKey, [
      noLevel ? (descending ? (fr ? 'poursuivez la descente autorisée' : 'continue cleared descent') :
        (fr ? 'maintenez votre niveau' : 'maintain present level')) : '',
      ...(reason ? [',', ...this.descentHoldText(reason,fr)] : []),
      noLevel ? ',' : '', fr ? 'contactez' : 'contact', a.name,
      a.freq ? P.freq(a.freq, a.lang) : '', ',', fr ? 'au revoir' : 'good day'
    ]);
    this.handoff('approach', 'arr');
    return tx;
  }

  giveDescent(asked, target = this.descentTarget()) {
    if (!this.phaseIs('cruise', 'climb', 'descent', 'approach') || this.expect || this.flags.needCheckin) return undefined;
    if (!['center', 'approach'].includes(this.station)) return undefined;
    const lang = this.lang(); const fr = lang === 'fr';
    if (this.flags.missed || this.flags.missedRejoin) return undefined;
    if (this.recoverDescentClearance(this.lastUser,asked)) return undefined;
    const initial = this.phaseIs('cruise', 'climb');
    const arr = this.arr || this.plan.dest;
    const distanceToAirport = Number.isFinite(arr.lat) && Number.isFinite(arr.lon) && this.lastUser ? geo.nm(this.lastUser, arr) : Infinity;
    if (!target && !asked) return undefined;
    if (initial && target) {
      this.flags.levelWanted = null; this.flags.pendingLevel = null;
      this.flags.descentGiven = true; this.phase = 'descent';
    }
    const role = this.station, aptKey = role === 'approach' ? 'arr' : null;
    if (!target) {
      if (!asked) return undefined;
      const reason = this.descentHold();
      this.noteDescentHold(reason,distanceToAirport);
      if (reason.code === 'existing-clearance') {
        const vertical=Number.isInteger(this.clearedLevel)?P.level(this.clearedLevel,lang):P.altitude(this.clearedFt,lang);
        return this.say(role, aptKey, [fr ? 'poursuivez la descente autorisée vers' : 'continue cleared descent to',vertical], [String(Number.isInteger(this.clearedLevel)?this.clearedLevel:this.clearedFt)]);
      }
      return this.say(role, aptKey, [fr ? 'maintenez votre niveau' : 'maintain present level', ',', ...this.descentHoldText(reason,fr)]);
    }

    const ft = target.fl * 100;
    const asAltitude = target.unit === 'alt' || /^K/.test(this.plan.dest.icao) && ft < 18000;
    this.clearedLevel = asAltitude ? null : target.fl;
    this.clearedFt = ft;
    delete this.flags.climbAssignment;
    if(target.cdgBridge&&ft===4000)this.cdgFinalClearance=cdgInitial.routeKey(this.plan,this.arrRwy);
    this.flags.descentAt = this.now();
    if (target.fallback) this.flags.estimatedDescent = true;
    const previousHold = this.flags.descentHoldReason;
    delete this.flags.descentHoldReason;
    delete this.flags.spokenStarHold;
    this.emit('descentDiagnostic', { airport: this.plan.dest.icao, runway: this.arrRwy?.name || '?',
      ft, action:previousHold ? 'resume' : 'descent',
      source: (previousHold ? 'reprise après ' + previousHold.code + ' · ' : '') +
        (target.basis || (target.published ? 'STAR' : 'navlog')), distance: target.distance });
    const rwy = this.arrivalRunway();
    if (initial && this.arrRwy?.name) {
      this.flags.arrivalCommittedRunway = this.arrRwy.name;
      this.flags.arrivalBriefRunway = this.arrRwy.name;
    }
    if (initial && rwy) this.recordTrackerArrival(rwy, 'expected');
    const star = initial && this.plan.star && this.matchesArrivalProcedure(rwy) ? (fr ? ', attendez l’arrivée ' : ', expect arrival ') + this.plan.star : '';
    const atDiscretion = initial && (!asked || !descent.descentDue(this.descentProfile, this.lastUser, target, distanceToAirport, this.arr?.alt || 0));
    this.flags.descentAssignment={ft,mode:atDiscretion?'discretion':'immediate',at:this.now(),startAltitude:this.lastUser?.ialt,started:false};
    delete this.flags.descentRecovery;delete this.flags.descentRecoveryNotice;
    const instruction = atDiscretion ? (fr ? 'descendez à votre discrétion' : 'descend at your discretion') : (fr ? 'descendez' : 'descend');
    const vertical = asAltitude ? P.altitude(ft, lang) : P.level(target.fl, lang);
    const crossing = target.exact ? [',',fr ? 'franchissez ' + target.ident + ' à' : 'cross ' + target.ident + ' at', vertical]
      : target.published && target.max != null ?
        [fr ? ', franchissez ' + target.ident + ' à ce niveau ou en dessous' : ', cross ' + target.ident + ' at or below this level'] : [];
    return this.say(role, aptKey, [instruction, vertical, ...crossing, star, initial && rwy ? ',' : '',
      initial && rwy ? (fr ? 'piste' : 'runway') : '', initial && rwy ? P.runway(rwy, lang) : ''],
    [String(asAltitude ? ft : target.fl), ...(initial && rwy ? [rwy] : [])]);
  }

  recordTrackerArrival(rwy, status, reason = null) {
    if (!this.plan || !this.usableRunway('arr', rwy)) return;
    const p = this.plan, prior = this.flags.trackerArrival;
    const changed = prior?.rwy && prior.rwy !== rwy;
    const sourceRow = this.explainObservedRunways()?.arr;
    const source = changed || !prior?.source ? (sourceRow?.runway === rwy ? sourceRow.source : null) : prior.source;
    const changeReason = changed ? (reason || (!this.usableRunway('arr', prior.rwy) ? 'runway_unavailable' : 'atc_update'))
      : (reason || prior?.reason || null);
    this.flags.trackerArrival = {
      callsign: p.callsign, origin: p.origin.icao, dest: p.dest.icao,
      generatedAt: p.generatedAt || null, rwy, status, source, reason: changeReason,
      previous: changed ? prior.rwy : prior?.previous || null,
      star: this.matchesArrivalProcedure(rwy) ? p.star || '' : ''
    };
  }

  announceArrival(user, dArr) {
    if (this.expect || this.flags.needCheckin || this.station !== 'center') return false;
    const rwy = this.arrivalRunway();
    if (!rwy) return false;
    const previous = this.flags.arrivalBriefRunway;
    if (previous === rwy) return false;
    const tod = descent.topOfDescent(this.plan);
    const speed = Math.max(120, Number(user.gs) || 400);
    const remaining = tod ? geo.nm(user, tod) : Math.max(0, dArr - Math.max(0, (user.ialt - (this.arr?.alt || 0)) / 1000 * 3) - 15);
    if (!previous && (!this.phaseIs('cruise') || remaining > speed / 3)) return false;
    const lang = this.lang(), fr = lang === 'fr';
    const ils = this.arr?.ilsRunways?.includes(rwy);
    const star = this.plan.star && this.matchesArrivalProcedure(rwy) ? this.plan.star : '';
    this.recordTrackerArrival(rwy, 'expected');
    this.flags.arrivalBriefRunway = rwy;
    this.flags.arrivalCommittedRunway = rwy;
    const reason = previous && !this.usableRunway('arr', previous)
      ? (fr ? 'piste ' + previous + ' indisponible, changement de piste prévue,' : 'runway ' + previous + ' unavailable, change of expected runway,')
      : previous ? (fr ? 'changement de piste prévue,' : 'change of expected runway,') : '';
    this.say('center', null, [reason,
      fr ? 'attendez' : 'expect', star ? (fr ? 'arrivée ' : 'arrival ') + star + ',' : '',
      ils ? (fr ? 'approche ILS piste' : 'ILS approach runway') : (fr ? 'approche piste' : 'approach runway'), P.runway(rwy, lang)], null, null, { expectedApproach: { rwy, ils: !!ils, star } });
    return true;
  }

  // A center check-in changes the radio phase to 'cruise' even while
  // the aircraft is still climbing. Remember an ACTUAL climb instruction
  // separately from the last cleared level, which may instead be a hold
  // or descent clearance. Use only fresh pressure-altitude observations.
  beginClimbClearance(ft, user) {
    this.flags.climbAssignment={ft,reached:false,peakFt:null,progressFt:null,progressAt:null,sampleAt:null};
    this.observeClimbClearance(user);
  }

  observeClimbClearance(user) {
    const a=this.flags.climbAssignment, now=this.now();
    if(!a||a.ft!==this.clearedFt||a.reached||user?.onGround!==false||
       !Number.isInteger(this.clearedLevel)||!Number.isFinite(user.pressureAlt)||
       !Number.isFinite(user.at)||user.at>now+1000||now-user.at>6000||
       (a.sampleAt!==null&&user.at<=a.sampleAt))return;
    const ft=user.pressureAlt;
    a.sampleAt=user.at;
    // Once the assigned level has actually been acquired (including an
    // overshoot), no subsequent climb grace may protect an excursion.
    if(ft>=a.ft-600){a.reached=true;return;}
    a.peakFt=a.peakFt===null?ft:Math.max(a.peakFt,ft);
    // Cumulative real gain, not the instantaneous VS: accelerating the
    // aircraft can briefly reduce the climb rate, or even level it off.
    if(a.progressFt===null||ft>=a.progressFt+75){a.progressFt=ft;a.progressAt=user.at;}
  }

  activeClimbProgress(user, altitude) {
    const a=this.flags.climbAssignment;
    if(!this.phaseIs('cruise')||a?.ft!==this.clearedFt||a.reached||
       a.sampleAt!==user.at||a.progressAt===null)return null;
    // A material reversal or sixty seconds without sustained gain ends
    // the grace; two distinct fresh deviations still need confirmation.
    return a.peakFt-altitude<=250 && user.at-a.progressAt<60000;
  }

  // Keep the last assigned level across Fenix altitude excursions/recovery.
  // Never infer a new clearance from an altitude sample or assume an actual
  // descent is completed. Two distinct fresh simulator measurements are
  // required before issuing a repeat; the repeat never changes the assignment.
  recoverDescentClearance(user, asked=false) {
    if (!this.phaseIs('cruise','descent','approach')||!['center','approach'].includes(this.station)||
        this.flags.ilsPending||this.flags.ilsReady||this.flags.missed||this.flags.missedRejoin||this.flags.goAroundAt||
        this.expect||this.flags.needCheckin||user?.onGround!==false||!Number.isFinite(this.clearedFt)||
        !Number.isFinite(user.at)||user.at>this.now()+1000||this.now()-user.at>6000||
        !Number.isFinite(user.vs)) return false;
    const isFl=Number.isInteger(this.clearedLevel), altitude=isFl?user.pressureAlt:user.ialt;
    if (!Number.isFinite(altitude)) return false;
    const diff=altitude-this.clearedFt;
    const earlyLow=diff< -900;
    this.observeClimbClearance(user);
    const climbProgress=earlyLow?this.activeClimbProgress(user,altitude):null;
    if(earlyLow&&climbProgress===true&&!asked){
      // Do not turn samples of lawful progress into evidence of a deviation.
      if(this.flags.descentRecovery?.ft===this.clearedFt)
        delete this.flags.descentRecovery;
      return true;
    }
    if(earlyLow&&this.phase==='approach'&&this.station==='approach'&&this.arrRwy&&this.matchesArrivalProcedure()){
      const profile=approach.ilsProfile(this.plan.dest.icao,this.arrRwy.name,this.arr,this.plan.dest.approach);
      const starFloor=this.descentProfile?descent.minimumAhead(this.descentProfile,user):null;
      // The Lille finals both publish 2000 ft. Only permit the approach
      // handler to consider clearance at the exact confirmed final geometry.
      if(profile?.source==='SIA-LFQQ-12/26'&&(starFloor==null||starFloor<=profile.ft)&&
        approach.readyForIls(profile,approach.finalGeometry(this.arrRwy,user),user))return false;
    }
    const assignment=this.flags.descentAssignment;
    if(assignment?.ft===this.clearedFt&&user.vs< -300&&Number.isFinite(assignment.startAltitude)&&assignment.startAltitude-altitude>=500)assignment.started=true;
    // A discretion clearance deliberately permits a later start. Do not
    // treat a level aircraft before its TOD as an altitude excursion.
    const progress=this.descentProfile?.tod?descent.progress(this.descentProfile.points,user):null;
    const pastTod=Number.isFinite(progress)&&progress>=this.descentProfile.tod.at+5;
    const discretionaryWaiting=assignment?.ft===this.clearedFt&&assignment.mode==='discretion'&&!assignment.started&&!pastTod&&!asked;
    const returningHigh=!discretionaryWaiting&&diff>1000&&this.phaseIs('descent','approach')&&user.vs> -300&&
      this.now()-(this.flags.descentAt??-Infinity)>=45000;
    let r=this.flags.descentRecovery;
    if (!earlyLow&&!returningHigh) {
      if(r&&r.ft===this.clearedFt&&Math.abs(diff)<=600) {
        delete this.flags.descentRecovery;delete this.flags.descentRecoveryNotice;
        this.emit('descentDiagnostic',{airport:this.plan.dest.icao,runway:this.arrRwy?.name||'?',ft:this.clearedFt,
          action:'resume',source:'niveau autorisé retrouvé après écart altimétrique'});
      }
      return false;
    }
    const direction=earlyLow?'low':'high';
    if (!r||r.ft!==this.clearedFt||r.direction!==direction||user.at-r.at>8000||user.at<r.at) {
      r=this.flags.descentRecovery={ft:this.clearedFt,direction,at:user.at,count:1,reportedAt:null};
    } else if(user.at>r.at) {r.at=user.at;r.count++;}
    if(r.count<2)return true; // do not send new descent based on an anomalous altitude
    // Pilot already climbing back towards the assigned level: no unsolicited repeat.
    if(direction==='low'&&user.vs>=300&&!asked&&climbProgress!==false)return true;
    const notice=this.flags.descentRecoveryNotice;
    // The automatic collationnement may take more than eight seconds;
    // reset evidence on a long gap, but NEVER reset the radio cooldown.
    if(!asked&&notice?.ft===this.clearedFt&&notice.direction===direction&&this.now()-notice.at<90000)return direction==='low';
    r.reportedAt=this.now();
    this.flags.descentRecoveryNotice={ft:this.clearedFt,direction,at:r.reportedAt};
    if(direction==='high'&&assignment?.ft===this.clearedFt)assignment.mode='immediate';
    const lang=this.lang(),fr=lang==='fr';
    const vertical=isFl?P.level(this.clearedLevel,lang):P.altitude(this.clearedFt,lang);
    this.emit('descentDiagnostic',{airport:this.plan.dest.icao,runway:this.arrRwy?.name||'?',ft:this.clearedFt,
      action:'recovery',source:direction==='low'?'écart sous le niveau autorisé':'retour au-dessus du niveau autorisé'});
    this.say(this.station,this.stationAptKey,[fr?'vérifiez votre altitude, dernière clairance':'check your altitude, last clearance',
      ',',direction==='low'?(fr?'rejoignez':'return to'):(fr?'poursuivez la descente vers':'continue descent to'),vertical],
      [String(isFl?this.clearedLevel:this.clearedFt)],null,{purpose:'descent-clearance-recovery'});
    return true;
  }

  continueDescent(user) {
    if (this.expect || this.flags.needCheckin || this.flags.ilsReady || this.flags.ilsPending || this.flags.goAroundAt) return false;
    const target = this.descentTarget();
    if (!target) return false;
    // PG562 -> IG26L is short. Once the previous FL070 clearance is
    // collationed and the confirmed after-segment has room, don't miss the
    // available descent window simply because the usual 45 s timer remains.
    if(this.now()-(this.flags.descentAt??-Infinity)<45000&&!(target.cdgBridge&&this.clearedFt===7000&&target.fl===40&&Math.abs(user.ialt-7000)<650))return false;
    if (this.phase === 'approach' && !target.published && !target.fallback) return false;
    if (target.fallback && user.ialt > (this.clearedFt ?? user.ialt) + 600) return false;
    const needed = Math.max(0, user.ialt - target.fl * 100) / 300 + 8;
    if (user.ialt - (this.clearedFt ?? user.ialt) > 1200 && target.distance > needed) return false;
    return !!this.giveDescent(false, target);
  }

  tryRequestedRunway(request) {
    if(!this.plan||this.expect||this.flags.needCheckin)return false;
    const departure=this.phaseIs('gate','cleared','push','taxi','holding');
    const arrival=this.phaseIs('climb','cruise','descent','approach','final');
    if(!departure&&!arrival)return false;
    const role=departure?'dep':'arr';
    const info=this.runwayChoices()?.[role];
    if(!info?.icao)return false;
    const lang=this.lang(),fr=lang==='fr';
    const reply=parts=>{this.say(this.station,this.stationAptKey,parts);return true;};
    if(info.locked)return reply([fr?'changement de piste indisponible à cette phase, poursuivez la dernière clairance':
      'runway change unavailable at this stage, continue last clearance']);
    const reasonable=x=>x.m>=2000&&x.face!=null&&x.face>=-5&&x.cross!=null&&x.cross<=25;
    if(!request) {
      const alternatives=info.ends.filter(x=>x.name!==info.active&&reasonable(x)).slice(0,2);
      if(!alternatives.length)return reply([fr?'aucune autre piste proposée avec le vent actuel':'no alternate runway offered with current wind']);
      return reply([fr?'autres pistes disponibles :':'alternate runways available:',...alternatives.flatMap((x,i)=>[i?',':'',P.runway(x.name,lang)]),
        ',',fr?'précisez la piste souhaitée':'say requested runway']);
    }
    const candidate=info.ends.find(x=>x.name===request);
    if(!candidate)return reply([fr?'piste indisponible ou fermée':'runway unavailable or closed',P.runway(request,lang)]);
    if(!reasonable(candidate))return reply([fr?'changement refusé, vent ou longueur de piste non compatibles avec le guidage du simulateur':
      'unable runway change, wind or runway length outside simulator guidance limits']);
    if(info.active===request)return reply([fr?'piste déjà prévue':'runway already planned',P.runway(request,lang)]);
    if(!this.setRunwayChoice(role,info.flight,request).ok)return false;
    if(role==='arr') {
      this.arrivalSpacing=null;this.spacingVector=null;
      const ils=!!(this.arr?.ilsRunways?.includes(request)||approach.ilsProfile(this.plan?.dest.icao, request, this.arr, this.plan?.dest.approach));
      const star=request===this.plan.dest.runway?this.plan.star||'':'';
      this.flags.arrivalBriefRunway=request;
      this.flags.arrivalCommittedRunway=request;
      this.recordTrackerArrival(request,'expected','pilot_request');
      this.say(this.station,this.stationAptKey,[fr?'à votre demande, changement de piste prévue, attendez':
        'at your request, change of expected runway, expect',ils?(fr?'approche ILS piste':'ILS approach runway'):(fr?'piste':'runway'),
        P.runway(request,lang)],null,null,{expectedApproach:{rwy:request,ils,star}});
      this.emit('arrivalDiagnostic',{phase:this.phase,reason:'pilot-runway-request',runway:request,previous:info.active});
      return true;
    }
    return reply([fr?'à votre demande, attendez piste':'at your request, expect runway',P.runway(request,lang)]);
  }

  spacingVectorContext() {
    const user=this.lastUser, runway=this.arrRwy;
    const profile=approach.ilsProfile(this.plan?.dest.icao, runway?.name, this.arr, this.plan?.dest.approach);
    const starMin=Math.max(this.descentProfile && user ? descent.minimumAhead(this.descentProfile,user)||0 : 0, this.cdgFloor(user,runway)||0)||null;
    return {user,runway,profile,starMin,airport:this.arr,contacts:this.aircraft,now:this.now(),clearedFt:this.clearedFt};
  }

  trySpacingVector() {
    const current=this.arrivalSpacing;
    if(this.phase!=='approach'||this.station!=='approach'||this.expect||this.flags.ilsPending||this.flags.ilsReady||
       this.flags.needCheckin||this.flags.missed||this.flags.missedRejoin||this.flags.goAroundAt||this.spacingVector||!current?.issuedAt||
       this.now()-current.issuedAt>90000||current.runway!==this.arrRwy?.name)return false;
    const v=spacingVectorPlan({...this.spacingVectorContext(),leadKey:current.objectId});
    if(!v)return false;
    this.spacingVector=v;
    const lang=this.lang(),fr=lang==='fr';
    this.say('approach','arr',[fr?'prenez le cap':'fly heading',{text:v.heading,say:P.digits(v.heading,lang)},',',
      fr?'pour espacement trafic, maintenez votre altitude, attendez le retour vers l’axe':
         'for traffic spacing, maintain present altitude, expect a heading back to final'],[v.heading],null,{purpose:'arrival-spacing-vector'});
    v.pending=this.expect;
    return true;
  }

  continueSpacingVector(user) {
    const v=this.spacingVector;
    if(v?.stage!=='offset')return false;
    if(v.rwy!==this.arrRwy?.name||this.flags.goAroundAt||user.onGround){this.spacingVector=null;return false;}
    const t=this.now()-v.at, q=RW.project(this.arrRwy,user);
    if(this.flags.needCheckin)return true;
    if(this.expect) {
      if(this.expect!==v.pending||t<35000)return true;
      this.expect=null;
      this.spacingVector={...v,stage:'joined',pending:null};
      const fr=this.lang()==='fr';
      this.say('approach','arr',[fr?'guidage d’espacement annulé, attendez la suite de l’approche':
        'spacing vector cancelled, expect further approach instructions']);
      return true;
    }
    if(t<16000&&-q.along>21*geo.M_PER_NM)return true;
    const lang=this.lang(),fr=lang==='fr';
    const join=spacingVectorPlan({...this.spacingVectorContext(),current:v});
    if(join&&(Math.abs(q.cross)>=.25*geo.M_PER_NM||t>=28000)){
      this.spacingVector={...v,stage:'joined'};
      this.say('approach','arr',[fr?'prenez le cap':'fly heading',{text:join.heading,say:P.digits(join.heading,lang)},',',
        fr?'rejoignez l’axe, maintenez votre altitude, attendez l’autorisation ILS':
           'rejoin the final course, maintain present altitude, expect ILS clearance'],[join.heading],null,{purpose:'arrival-spacing-rejoin'});
      return true;
    }
    if(t<42000&&-q.along>21*geo.M_PER_NM)return true;
    // Si la trajectoire prévue n'est plus possible, pas de nouveau cap improvisé.
    // Le traitement ILS reprend seulement si le pilote revient sur l'axe.
    this.spacingVector={...v,stage:'unable'};
    this.say('approach','arr',[fr?'retour vers l’axe indisponible, maintenez votre altitude, annoncez vos intentions':
      'unable to vector back to final, maintain present altitude, advise intentions']);
    return true;
  }

  arrivalOrder(user = this.lastUser) {
    return arrivalOrder({airport:this.arr, runway:this.arrRwy, user, contacts:this.aircraft,
      now:this.now(), ownCallsign:this.plan?.callsign});
  }

  missedTrafficHold(user) {
    if (!this.flags.missedRejoin || this.arr?.icao!=='LFPG' || this.arrRwy?.name!=='27R') return false;
    const sequence=this.arrivalOrder(user), now=this.now();
    const current=this.flags.missedTraffic;
    if (sequence && sequence.gap<6) {
      this.flags.missedTraffic={...sequence,lastSeen:now};
      if (!current || current.objectId!==sequence.objectId) {
        const lang=this.lang(),fr=lang==='fr';
        this.say('approach','arr',[fr?'nouvelle approche en attente, trafic devant vous':'new approach on hold, traffic ahead',
          P.callsign(sequence.callsign,lang),',',fr?'n’interceptez pas sans autorisation':'do not intercept without clearance']);
      }
      return true;
    }
    // Une brève perte de télémétrie ne suffit pas à réautoriser une nouvelle approche.
    if (!sequence && current && now-current.lastSeen<8000) return true;
    delete this.flags.missedTraffic;
    return false;
  }

  tryArrivalSpacing(user) {
    if (this.station!=='approach' || this.phase!=='approach' || this.expect ||
        this.flags.needCheckin || this.flags.ilsPending || this.flags.missed || this.flags.missedRejoin || Number.isFinite(this.flags.goAroundAt)) return false;
    const now=this.now();
    const row=sequenceArrival({airport:this.arr,runway:this.arrRwy,user,contacts:this.aircraft,now,ownCallsign:this.plan.callsign});
    if (!row) { if (!this.arrivalSpacing?.issuedAt) this.arrivalSpacing=null; return false; }
    let prev=this.arrivalSpacing;
    if (!prev || prev.runway!==row.runway || (!prev.issuedAt && (prev.objectId!==row.objectId || prev.callsign!==row.callsign || now-prev.lastSeen>6000))) {
      this.arrivalSpacing={...row,firstSeen:now,lastSeen:now,ownAt:user.at ?? user.seenAt};
      return false;
    }
    prev.lastSeen=now;
    // Deux mesures propres, dans le temps, avant de parler. Une seule instruction
    // de vitesse par piste, limitée à l'approche intermédiaire.
    if (Number.isFinite(prev.issuedAt) || now-prev.firstSeen<2500 || (user.at ?? user.seenAt)<=prev.ownAt || row.leadAt<=prev.leadAt) return false;
    const fr=this.lang(this.arr.icao)==='fr', lang=fr?'fr':'en';
    this.arrivalSpacing={...row,issuedAt:now};
    const speed={text:String(row.speed),say:P.digits(String(row.speed),lang)};
    const lead=P.callsign(row.callsign,lang);
    this.say('approach','arr',[fr?'si possible, réduisez à':'if able, reduce speed to',speed,fr?'nœuds jusqu’à 12 nautiques du seuil':'knots until 12 miles from threshold',
      ',',fr?'trafic devant vous':'traffic ahead',lead],null,null,{purpose:'arrival-spacing'});
    return true;
  }

  handleHaneda34L(user, end) {
    if (!haneda.matchingIls(this.plan,end?.name,this.descentProfile)) return false;
    const profile=haneda.ils;
    const geometry=approach.finalGeometry(end,user);
    const lang=this.lang(), fr=lang==='fr';
    const target=haneda.afterWedge(user);
    if (!this.flags.hanedaTerminalDescent && target && this.clearedFt === 8000 &&
        Math.abs(user.ialt-8000)<=350 && (user.ialt-profile.ft) <= Math.max(0,target.remaining-.3)*590) {
      // The short published leg starts only after WEDGE at 8000 ft.
      this.flags.hanedaTerminalDescent=true;
      this.clearedFt=profile.ft; this.clearedLevel=null;
      delete this.flags.descentHoldReason; delete this.flags.spokenStarHold;
      this.emit('descentDiagnostic',{ airport:'RJTT',runway:'34L',ft:profile.ft,action:'descent',
        source:'ILS Z · après WEDGE, via ARLON',distance:target.remaining });
      this.say('approach','arr',[fr?'descendez à':'descend to',P.altitude(profile.ft,lang),',',
        fr?'via ARLON, attendez approche ILS Z piste':'via ARLON, expect ILS Z approach runway',
        P.runway('34L',lang)],['5000']);
      return true;
    }
    const inbound = haneda.readyForIls(geometry,user);
    const rejoin = this.flags.missedRejoin===true;
    if (inbound && (rejoin || this.flags.hanedaTerminalDescent && this.clearedFt===profile.ft)) {
      if(rejoin) { this.clearedFt=profile.ft; this.clearedLevel=null; }
      this.flags.ilsPending=true;
      this.recordTrackerArrival('34L','approach');
      this.say('approach','arr',[fr?'autorisé approche ILS Z piste':'cleared ILS Z approach runway',
        P.runway('34L',lang),',',fr?'maintenez':'maintain',P.altitude(profile.ft,lang),
        fr?'jusqu’à interception du plan':'until glide path interception'],['34L','5000'],()=>{
        this.flags.ilsPending=false;
        if(this.phase==='approach' && this.arrivalRunway()==='34L') {
          this.flags.ilsReady=true; delete this.flags.missedRejoin; delete this.flags.missedTraffic;
        }
      });
    } else if (geometry.ahead>profile.ifNm-1 && geometry.ahead<profile.ifNm+4 &&
        geometry.cross<2 && geometry.heading!=null && geometry.heading<55 &&
        Number.isFinite(user.ialt) && user.ialt>profile.ft+300 && !this.flags.hanedaTooHigh) {
      this.flags.hanedaTooHigh=true;
      this.say('approach','arr',[fr?'approche ILS Z non autorisée, trop haut pour l’interception, annoncez vos intentions' :
        'unable ILS Z clearance, too high for intercept, advise intentions']);
    }
    return true;
  }

  holdUnavailableArrival(role) {
    const old = this.flags.trackerArrival?.rwy || this.arrRwy?.name;
    if (!old || this.usableRunway('arr',old) || this.arrivalRunway()) {
      delete this.flags.arrivalClosureNotice;
      return false;
    }
    const key = role + '/' + old;
    if (this.flags.arrivalClosureNotice !== key) {
      this.flags.arrivalClosureNotice = key;
      if (this.flags.ilsPending || this.flags.landingCleared) this.expect = null;
      this.flags.ilsPending = false;
      this.flags.ilsReady = false;
      this.flags.landingCleared = false;
      this.spacingVector = null;
      const fr = this.lang(this.plan.dest.icao) === 'fr';
      this.say(role,'arr',[fr ? 'piste' : 'runway',P.runway(old,fr ? 'fr' : 'en'),',',
        role === 'tower'
          ? (fr ? 'indisponible, atterrissage non autorisé, annoncez vos intentions' :
            'unavailable, not cleared to land, advise intentions')
          : (fr ? 'indisponible, n’interceptez pas sans autorisation, indiquez la piste souhaitée' :
            'unavailable, do not intercept without clearance, report requested runway')]);
    }
    return true;
  }

  arrivalRunwayTraffic(e) {
    const now=this.now(), key=e ? this.plan.dest.icao+'/'+e.name : null;
    const watch=this.flags.arrivalRunwayWatch?.key===key ? this.flags.arrivalRunwayWatch :
      (this.flags.arrivalRunwayWatch={key,blocked:new Map()});
    const list=this.runwayContacts('arr',now);
    if (!e) return {free:true,ahead:[],uncertain:[]};
    const st=this.runwayTraffic(e,'arr',list,4);
    const myDist=Math.max(0,-RW.project(e,this.lastUser||{}).along/geo.M_PER_NM);
    const ahead=st.final.filter(a=>a.distNm<myDist-.5);
    const identifier=a=>a.objectId!=null?'obj:'+a.objectId:a.callsign?'cs:'+a.callsign:null;
    const blockers=new Set();
    for (const a of [...st.on,...ahead]) {
      const k=identifier(a), at=a.at??a.seenAt;
      if (!k || !Number.isFinite(at)) continue;
      blockers.add(k);
      watch.blocked.set(k,{at,contact:a});
    }
    const current=new Map(list.map(a=>[identifier(a),a]));
    const uncertain=[];
    for (const [k,p] of watch.blocked) {
      if (blockers.has(k)) continue;
      const a=current.get(k), at=a?.at??a?.seenAt;
      // Only a newer physical position, no longer obstructing, releases a
      // previous blocker. Missing/old reports cannot confirm a runway clear.
      if (Number.isFinite(at)&&at>p.at) watch.blocked.delete(k);
      else uncertain.push(p.contact);
    }
    return {...st,ahead,uncertain};
  }

  tryLanding(asked) {
    const e = this.arrRwy;
    const lang = this.lang(this.plan.dest.icao); const fr = lang === 'fr';
    const rwy = this.arrivalRunway();
    if (!rwy) {
      if (asked) return this.say('tower', 'arr', [fr ? 'atterrissage non autorisé, aucune piste confirmée' : 'not cleared to land, no runway confirmed']);
      return;
    }
    const st = this.arrivalRunwayTraffic(e);
    const ahead=st.ahead;
    const groundUnknown=!!this.flags.missedArrivalGuard&&!this.missedGroundFresh();
    if (!st.free || ahead.length || st.uncertain.length || groundUnknown) {
      this.flags.waitLanding = true;
      if (asked || !this.flags.toldContinue) {
        this.flags.toldContinue = true;
        return this.say('tower', 'arr', [fr ? 'continuez l’approche' : 'continue approach', ahead.length ? (fr ? `, numéro ${ahead.length + 1}` : `, number ${ahead.length + 1}`) : st.uncertain.length && st.free ? (fr ? ', contact trafic perdu, piste non confirmée libre' : ', traffic contact lost, runway not confirmed clear') : groundUnknown && st.free ? (fr ? ', piste non confirmée libre' : ', runway not confirmed clear') : (st.reserved&&!st.on.length?(fr?', piste réservée au trafic IA':', runway reserved for AI traffic'):(fr ? ', piste occupée' : ', runway occupied'))]);
      }
      return undefined;
    }
    this.recordTrackerArrival(rwy, 'landing');
    this.flags.waitLanding = false; this.flags.landingCleared = true; this.flags.toldContinue = false;
    this.emit('hold', { icao: this.plan.dest.icao, ms: 4 * 60000 });
    const w = this.lastUser && this.lastUser.wind;
    return this.say('tower', 'arr', [fr ? 'piste' : 'runway', P.runway(rwy, lang), ',', fr ? 'autorisé atterrissage' : 'cleared to land', ',', P.wind(w, lang)], [rwy]);
  }

  onGoAround(ordered = false, detected = null, uncertain = false) {
    if (!(this.phaseIs('final','approach') || this.phase==='descent' && this.station==='approach') ||
        this.flags.missed || this.lastUser?.onGround === true) return;
    const lang = this.lang(this.plan.dest.icao), fr = lang === 'fr';
    const role = this.station === 'approach' ? 'approach' : 'tower';
    const rwy = this.arrRwy?.name;
    // Annule le collationnement, les réponses différées et l'ancienne clairance.
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    clearTimeout(this.copilotTimer);
    this.expect = null; this.clearedFt = null; this.clearedLevel = null;
    this.arrivalSpacing = null;
    for (const k of ['landingCleared','waitLanding','toldContinue','ilsReady','ilsPending','ilsTooHigh','ilsVectorAt','estimatedDescent',
      'needCheckin','approachCheckin','arrivalBriefRunway','missedRejoin','missedTraffic','arrivalVector','descentHoldReason','spokenStarHold',
      'hanedaTerminalDescent','hanedaTooHigh','missedArrivalGuard']) delete this.flags[k];
    if(this.plan.dest.icao!=='ENGM')delete this.flags.arrivalRunwayWatch;
    this.spacingVector=null;this.arrivalSpacing=null;
    const now=this.now(),strict=this.plan.dest.icao==='ENGM',published=strict?this.missedConfirmed():null;
    delete this.flags.missedConfirmation;
    delete this.flags.missedStrictRejoin;
    this.flags.goAroundAt = now;
    delete this.flags.goAroundTrace;
    this.flags.missed = { stage:'climb', role, started:detected?.started ?? now, startAlt:detected?.startAlt ?? this.lastUser?.ialt,
      sampleAt:this.lastUser?.at ?? this.lastUser?.seenAt ?? now, left:false,strict,procedure:published,terminalSeen:false,completed:false };
    this.emit('arrivalDiagnostic',{phase:this.phase,reason:ordered?(uncertain?'missed-runway-unconfirmed':'missed-runway-occupied'):detected?'missed-climb-detected':'missed-pilot-reported',runway:rwy});
    this.phase = 'approach';
    this.recordTrackerArrival(rwy, 'expected');
    const verified=this.plan.dest.icao==='LFPG' && rwy==='27R';
    return this.say(role,'arr',[ordered ? (uncertain ? (fr ? 'remettez les gaz, je répète, remettez les gaz, piste non confirmée libre' : 'go around, I say again, go around, runway not confirmed clear') : (fr ? 'remettez les gaz, je répète, remettez les gaz, piste occupée' : 'go around, I say again, go around, runway occupied')) :
      detected ? (fr ? 'remise de gaz détectée, ancienne autorisation annulée' : 'go-around detected, previous clearance cancelled') :
      (fr ? 'remise de gaz reçue' : 'going around acknowledged'), ',',
      published ? (fr?'montez suivant la procédure publiée de remise de gaz':'climb via the published missed approach') :
      verified ? (fr ? 'montez suivant la procédure publiée de remise de gaz' : 'climb via the published missed approach') :
      (fr ? 'suivez la procédure publiée de remise de gaz si disponible, sinon annoncez vos intentions' :
        'follow the published missed approach if available, otherwise advise intentions'),
      published&&this.missedFresh()&&this.lastUser.ialt<published.initialFt-200?',':'',
      published&&this.missedFresh()&&this.lastUser.ialt<published.initialFt-200?(fr?'montez à':'climb to'):'',
      published&&this.missedFresh()&&this.lastUser.ialt<published.initialFt-200?P.altitude(published.initialFt,lang):'']);
  }

  detectGoAround(user) {
    if (!this.phaseIs('final','approach') || this.flags.missed) {
      if (user.onGround===true) this.flags.goAroundTrace=goAround.observe(this.flags.goAroundTrace,user,this.now(),false).state;
      else if (!this.flags.missed && !(this.now()-(this.flags.goAroundTrace?.groundAt ?? -Infinity)<12000))
        delete this.flags.goAroundTrace;
      return false;
    }
    const e=this.arrRwy;
    const g=e && [user.lat,user.lon].every(Number.isFinite) ? approach.finalGeometry(e,user) : null;
    const onAxis=g && g.ahead>=-0.65 && g.ahead<=7 && g.cross<=.45 && g.heading!=null && g.heading<=35;
    const established=this.phase==='final' ? (g ? onAxis : true) :
      !!(onAxis && (this.flags.ilsPending || this.flags.ilsReady || g.ahead<=4));
    const r=goAround.observe(this.flags.goAroundTrace,user,this.now(),established);
    this.flags.goAroundTrace=r.state;
    if (!r.detected) return false;
    this.onGoAround(false,r.detected);
    return !!this.flags.missed;
  }

  updateMissedApproach(user) {
    const m=this.flags.missed;
    if (!m || user.onGround !== false) return;
    const runway=this.arrRwy;
    const g=runway && Number.isFinite(user.lat) && Number.isFinite(user.lon) ? approach.finalGeometry(runway,user) : null;
    const sampleAt=user.at ?? user.seenAt ?? this.now();
    if (!Number.isFinite(sampleAt) || sampleAt<=m.sampleAt || sampleAt>this.now()+1000 ||
        this.now()-sampleAt>8000 || !Number.isFinite(user.ialt)) return;
    m.sampleAt=sampleAt;
    if(m.strict&&runway)this.arrivalRunwayTraffic(runway);
    if(m.strict&&m.procedure){
      const p=this.missedProfile();
      if(!p||p.identity!==m.procedure.identity||p.dataAt!==m.procedure.dataAt){m.procedure=null;m.completed=false;}
      else if(m.stage==='rejoin'&&m.left&&Number.isFinite(user.lat)&&Number.isFinite(user.lon)&&geo.nm(user,p.terminal)<=1&&user.ialt>=p.initialFt-250)
        m.terminalSeen=true;
    }
    if (g && (g.ahead<=2 || g.cross>3 || (g.heading!=null && g.heading>=100))) m.left=true;
    if (m.stage==='climb') {
      if (!Number.isFinite(m.startAlt)) { m.startAlt=user.ialt; return; }
      const confirmedClimb=user.ialt>=m.startAlt+500 && (!Number.isFinite(user.vs) || user.vs>=-100);
      if (this.now()-m.started<10000 || !Number.isFinite(user.agl) || user.agl<900 || !confirmedClimb) return;
      if (m.role==='tower') {
        const a=this.stationInfo('approach','arr');
        m.stage='contact';
        this.say('tower','arr',[a.lang==='fr'?'contactez':'contact',a.name,a.freq ? P.freq(a.freq,a.lang) : '']);
        this.handoff('approach','arr');
      } else {
        m.stage='contact';
        this.flags.needCheckin=true;
        this.onCheckin();
      }
      return;
    }
    if (m.stage!=='rejoin' || !m.left || !g || !this.usableRunway('arr',runway.name)) return;
    if(m.strict){
      // Unknown X/holds/variants do not receive a fabricated automatic rejoin.
      // Even verified Y requires actual terminal observation + pilot report.
      const p=this.missedProfile(),final=approach.ilsProfile(this.plan?.dest.icao,runway.name,this.arr,p?.label);
      if(!m.completed||!m.procedure||!p||p.identity!==m.procedure.identity||p.dataAt!==m.procedure.dataAt||
        !p.identity.startsWith('4/')||final?.source!=='MSFS-navdata'||final.variant!=='Y'||
        !approach.readyForIls(final,g,user))return;
      if(!this.missedTrafficFresh())return;
      const traffic=this.arrivalRunwayTraffic(runway);
      const seq=this.arrivalOrder(user);
      if(!traffic.free||traffic.uncertain.length||traffic.ahead.length||seq&&seq.gap<6)return;
      // Preserve snapshot until the actual new clearance is read back.
      this.flags.missedStrictRejoin=m;
    }
    const profile=approach.ilsProfile(this.plan?.dest.icao, runway.name, this.arr, this.plan?.dest.approach);
    const cdg=this.plan.dest.icao==='LFPG' && runway.name==='27R';
    const tokyo=haneda.matchingIls(this.plan,runway.name,this.descentProfile);
    if (tokyo ? !haneda.readyForIls(g,user) :
      cdg ? (g.ahead<8 || g.ahead>30 || g.cross>5 || g.heading==null || g.heading>95) :
      !profile || !approach.readyForIls(profile,g,user)) return;
    // Réarme uniquement le guidage ILS, pas la descente ni les paliers de l'ancienne STAR.
    delete this.flags.goAroundAt;
    delete this.flags.missed;
    this.flags.missedRejoin=true;
  }

  // ---------- ce qui se déclenche tout seul selon la position ----------
  // user : état de votre avion ; aircraft : avions IA [{ callsign, lat, lon, alt, gs, onGround }]
  tick(user, aircraft) {
    this.lastUser = user; this.aircraft = aircraft || [];
    if (!this.plan || !user) { this.cdgArrival=null; if(this.flags.missedStrictRejoin)this.invalidateMissedProcedure(); return; }
    this.observeClimbClearance(user);
    const fr = this.lang() === 'fr';
    const busy = this.now() - this.lastUserTx < this.delay + 1500;
    // calage au démarrage : en vol ou loin de l'aéroport de départ
    if (this.phase === 'gate' && this.dep) {
      const dDep = geo.nm(user, this.dep);
      if (!user.onGround && user.agl > 1500) this.resync(user);
      else if (dDep > 5 && this.arr && geo.nm(user, this.arr) < 5) { this.phase = 'parking'; this.station = 'ground'; this.stationAptKey = 'arr'; }
    }
    this.runways();
    this.cdgArrival=!this.flags.missed&&!this.flags.missedRejoin?cdgInitial.observe(this.cdgArrival,this.plan,this.arrRwy,user,this.now()):null;
    if (this.detectGoAround(user)) return;
    if (this.phaseIs('holding') && this.flags.waitTakeoff) this.departureTraffic(this.depRwy);
    if (busy) return;
    if (user.onGround && this.phaseIs('taxi', 'holding') && this.departureClosed()) {
      if (!this.expect && !this.flags.departureClosureHold) {
        this.flags.departureClosureHold = true;
        this.holdForClosure(this.station === 'tower' ? 'tower' : 'ground');
      }
      return;
    }
    this.flags.departureClosureHold = false;
    if (this.monitorTaxi(user)) return;
    if(this.recoverDescentClearance(user))return;
    const dDep = this.dep ? geo.nm(user, this.dep) : 999;
    const dArr = this.arr ? geo.nm(user, this.arr) : 999;

    switch (this.phase) {
      case 'taxi': {
        const e = this.depRwy;
        if (e && !this.expect && !this.crossingState(user) && geo.nm(user, e.threshold) * geo.M_PER_NM < 700 && user.gs < 10 && this.station !== 'tower') {
          const tw = this.stationInfo('tower', 'dep');
          this.phase = 'holding';
          this.say('ground', 'dep', [tw.lang === 'fr' ? 'contactez la Tour' : 'contact Tower', tw.freq ? P.freq(tw.freq, tw.lang) : '']);
          this.handoff('tower', 'dep');
        }
        if (!user.onGround && user.agl > 300) this.resync(user);
        break;
      }
      case 'holding':
        if (this.flags.waitTakeoff && !this.expect) this.tryTakeoff(false);
        if (!user.onGround && user.agl > 300) this.resync(user);
        break;
      case 'takeoff':
        if (!user.onGround && user.agl > 1000 && !this.expect) {
          const d = this.stationInfo('departure', 'dep');
          this.phase = 'departure';
          this.say('tower', 'dep', [d.lang === 'fr' ? 'contactez le Départ' : 'contact Departure', d.freq ? P.freq(d.freq, d.lang) : '', ',', d.lang === 'fr' ? 'au revoir' : 'good day']);
          this.handoff('departure', 'dep');
        }
        break;
      case 'climb':
        if (!this.expect && (user.ialt > 10500 || dDep > 35) && this.station !== 'center') {
          const c = this.stationInfo('center', null, user);
          this.say(this.station, 'dep', [fr ? `contactez ${c.name}` : `contact ${c.name}`, c.freq ? P.freq(c.freq, c.lang) : '', ',', fr ? 'au revoir' : 'good day']);
          this.handoff('center', null);
          this.centerCur = c.base; this.centerChannel = c.freq; this.centerAt = this.now();
        }
        this.centerHandoff(user);
        break;
      case 'cruise': {
        if (dArr > 45 && this.centerHandoff(user)) break;
        const s = this.plan.steps[this.stepIdx];
        const fix = s && this.plan.fixes.find((f) => f.ident === s.fix);
        if (s && fix && !this.flags['step' + this.stepIdx] && geo.nm(user, fix) < 25 && !this.expect) {
          this.flags['step' + this.stepIdx] = true;
          this.say('center', null, [fr ? `à l’approche de ${s.fix}, vous pouvez demander le niveau ${s.fl}` : `approaching ${s.fix}, you may request flight level ${s.fl}`]);
        }
        if (this.flags.levelWanted && !this.flags.needCheckin && !this.expect && this.now() - (this.flags.levelAskedAt || 0) > 120000) { this.flags.levelAskedAt = this.now(); this.onLevelRequest(this.flags.levelWanted); }
        if (!this.expect && !this.flags.needCheckin) {
          const target = this.descentTarget();
          if (target && (dArr <= 45 || descent.descentDue(this.descentProfile, user, target, dArr, this.arr?.alt || 0))) this.giveDescent(false, target);
          else if (dArr <= 45 && !user.onGround) this.handoffForDescent(true);
          else if (!this.flags.levelWanted && !this.stepOffer()) this.announceArrival(user, dArr);
        }
        break;
      }
      case 'descent':
        if (this.flags.arrivalBriefRunway && this.announceArrival(user, dArr)) break;
        if (dArr >= 45 && user.ialt >= 11000 && this.centerHandoff(user)) break;
        if (!this.expect && (dArr < 45 || user.ialt < 11000) && this.station !== 'approach') {
          const a = this.stationInfo('approach', 'arr');
          this.say(this.station, this.stationAptKey, [a.lang === 'fr' ? 'contactez' : 'contact', a.name, a.freq ? P.freq(a.freq, a.lang) : '']);
          this.handoff('approach', 'arr');
        } else this.continueDescent(user);
        break;
      case 'approach': {
        const e = this.arrRwy;
        const dThr = e ? geo.nm(user, e.threshold) : dArr;
        if (this.flags.missed) { this.updateMissedApproach(user); break; }
        if(this.flags.missedStrictRejoin){
          const m=this.flags.missedStrictRejoin,p=this.missedProfile();
          const final=e&&approach.ilsProfile(this.plan?.dest.icao,e.name,this.arr,p?.label);
          const geoFinal=e&&approach.finalGeometry(e,user);
          const traffic=e&&this.arrivalRunwayTraffic(e),seq=this.arrivalOrder(user);
          if(!p||p.identity!==m.procedure?.identity||p.dataAt!==m.procedure?.dataAt){
            this.invalidateMissedProcedure();break;
          }
          if(!this.missedTrafficFresh()||!this.missedFresh(user)||!this.usableRunway('arr',e?.name)||!final||final.variant!=='Y'||final.source!=='MSFS-navdata'||
            !geoFinal||!approach.readyForIls(final,geoFinal,user)||!traffic?.free||traffic.uncertain.length||traffic.ahead.length||seq&&seq.gap<6)break;
        }
        if (!user.onGround && this.holdUnavailableArrival('approach')) break;
        if (!this.flags.missedRejoin && this.continueSpacingVector(user)) break;
        if (this.expect || this.flags.ilsPending || this.flags.needCheckin || user.onGround) break;
        if (this.spacingVector?.stage==='unable') {
          if (e?.name===this.spacingVector.rwy && user.hdg!=null && geo.angle(user.hdg,e.hdg)<=18 &&
              Math.abs(RW.project(e,user).cross)<.45*geo.M_PER_NM && !this.expect)
            this.spacingVector.stage='joined';
          else break;
        }
        if (this.continueDescent(user)) break;
        if (!this.flags.ilsReady && this.handleHaneda34L(user,e)) break;
        const profile = e && approach.ilsProfile(this.plan?.dest.icao, e.name, this.arr, this.flags.missedStrictRejoin?.procedure?.label||(this.matchesArrivalProcedure(e.name)?this.plan?.dest.approach:undefined));
        const ils = e && (profile || this.arr?.ilsRunways?.includes(e.name));
        if (ils && !this.flags.ilsReady) {
          const geometry = approach.finalGeometry(e, user);
          const altitude = approach.interceptAltitude(profile, geometry, user);
          const starMinimum = !this.flags.missedRejoin ? (Math.max(this.plan.dest.runway === e.name && this.descentProfile ? descent.minimumAhead(this.descentProfile, user)||0 : 0, this.cdgFloor(user,e)||0)||null) : null;
          const beforeIf = profile && geometry.ahead >= approach.referenceNm(profile) &&
            geometry.ahead <= 25 && geometry.cross < 5 && geometry.heading != null && geometry.heading <= 95;
          const viaHold=cdgInitial.hold(this.plan,e,user,this.clearedFt,this.cdgArrival,this.now());
          const readyAltitude = !profile || (Number.isFinite(user.ialt) && user.ialt <= profile.ft + 200);
          const starBlocks = starMinimum != null && profile && starMinimum > profile.ft;
          const vector = profile?.ifNm != null && (!readyAltitude || starBlocks) ? null :
            RW.ilsIntercept(e, user, profile ? approach.referenceNm(profile) + 3 : undefined);
          if (altitude && (!starMinimum || altitude >= starMinimum) && user.ialt > altitude + 200 && (this.clearedFt || Infinity) > altitude) {
            const lang = this.lang();
            this.clearedFt = altitude;
            if(altitude===4000&&cdgInitial.compatible(this.plan,e))this.cdgFinalClearance=cdgInitial.routeKey(this.plan,e);
            this.clearedLevel = null;
            if(profile?.source==='SIA-LFQQ-12/26'){
              this.flags.descentAssignment={ft:altitude,mode:'immediate',at:this.now(),startAltitude:user.ialt,started:false};
              delete this.flags.descentRecovery;delete this.flags.descentRecoveryNotice;
              this.emit('descentDiagnostic',{airport:'LFQQ',runway:'26',ft:altitude,action:'descent',source:'SIA 12/26 · finale ILS Y/Z',distance:dThr});
            }
            delete this.flags.ilsTooHigh;
            const hold=this.flags.descentHoldReason;
            delete this.flags.descentHoldReason;
            delete this.flags.spokenStarHold;
            if (hold) this.emit('descentDiagnostic', {airport:this.plan.dest.icao,runway:e.name,ft:altitude,action:'resume',
              source:'reprise après '+hold.code+' · profil ILS',distance:dThr});
            if (vector) this.flags.ilsVectorAt = this.now();
            this.say('approach', 'arr', [
              vector ? (fr ? 'prenez le cap' : 'fly heading') : '', vector ? {text:vector, say:P.digits(vector,lang)} : '',
              vector ? ',' : '', fr ? 'descendez à' : 'descend to', P.altitude(altitude, lang),
              ',', (profile.ifNm == null && altitude === profile.ft) || vector ?
                (fr ? 'interceptez le localizer' : 'intercept the localizer') :
                (fr ? 'attendez le guidage ILS' : 'expect ILS vectors')
            ], vector ? [vector, String(altitude)] : [String(altitude)]);
          } else if (!starBlocks && (profile || !this.flags.estimatedDescent ||
            Number.isFinite(this.arr?.alt) && Number.isFinite(user.ialt) &&
            user.ialt <= this.arr.alt + Math.max(0, geometry.ahead) * 320 + 200) &&
            approach.readyForIls(profile, geometry, user)) {
            if (this.missedTrafficHold(user)) break;
            const lang = this.lang();
            this.recordTrackerArrival(e.name, 'approach');
            if(profile?.source==='SIA-LFQQ-12/26'){
              this.clearedFt=profile.ft;this.clearedLevel=null;
              delete this.flags.descentRecovery;delete this.flags.descentRecoveryNotice;
              this.flags.descentAssignment={ft:profile.ft,mode:'immediate',at:this.now(),started:true};
            }
            this.flags.ilsPending = true;
            delete this.flags.ilsTooHigh;
            this.say('approach', 'arr', [fr ? 'autorisé approche ILS piste' : 'cleared ILS approach runway',
              P.runway(e.name,lang), profile ? ',' : '', profile ? (fr ? 'maintenez' : 'maintain') : '',
              profile ? P.altitude(profile.ft, lang) : '',
              profile ? (fr ? 'jusqu’à interception du plan' : 'until glide path interception') : ''
            ], profile ? [e.name, String(profile.ft)] : [e.name], () => {
                if (this.phase !== 'approach') return;
                if(this.flags.missedStrictRejoin){
                  const m=this.flags.missedStrictRejoin,p=this.missedProfile(),runway=this.arrRwy,u=this.lastUser;
                  const final=runway&&approach.ilsProfile(this.plan?.dest.icao,runway.name,this.arr,p?.label);
                  const traffic=runway&&this.arrivalRunwayTraffic(runway),seq=this.arrivalOrder(u);
                  if(!this.missedTrafficFresh()||!p||p.identity!==m.procedure?.identity||p.dataAt!==m.procedure?.dataAt||
                    !this.missedFresh(u)||!this.usableRunway('arr',runway?.name)||final?.source!=='MSFS-navdata'||final.variant!=='Y'||
                    !approach.readyForIls(final,approach.finalGeometry(runway,u),u)||!traffic?.free||traffic.uncertain.length||traffic.ahead.length||seq&&seq.gap<6){
                    this.invalidateMissedProcedure();return;
                  }
                }
                if(this.flags.missedStrictRejoin)this.flags.missedArrivalGuard=true;
                delete this.flags.missedStrictRejoin;
                this.flags.ilsReady = true; this.flags.ilsPending = false; delete this.flags.missedRejoin; delete this.flags.missedTraffic;
              });
          } else if (viaHold?.code==='via-extension'&&this.flags.spokenStarHold!==viaHold.code+':'+viaHold.ident&&!this.flags.missedRejoin) {
            this.flags.spokenStarHold=viaHold.code+':'+viaHold.ident;
            this.noteDescentHold(viaHold,dThr);
            this.say('approach','arr',[fr?'dernière autorisation de descente inchangée':'last descent clearance unchanged',',',...this.descentHoldText(viaHold,fr)],null,null,{purpose:'approach-extension'});
          } else if (profile && !readyAltitude && !starBlocks && !this.flags.ilsTooHigh && !Number.isFinite(altitude) &&
                     (beforeIf || (this.plan.dest.icao==='LFPG' && ['27R','26L'].includes(e.name) &&
                       geometry.ahead>=8 && geometry.ahead<approach.referenceNm(profile) &&
                       geometry.cross<5 && geometry.heading!=null && geometry.heading<=60) ||
                       ['MSFS-navdata','SIA-LFQQ-12/26'].includes(profile.source)&&geometry.ahead>=3&&geometry.ahead<=25&&geometry.cross<=1.25&&geometry.heading!=null&&geometry.heading<=40)) {
            this.flags.ilsTooHigh = true;
            const proposal=approach.extensionOffer(this.plan.dest.icao,e.name,profile,geometry,user);
            if(proposal&&this.cdgArrival)this.cdgArrival.extensionMin=proposal.minRejoin;
            const lang=this.lang();
            const miles=proposal && {text:String(proposal.minRejoin),say:P.digits(String(proposal.minRejoin),lang)};
            this.say('approach', 'arr', [fr ? 'approche ILS non autorisée, trop haut pour l’interception' :
              'unable ILS clearance, too high for intercept', ',', proposal ?
                (fr ? 'prévoyez une approche rallongée, retour sur l’axe à partir de' :
                  'expect an extended approach, rejoin final no closer than') :
                (fr ? 'annoncez vos intentions' : 'advise intentions'),
              miles, proposal ? (fr ? 'nautiques du seuil, dernière clairance inchangée, annoncez vos intentions' :
                'miles from threshold, last clearance unchanged, advise intentions') : ''],
              null,null,{purpose:proposal?'approach-extension':'approach-too-high'});
          } else if (starBlocks && !readyAltitude) {
            const hold=this.descentHold();
            const key=hold.code+':'+(hold.ident||'');
            if (['star','night-plan','via-unconfirmed','via-extension'].includes(hold.code) && this.flags.spokenStarHold!==key) {
              this.flags.spokenStarHold=key;
              this.noteDescentHold(hold,dThr);
              this.say('approach','arr',[fr?'dernière autorisation de descente inchangée':'last descent clearance unchanged',
                ',',...this.descentHoldText(hold,fr)]);
            }
          } else if (vector && this.now() - (this.flags.ilsVectorAt ?? -Infinity) >= 45000) {
            this.flags.ilsVectorAt = this.now();
            const lang = this.lang();
            const descending = Number.isFinite(this.clearedFt) && user.ialt > this.clearedFt + 200;
            this.say('approach', 'arr', [fr ? 'prenez le cap' : 'fly heading',
              {text:vector, say:P.digits(vector,lang)}, ',', fr ? 'interceptez le localizer' : 'intercept the localizer', ',',
              descending ? (fr ? 'poursuivez la descente autorisée' : 'continue cleared descent') :
                (fr ? 'maintenez votre altitude' : 'maintain present altitude')], [vector]);
          } else this.tryArrivalSpacing(user);
          break;
        }
        if (this.tryArrivalSpacing(user)) break;
        if (this.arrivalRunway() && dThr < 12 && user.agl < 5000) {
          const t = this.stationInfo('tower', 'arr');
          this.phase = 'final';
          this.say('approach', 'arr', [t.lang === 'fr' ? 'contactez la Tour' : 'contact Tower', t.freq ? P.freq(t.freq, t.lang) : '']);
          this.handoff('tower', 'arr');
        }
        break;
      }
      case 'final': {
        const e = this.arrRwy;
        if (!user.onGround && this.holdUnavailableArrival('tower')) break;
        const arrivalTraffic=!user.onGround && e ? this.arrivalRunwayTraffic(e) : null;
        if (this.flags.waitLanding && !this.expect) this.tryLanding(false);
        if (e && !user.onGround && Number.isFinite(user.agl) && user.agl < 500) {
          const q = RW.project(e, user);
          if (q.along > -0.8*geo.M_PER_NM && q.along < 0.25*geo.M_PER_NM && Math.abs(q.cross)<0.2*geo.M_PER_NM) {
            // La piste peut devenir occupée après une première autorisation.
            const occupied = !arrivalTraffic?.free || arrivalTraffic?.ahead.length>0;
            const uncertain = arrivalTraffic?.uncertain.length>0||!!this.flags.missedArrivalGuard&&!this.flags.landingCleared&&!this.missedGroundFresh();
            if (occupied || uncertain || (this.flags.waitLanding && !this.flags.landingCleared)) this.onGoAround(true,null,uncertain&&!occupied);
          }
        }
        if (user.onGround && dArr < 5) { this.phase = 'landed'; this.flags.landedAt = this.now(); }
        break;
      }
      case 'landed':
        if (!this.flags.vacateSaid && user.gs < 35 && !this.expect) {
          const g = this.stationInfo('ground', 'arr');
          this.flags.vacateSaid = true;
          this.say('tower', 'arr', [g.lang === 'fr' ? 'dégagez dès que possible, contactez le Sol' : 'vacate when able, contact Ground', g.freq ? P.freq(g.freq, g.lang) : '']);
          this.handoff('ground', 'arr');
        }
        break;
      case 'parking': {
        const spot = this.taxiRoute?.source === 'msfs' && this.taxiRoute.standPos;
        const fresh = user.at == null || (this.now() - user.at >= 0 && this.now() - user.at <= 3500);
        if (spot && fresh && user.onGround === true && Number.isFinite(user.gs) && user.gs >= 0 && user.gs < 1 &&
            (user.engines === false || user.parkingBrake === true) && geo.nm(user, spot) * geo.M_PER_NM <= 15) {
          const now = this.now();
          if (this.flags.parkedSince == null || now - this.flags.parkedSample > 5000) this.flags.parkedSince = now;
          this.flags.parkedSample = now;
          if (now - this.flags.parkedSince >= 20000) this.phase = 'done';
        } else {
          delete this.flags.parkedSince; delete this.flags.parkedSample;
        }
        break;
      }
      default: break;
    }
    this.aiChatter(user);
  }

  // reprise en cours de vol (logiciel lancé tard, ou décollage sans passer par le contrôle)
  resync(user) {
    if(user?.onGround===false&&(this.flags.missed?.strict||this.flags.missedStrictRejoin)){
      if(this.flags.missedStrictRejoin)this.invalidateMissedProcedure();
      this.phase='approach'; // No departure/STAR or new clearance during published missed.
      return;
    }
    const dArr = this.arr ? geo.nm(user, this.arr) : 999;
    const dDep = this.dep ? geo.nm(user, this.dep) : 999;
    this.expect = null; this.flags.needCheckin = true;
    if (dArr < 40) { this.phase = 'descent'; this.flags.descentGiven = true; this.station = 'approach'; this.stationAptKey = 'arr'; }
    else if (dDep < 30 && user.ialt < 10000) { this.phase = 'departure'; this.station = 'departure'; this.stationAptKey = 'dep'; }
    else { this.phase = 'climb'; this.station = 'center'; this.stationAptKey = null; this.centerCur = this.centerName(user); this.centerChannel = fir.frequency(this.centerCur,user); this.centerAt = this.now(); }
  }

  // ---------- les autres avions sur la fréquence ----------
  aiChatter(user) {
    if (!this.settings.hearOthers || this.expect || (this.flags.needCheckin && this.station !== 'ground') || this.phase === 'done') return;
    const now = this.now();
    if (now - this.lastUserTx < 10000 || (this.lastToUser && now - this.lastToUser.at < 12000)) return;
    const role = this.station;
    const nearby = trafficRadio.nearby(this, user, now);
    const gap = nearby.length >= 8 ? 26000 : nearby.length >= 3 ? 40000 : 55000;
    if (!nearby.length || (this.lastAi && now - this.lastAi < gap)) return;
    if (['clearance', 'departure', 'center', 'approach'].includes(role)) {
      if (trafficRadio.exchange(this, user, nearby, now)) this.lastAi = now;
      return;
    }
    if (!['ground', 'tower'].includes(role)) return;
    const apt = this.aptFor(this.stationAptKey || 'dep');
    if (!apt) return;
    const lang = this.lang(apt.icao); const fr = lang === 'fr';
    const e = this.stationAptKey === 'arr' ? this.arrRwy : this.depRwy;
    for (const a of nearby) {
      const prev = this.aiState.get(a.callsign) || {};
      const agl = a.alt != null ? a.alt - (apt.alt || 0) : null;
      const st = { moving: a.onGround && a.gs > 3, onRwy: e ? RW.onRunway(e, a) : false, final: e ? RW.onFinal(e, Object.assign({ agl }, a), 6) : false };
      this.aiState.set(a.callsign, Object.assign({}, prev, st));
      const station = this.stationInfo(role, this.stationAptKey || 'dep', user);
      const cs = P.callsign(a.callsign, lang);
      const rwy = e ? P.runway(e.name, lang) : null;
      if(a.source==='adsb-history'){
        if(!st.onRwy&&trafficRadio.simulatedGroundExchange(this,station,a,e,now,apt)){this.lastAi=now;return;}
        continue;
      }
      let report = null;
      if (role === 'tower' && rwy && st.onRwy && a.gs < 20 && !prev.saidRunway) {
        report = P.join([fr ? 'sur la piste' : 'on runway', rwy]);
        this.aiState.get(a.callsign).saidRunway = true;
      } else if (role === 'tower' && rwy && st.final && a.to === apt.icao && !prev.saidFinal) {
        report = P.join([fr ? 'en finale piste' : 'on final runway', rwy]);
        this.aiState.get(a.callsign).saidFinal = true;
      } else if (role === 'ground' && st.moving && !st.onRwy && !prev.saidTaxi) {
        report = fr ? 'en roulage' : 'taxiing';
        this.aiState.get(a.callsign).saidTaxi = true;
      }
      if (report) {
        this.lastAi = now;
        this.tx('ai', station, P.join([station.name, ',', cs, ',', report]), { from: a.callsign, voiceKey: 'pilot-' + a.callsign });
        this.tx('atc-ai', station, P.join([cs, ',', fr ? 'reçu' : 'roger']), { to: a.callsign });
        return;
      }
    }
  }

  // ---------- pour l'interface ----------
  // palier proposé par le contrôle (« vous pouvez demander le niveau … ») pas encore demandé
  stepOffer() {
    if (!this.plan || !this.phaseIs('cruise')) return null;
    const s = this.plan.steps[this.stepIdx];
    return s && this.flags['step' + this.stepIdx] && !this.flags['stepReq' + this.stepIdx] ? { fix: s.fix, fl: s.fl } : null;
  }

  // demande faite par le copilote (logiciel Copilote) : on écrit la phrase du pilote et on la traite
  copiloteDemande(kind, fl, byCopilot) {
    if (!this.plan) return { ok: false, error: 'pas de plan' };
    if (kind === 'descent' && (!this.phaseIs('cruise','climb','descent','approach') ||
        !['center','approach'].includes(this.station) || this.lastUser?.onGround===true ||
        this.expect || this.flags.needCheckin || this.flags.ilsPending || this.flags.ilsReady ||
        this.flags.missed || this.flags.missedRejoin)) {
      return {ok:false,error:'Demande de descente indisponible dans cette phase ou instruction en attente'};
    }
    if (kind === 'level') {
      if (!Number.isInteger(fl) || fl < 10 || fl > 600 || !this.phaseIs('cruise','climb','departure')) {
        return {ok:false, error:'Demande de niveau indisponible dans cette phase'};
      }
      if ([this.clearedLevel, this.flags.pendingLevel, this.flags.levelWanted].includes(fl)) return {ok:true, already:true};
      if (this.expect || this.flags.needCheckin || this.flags.pendingLevel || this.flags.levelWanted) {
        return {ok:false, error:'Fréquence occupée par une autre instruction'};
      }
      this.flags.pendingLevel = fl;
      if (this.plan.steps[this.stepIdx]?.fl === fl) this.flags['stepReq' + this.stepIdx] = true;
    }
    const lang = this.lang(); const fr = lang === 'fr';
    const cs = P.callsign(this.plan.callsign, lang).text;
    const st = this.current(this.lastUser).name;
    if (kind === 'level' && fl) return this.pilotSays(fr ? `${st}, ${cs}, demandons niveau ${fl}` : `${st}, ${cs}, request flight level ${fl}`, 'level', false, true);
    if (kind === 'descent') return this.pilotSays(fr ? `${st}, ${cs}, prêts pour la descente` : `${st}, ${cs}, ready for descent`, 'descent', false, true);
    return { ok: false, error: 'demande inconnue' };
  }

  view() {
    if (this.plan) this.runways();
    const u = this.lastUser;
    const cur = this.plan ? this.current(u) : null;
    let next = null;
    if (this.plan) {
      const nx = { gate: ['ground', 'dep'], cleared: ['ground', 'dep'], push: ['ground', 'dep'], taxi: ['tower', 'dep'], holding: ['departure', 'dep'], takeoff: ['departure', 'dep'],
        departure: ['center', null], climb: ['center', null], cruise: ['approach', 'arr'], descent: ['approach', 'arr'], approach: ['tower', 'arr'], final: ['ground', 'arr'], landed: ['ground', 'arr'] }[this.phase];
      if (this.station === 'center' && this.phaseIs('climb','cruise','descent')) {
        const dArr = u && this.arr ? geo.nm(u,this.arr) : Infinity;
        const terminal = this.phase === 'descent' && (dArr < 45 || u?.ialt < 11000);
        if (terminal || dArr < 45) next = this.stationInfo('approach','arr');
        else next = nextCenter(u, [this.dep, ...(this.plan.fixes || [])], this.arr || this.plan.dest,
          pos => this.stationInfo('center', null, pos), this.centerCur);
      } else if (nx && !(nx[0] === this.station && nx[1] === (this.stationAptKey || null))) next = this.stationInfo(nx[0], nx[1], u);
    }
    const queue = [];
    const crossing=this.flags.crossingWatch;
    if(crossing&&crossing.route===this.taxiRoute&&this.phaseIs('taxi','parking')&&crossing.route?.crossings?.[crossing.index]&&!crossing.authorized) {
      const runway=crossing.route.crossings[crossing.index].rwy;
      queue.push({self:true,callsign:this.plan.callsign,what:cur.lang==='fr'?'Traversée '+runway+' : '+(crossing.reason==='lost'?'contact perdu':crossing.reason==='closed'?'piste fermée':'attente autorisation'):'Crossing '+runway+' : '+(crossing.reason==='lost'?'traffic contact lost':crossing.reason==='closed'?'runway closed':'awaiting clearance')});
    }
    const e = this.phaseIs('approach', 'final', 'landed') ? this.arrRwy : this.depRwy;
    if (e && this.plan) {
      const st = this.runwayStatus(e, this.phaseIs('approach', 'final', 'landed') ? 'arr' : 'dep', 8);
      for (const a of st.on) queue.push({ callsign: a.callsign, what: a.gs > 30 ? 'sur la piste (roule)' : 'sur la piste' });
      for (const a of st.final) queue.push({ callsign: a.callsign, what: `finale ${a.distNm} NM` });
      const seq=this.arrivalSpacing;
      if (u && ['approach','final'].includes(this.phase)) {
        const order=this.arrivalOrder(u);
        if (order) {
          const gap=Math.round(order.gap*10)/10;
          const rejoin=this.flags.missed?.stage==='rejoin' || this.flags.missedRejoin;
          queue.unshift({self:true,callsign:this.plan.callsign,what:cur.lang==='fr'?
            `${rejoin?'Réinsertion':'Vous'} · n° ${order.rank}, ${gap.toLocaleString('fr-FR')} NM derrière ${order.callsign}${gap<2.5?' · trafic proche':''}`:
            `${rejoin?'Resequencing':'You'} · no. ${order.rank}, ${gap} NM behind ${order.callsign}${gap<2.5?' · close traffic':''}`});
        }
      }
      if (this.phase==='approach' && seq?.issuedAt && seq.runway===e.name && u && !queue.some(x=>x.callsign===seq.callsign)) {
        const order=this.arrivalOrder(u);
        const axes=arrivalSceneAxes(this.arr,e);
        const distance=axes && alignedArrival(u,e,.45,axes);
        // Une vitesse précédemment demandée ne constitue pas un trafic encore
        // observé ; le radar ne montre que le leader actuel et avant 12 NM.
        if (order?.objectId===seq.objectId && order.callsign===seq.callsign &&
            distance>12 && order.gap<=12)
          queue.push({callsign:seq.callsign,what:`${(Math.round(order.gap*10)/10).toLocaleString(cur.lang==='fr'?'fr-FR':'en-GB')} NM ${cur.lang==='fr'?'devant':'ahead'} · ${seq.speed} kt`});
      }
    }
    const hold=this.flags.descentHoldReason;
    if (hold && cur && ['cruise','descent','approach'].includes(this.phase) && !this.flags.ilsPending && !this.flags.ilsReady) {
      const fr=cur.lang==='fr';
      queue.push({self:true,callsign:this.plan.callsign,what:(fr?'Descente en attente : ':'Descent pending: ')+
        this.descentHoldText(hold,fr).filter(x=>x!==',').join(' ')});
    }
    const goAroundStage = this.flags.missed?.stage || (this.flags.missedRejoin ? 'rejoin' : null);
    const goAroundLabels = { climb:'Remise de gaz · montée', contact:'Remise de gaz · contactez l’approche',
      rejoin:'Remise de gaz · nouvelle approche en attente' };
    return {
      plan: this.plan ? { callsign: this.plan.callsign, origin: this.plan.origin, dest: this.plan.dest, sid: this.plan.sid, star: this.plan.star, initialFl: this.plan.initialFl, steps: this.plan.steps, route: this.plan.route } : null,
      phase: this.phase, phaseLabel: (goAroundLabels[goAroundStage] || PHASE_LABEL[this.phase]) + (this.flags.missed?.strict ? (this.flags.missed.procedure?' · '+this.flags.missed.procedure.label:' · procédure non confirmée') : ''),
      goAround: goAroundStage ? { stage:goAroundStage, runway:this.arrivalRunway() || null,
        ...(this.flags.missed?.strict?{procedure:this.flags.missed.procedure?.label||null,source:this.flags.missed.procedure?.source||null,sourceUrl:this.flags.missed.procedure?.sourceUrl||null,
          terminalObserved:this.flags.missed.terminalSeen,completed:this.flags.missed.completed,cycle:'MSFS cycle unknown',trafficFresh:this.missedTrafficFresh()}:{}) } : null, station: cur, next, squawk: this.squawk,
      departureInfo: this.departureInfo(), clearanceDeparture: this.clearanceDeparture,
      liveRunway: this.explainObservedRunways(),
      runwayAssignment: { dep: this.runwayAssignment('dep'), arr: this.runwayAssignment('arr') },
      depRwy: this.usableRunway('dep', this.departureRunway()) ? this.departureRunway() : null, arrRwy: this.arrivalRunway() || null, initialAlt: this.initialAlt, clearedLevel: this.clearedLevel, clearedFt: this.clearedFt, stepOffer: this.stepOffer(),
      taxi: this.taxiRoute && this.phaseIs('taxi', 'holding', 'push', 'landed', 'parking') ? this.taxiRoute : null,
      stepIdx: this.stepIdx, expect: !!this.expect, copilotMode: !!this.settings.copilotMode, atis: this.plan ? { dep: this.atis('dep'), arr: this.atis('arr') } : null, atisAck: this.atisAck, queue, suggestions: this.suggestions(),
      runwayChoices: this.runwayChoices(),
      closed: [...RW.closedSet(this.settings.closed, RW.ends([].concat((this.dep && this.dep.runways) || [], (this.arr && this.arr.runways) || [])))]
    };
  }
}

module.exports = { Controller, squawkFor, PHASE_LABEL };
