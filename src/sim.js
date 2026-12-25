'use strict';
// Connexion à Microsoft Flight Simulator 2024 par SimConnect :
// - votre avion : position, altitude, vitesse, cap, vent, moteurs, frein de parc, heure UTC du simu ;
// - les aéroports : coordonnées, pistes et fréquences lues dans la base du simulateur ;
// - les avions IA : création, plan de vol, retrait, et suivi de leur position.
// Se reconnecte tout seul si le simulateur est fermé ou pas encore lancé.
const { groundTrack } = require('./ground-track');
const { pressureAlt,trackLevel } = require('./traffic-level');
const { EventEmitter } = require('events');
const { open, Protocol, SimConnectDataType, SimConnectPeriod, SimConnectConstants, InitPosition, Airspeed, Waypoint } = require('node-simconnect');

const DEF_USER = 1, REQ_USER = 1;
const DEF_AI = 2;
const DEF_CRUISE_ROUTE = 5, DEF_AI_STATE = 6;
const DEF_LOCAL_CLOCK=7, REQ_LOCAL_CLOCK=7;
const DEF_FAC = 3;
const EVT_FRAME_TRAFFIC=70;
const { FramePressure }=require('./frame-pressure');
const DEF_NAV_APPROACH = 8;
const DEF_PARKING_AIRLINES=9;
const parkingAirlines=require('./parking-airlines');
const navApproach = require('./approach-navdata');
const navStar = require('./star-navdata');
const DEF_NAV_STAR = 10;
const DEF_NAV_MISSED=11;
const navMissed=require('./missed-approach-navdata');
const DEF_TAXI = 4; // réseau de roulage (points, parkings, chemins, noms)
let nextReq = 100;
const f64 = (b) => { try { return b.readFloat64(); } catch (e) { return NaN; } };
const newReq = () => { nextReq = nextReq >= 1e6 ? 100 : nextReq + 1; return nextReq; };

const USER_VARS = [
  ['PLANE LATITUDE', 'degrees'], ['PLANE LONGITUDE', 'degrees'], ['PLANE ALTITUDE', 'feet'], ['INDICATED ALTITUDE', 'feet'],
  ['PLANE ALT ABOVE GROUND', 'feet'], ['GROUND VELOCITY', 'knots'], ['AIRSPEED INDICATED', 'knots'], ['VERTICAL SPEED', 'feet per minute'],
  ['PLANE HEADING DEGREES TRUE', 'degrees'], ['SIM ON GROUND', 'bool'], ['GENERAL ENG COMBUSTION:1', 'bool'], ['BRAKE PARKING POSITION', 'bool'],
  ['AMBIENT WIND DIRECTION', 'degrees'], ['AMBIENT WIND VELOCITY', 'knots'],
  ['AMBIENT TEMPERATURE', 'celsius'], ['SEA LEVEL PRESSURE', 'millibars'], ['AMBIENT VISIBILITY', 'meters'],
  ['ZULU TIME', 'seconds'], ['ZULU DAY OF MONTH', 'number'], ['ZULU MONTH OF YEAR', 'number'], ['ZULU YEAR', 'number'], ['PLANE HEADING DEGREES MAGNETIC', 'degrees'],
  ['PRESSURE ALTITUDE','feet']
];
const AI_VARS = [['PLANE LATITUDE', 'degrees'], ['PLANE LONGITUDE', 'degrees'], ['PLANE ALTITUDE', 'feet'], ['GROUND VELOCITY', 'knots'],
  ['SIM ON GROUND', 'bool'], ['PLANE HEADING DEGREES TRUE', 'degrees'],
  ['PRESSURE ALTITUDE','feet'], ['VERTICAL SPEED','feet per minute']];

const DESIG = ['', 'L', 'R', 'C', '', 'A', 'B', ''];
const FREQ_TYPES = { 1: 'atis', 5: 'ground', 6: 'tower', 7: 'clearance', 8: 'approach', 9: 'departure', 10: 'center', 3: 'unicom', 4: 'ctaf' };

function rwyName(num, des) {
  if (!(num >= 1 && num <= 36)) return '';
  return String(num).padStart(2, '0') + (DESIG[des] || '');
}

class Sim extends EventEmitter {
  constructor() {
    super();
    this.handle = null; this.connected = false; this.simName = '';
    this.user = null; this.localClock = null;
    this.framePressure=new FramePressure(); this.measureTrafficFrames=false; this.frameSubscription=null;
    this.live = new Map();         // objectId → { lat, lon, alt, gs, onGround, hdg, at }
    this.pending = new Map();      // requestId → { resolve, reject, timer }
    this.sends = new Map();        // paquet envoyé → requestId (pour relier une erreur du simu à sa demande)
    this.facReq = new Map();       // requestId → { resolve, data, timer }
    this.objReq = new Map();
    this.nativeReq=new Map();
    this.nativeState=new Map();
    this.groundObservedIds=new Set();
    this.stopped = false;
    this.expiredCruise = new Set();
  }

  start() { this.stopped = false; this.connect(); }
  stop() { this.stopped = true; clearTimeout(this.retry); try { this.handle && this.handle.close(); } catch (e) { /* rien */ } }

  async connect() {
    if (this.stopped) return;
    try {
      const { recvOpen, handle } = await open('ATC Les Ailes Tricolores', Protocol.KittyHawk);
      this.handle = handle; this.connected = true; this.simName = recvOpen.applicationName;
      this.setup(handle);
      this.emit('status', this.status());
    } catch (e) {
      this.connected = false;
      this.emit('status', this.status());
      clearTimeout(this.retry); this.retry = setTimeout(() => this.connect(), 5000);
    }
  }

  status() { return { connected: this.connected, name: this.simName }; }

  setTrafficFrames(active) {
    this.measureTrafficFrames=!!active;
    const h=this.handle;
    if(!h)return;
    if(this.measureTrafficFrames && this.frameSubscription!==h) {
      try { h.subscribeToSystemEvent(EVT_FRAME_TRAFFIC,'Frame'); this.frameSubscription=h; }
      catch (_) { this.frameSubscription=null; }
    } else if(!this.measureTrafficFrames && this.frameSubscription===h) {
      this.framePressure.reset();
      try { h.unsubscribeFromSystemEvent(EVT_FRAME_TRAFFIC); } catch (_) { /* Aucune mesure conservée. */ }
      this.frameSubscription=null;
    }
  }

  setup(h) {
    this.framePressure.reset();this.frameSubscription=null;this.localClock=null;
    h.on('eventFrame',evt=>{
      if(this.handle===h&&this.measureTrafficFrames&&(evt.clientEventId??evt.eventId)===EVT_FRAME_TRAFFIC)
        this.framePressure.observe(evt.frameRate,evt.simSpeed);
    });
    this.setTrafficFrames(this.measureTrafficFrames);
    for (const [n, u] of USER_VARS) h.addToDataDefinition(DEF_USER, n, u, SimConnectDataType.FLOAT64);
    h.requestDataOnSimObject(REQ_USER, DEF_USER, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND);
    // Horloge facultative : elle ne doit pas compromettre la télémétrie de vol principale.
    try {
      h.addToDataDefinition(DEF_LOCAL_CLOCK,'LOCAL TIME','seconds',SimConnectDataType.FLOAT64);
      h.requestDataOnSimObject(REQ_LOCAL_CLOCK,DEF_LOCAL_CLOCK,SimConnectConstants.OBJECT_ID_USER,SimConnectPeriod.SECOND);
    } catch { /* pas d’heure locale : pas de salutation */ }
    try {
      h.addToDataDefinition(DEF_AI_STATE,'AI TRAFFIC STATE',null,SimConnectDataType.STRING32);
      h.addToDataDefinition(DEF_AI_STATE,'AI TRAFFIC ASSIGNED RUNWAY',null,SimConnectDataType.STRING32);
    } catch { /* pas d’état : arrêt du prototype avant finale */ }
    for (const [n, u] of AI_VARS) h.addToDataDefinition(DEF_AI, n, u, SimConnectDataType.FLOAT64);
    for (const f of ['OPEN AIRPORT', 'LATITUDE', 'LONGITUDE', 'ALTITUDE', 'NAME64',
      'OPEN RUNWAY', 'LATITUDE', 'LONGITUDE', 'ALTITUDE', 'HEADING', 'LENGTH', 'WIDTH', 'PRIMARY_NUMBER', 'PRIMARY_DESIGNATOR', 'SECONDARY_NUMBER', 'SECONDARY_DESIGNATOR', 'CLOSE RUNWAY',
      'OPEN FREQUENCY', 'TYPE', 'FREQUENCY', 'NAME', 'CLOSE FREQUENCY',
      'OPEN APPROACH', 'TYPE', 'RUNWAY_NUMBER', 'RUNWAY_DESIGNATOR', 'CLOSE APPROACH',
      'CLOSE AIRPORT']) h.addToFacilityDefinition(DEF_FAC, f);
    for (const f of ['OPEN AIRPORT', 'LATITUDE', 'LONGITUDE',
      'OPEN TAXI_POINT', 'TYPE', 'BIAS_X', 'BIAS_Z', 'CLOSE TAXI_POINT',
      'OPEN TAXI_PARKING', 'TYPE', 'NAME', 'NUMBER', 'HEADING', 'RADIUS', 'BIAS_X', 'BIAS_Z', 'CLOSE TAXI_PARKING',
      'OPEN TAXI_PATH', 'TYPE', 'RUNWAY_NUMBER', 'RUNWAY_DESIGNATOR', 'START', 'END', 'NAME_INDEX', 'CLOSE TAXI_PATH',
      'OPEN TAXI_NAME', 'NAME', 'CLOSE TAXI_NAME',
      'CLOSE AIRPORT']) h.addToFacilityDefinition(DEF_TAXI, f);

    // Optional definition: an unsupported facility member must not disable normal airport/flight data.
    this.navApproachSupported=false;
    try {
      for (const f of navApproach.fields) h.addToFacilityDefinition(DEF_NAV_APPROACH,f);
      this.navApproachSupported=true;
    } catch { /* older SimConnect: keep documented fallback profiles */ }

    this.navStarSupported=false;
    try {
      for(const field of navStar.fields)h.addToFacilityDefinition(DEF_NAV_STAR,field);
      this.navStarSupported=true;
    } catch { /* Optional MSFS arrival data; existing airport service remains available. */ }

    this.navMissedSupported=false;
    try { for(const f of navMissed.fields)h.addToFacilityDefinition(DEF_NAV_MISSED,f); this.navMissedSupported=true; }
    catch { /* Optional, continue with generic missed approach. */ }

    this.parkingAirlinesSupported=false;
    try {
      for(const field of parkingAirlines.fields)h.addToFacilityDefinition(DEF_PARKING_AIRLINES,field);
      this.parkingAirlinesSupported=true;
    } catch { /* optional SDK data */ }

    h.on('simObjectData', (d) => {
      const b = d.data;
      if (d.requestID===REQ_LOCAL_CLOCK) {
        if(this.handle===h) {
          const seconds=f64(b);
          this.localClock=Number.isFinite(seconds)&&seconds>=0&&seconds<86400 ? {seconds,at:Date.now()} : null;
        }
        return;
      }
      if (this.nativeReq.get(d.objectID)===d.requestID) {
        try {
          const value=String(b.readString32()).replace(/\0/g,'').trim().toLowerCase();
          const runway=String(b.readString32()).replace(/\0/g,'').trim().toUpperCase();
          if (/^[a-z0-9 &-]{1,32}$/.test(value))this.nativeState.set(d.objectID,{value,runway,at:Date.now()});
        } catch { /* ne pas interpréter une valeur absente */ }
        return;
      }
      if (d.requestID === REQ_USER) {
        const v = USER_VARS.map(() => f64(b));
        const [lat, lon, alt, ialt, agl, gs, ias, vs, hdg, ground, eng, pbrake, wdir, wspd, temp, slp, vis, zulu, day, month, year, magHdg, baro] = v;
        const simTime = Date.UTC(year, month - 1, day) + Math.round(zulu * 1000);
        const simTimeValid=Number.isInteger(year)&&year>=2000&&year<=2200&&Number.isInteger(month)&&month>=1&&month<=12&&Number.isInteger(day)&&day>=1&&day<=31&&Number.isFinite(zulu)&&zulu>=0&&zulu<86400&&Number.isFinite(simTime)&&new Date(simTime).getUTCDate()===day;
        const at = Date.now();
        const track = groundTrack(this.user, {lat, lon, gs, at, onGround: ground > 0.5});
        const rawPressure=pressureAlt(baro);
        const validPressure=rawPressure!==null&&Number.isFinite(alt)&&Math.abs(rawPressure-alt)<=2500?rawPressure:null;
        this.user = { at, localClock:this.localClock, track, lat, lon, alt, ialt, pressureAlt:validPressure, agl, gs, ias, vs, hdg, magHdg, onGround: ground > 0.5, engines: eng > 0.5, parkingBrake: pbrake > 0.5,
          wind: { dir: wdir, kt: wspd }, wx: { temp: Math.round(temp), qnh: Math.round(slp), visKm: Math.round(vis / 100) / 10 }, simTimeValid, simTime: simTimeValid ? simTime : Date.now() };
        this.emit('user', this.user);
        return;
      }
      const [lat, lon, alt, gs, ground, hdg, baro, vs] = AI_VARS.map(() => f64(b));
      if (this.objReq.get(d.objectID) !== d.requestID) return;
      const prev=this.live.get(d.objectID), at=Date.now();
      const pAlt=pressureAlt(baro);
      // A zero/mismatched SimVar on an AI model is not a reportable pressure altitude.
      const validBaro=pAlt!==null && Math.abs(pAlt-alt)<=2500 ? pAlt : null;
      const pos = { lat, lon, alt, gs, onGround: ground > 0.5, hdg, at, pressureAlt:validBaro,
        levelState:trackLevel(prev?.levelState,validBaro,vs,at) };
      pos.track = groundTrack(prev, pos);
      this.live.set(d.objectID, pos);
    });
    h.on('assignedObjectID', (r) => {
      if(this.handle!==h)return;
      const p = this.pending.get(r.requestID);
      if (!p) {
        if(this.expiredCruise.delete(r.requestID)){
          try { h.aIRemoveObject(r.objectID,newReq()); } catch { /* connexion perdue */ }
        }
        return;
      }
      this.pending.delete(r.requestID); clearTimeout(p.timer);
      this.watch(r.objectID);
      if (p.nativeTerminal) this.watchNativeTerminal(r.objectID);
      p.resolve(r.objectID);
    });
    h.on('facilityData', (d) => {
      const p = this.facReq.get(d.userRequestId);
      if (this.handle!==h||!p) return;
      try {
        const b = d.data;
        if (p.navApproach) { navApproach.consume(p.data,d,rwyName); return; }
        if (p.navMissed) { navMissed.collect(p.data,d,rwyName); return; }
        if (p.navStar) { navStar.collect(p.data,d,rwyName); return; }
        if(p.parkingAirlines){parkingAirlines.collect(p.data,d);return;}
        if (p.taxi) {
          const t = p.data, i = d.itemIndex;
          if (d.type === 0) { t.lat = f64(b); t.lon = f64(b); }
          else if (d.type === 14) t.points[i] = { type: b.readInt32(), x: b.readFloat32(), z: b.readFloat32() };
          else if (d.type === 15) t.parkings[i] = { type: b.readInt32(), name: b.readInt32(), number: b.readUint32(), hdg: b.readFloat32(), radius: b.readFloat32(), x: b.readFloat32(), z: b.readFloat32() };
          else if (d.type === 16) { const type = b.readInt32(), rn = b.readInt32(), rd = b.readInt32(); t.paths.push({ type, rwyName: rwyName(rn, rd), start: b.readInt32(), end: b.readInt32(), nameIndex: b.readUint32() }); }
          else if (d.type === 17) t.names[i] = String(b.readString32() || '').trim();
          return;
        }
        if (d.type === 0) {
          p.data.lat = f64(b); p.data.lon = f64(b); p.data.altM = f64(b); p.data.name = String(b.readString64() || '').trim();
        } else if (d.type === 1) {
          const lat = f64(b), lon = f64(b), altM = f64(b);
          const hdg = b.readFloat32(), len = b.readFloat32(), wid = b.readFloat32();
          const pn = b.readInt32(), pd = b.readInt32(), sn = b.readInt32(), sd = b.readInt32();
          p.data.runways.push({ lat, lon, altM, hdg, lengthM: len, widthM: wid, primary: rwyName(pn, pd), secondary: rwyName(sn, sd) });
        } else if (d.type === 5) {
          const type = b.readInt32(), rwy = rwyName(b.readInt32(), b.readInt32());
          if (type === 4 && rwy && !p.data.ilsRunways.includes(rwy)) p.data.ilsRunways.push(rwy);
        } else if (d.type === 3) {
          const type = b.readInt32(), hz = b.readInt32(), name = String(b.readString64() || '').trim();
          if (FREQ_TYPES[type] && hz > 0) p.data.freqs.push({ type: FREQ_TYPES[type], mhz: Math.round(hz / 1000) / 1000, name });
        }
      } catch (e) { if(p.navApproach||p.parkingAirlines||p.navStar||p.navMissed)p.data.invalid=true; /* champ illisible : on garde le reste */ }
    });
    h.on('facilityDataEnd', (d) => {
      const p = this.facReq.get(d.userRequestId);
      if (this.handle!==h||!p) return;
      this.facReq.delete(d.userRequestId); clearTimeout(p.timer);
      p.resolve(p.data);
    });
    h.on('exception', (ex) => {
      const reqId = this.sends.get(ex.sendId);
      if (reqId == null) return;
      this.sends.delete(ex.sendId);
      const p = this.pending.get(reqId);
      if (p) { this.pending.delete(reqId); clearTimeout(p.timer); p.reject(new Error(explain(ex.exceptionName))); }
      const f = this.facReq.get(reqId);
      if (f) { this.facReq.delete(reqId); clearTimeout(f.timer); f.resolve(null); }
    });
    const lost = () => {
      if (this.handle !== h) return;
      this.connected = false; this.handle = null; this.user = null; this.framePressure.reset(); this.frameSubscription=null; this.live.clear(); this.objReq.clear(); this.nativeReq.clear(); this.nativeState.clear(); this.groundObservedIds.clear();
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Simulateur déconnecté')); }
      this.pending.clear();
      for(const [req,p] of this.facReq){if(p.navMissed){clearTimeout(p.timer);this.facReq.delete(req);p.resolve(null);}}
      this.expiredCruise.clear(); this.cruiseRouteHandle=null;
      this.emit('status', this.status());
      clearTimeout(this.retry); this.retry = setTimeout(() => this.connect(), 5000);
    };
    h.on('quit', lost); h.on('close', lost); h.on('error', lost);
  }

  watch(objectId) {
    if (!this.handle) return;
    const req = newReq();
    this.objReq.set(objectId, req);
    this.handle.requestDataOnSimObject(req, DEF_AI, objectId, SimConnectPeriod.SECOND); // toutes les secondes pour anticiper les conflits au sol
  }

  watchNativeTerminal(id) {
    const req=newReq();
    this.nativeReq.set(id,req);
    try { this.handle.requestDataOnSimObject(req,DEF_AI_STATE,id,SimConnectPeriod.SECOND); }
    catch { this.nativeReq.delete(id); }
  }
  terminalNativeState(id) { return this.nativeState.get(id); }
  objects() { return this.live; }

  wait(reqId, sendId, ms, what, nativeTerminal=false) {
    this.sends.set(sendId, reqId);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(reqId); reject(new Error(what + ' : pas de réponse du simulateur')); }, ms);
      this.pending.set(reqId, { resolve, reject, timer, nativeTerminal });
    });
  }

  createParked(title, tail, icao) {
    if (!this.handle) return Promise.reject(new Error('Simulateur non connecté'));
    const req = newReq();
    return this.wait(req, this.handle.aICreateParkedATCAircraft(title, tail, icao, req), 20000, 'Création au parking');
  }
  createEnroute(title, tail, flightNumber, planPath, fraction) {
    if (!this.handle) return Promise.reject(new Error('Simulateur non connecté'));
    const req = newReq();
    return this.wait(req, this.handle.aICreateEnrouteATCAircraft(title, tail, flightNumber, planPath, fraction, false, req), 20000, 'Création en vol');
  }
  createHistoryParkedNative(title, tail, icao) {
    const h=this.handle;
    if(!h||!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(tail)||!/^[A-Z0-9]{4}$/.test(icao))
      return Promise.reject(new Error('Création ATS historique invalide'));
    const req=newReq();
    return this.wait(req,h.aICreateParkedATCAircraft(title,tail,icao,req),8500,'Création ATS historique',true)
      .catch(e=>{if(this.handle===h&&/pas de réponse/.test(e.message)){this.expiredCruise.add(req);setTimeout(()=>this.expiredCruise.delete(req),60000).unref?.();}throw e});
  }
  createTerminalNative(title, tail, flightNumber, planPath, fraction) {
    const h=this.handle;
    if(!h || !/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(tail) || fraction!==1.5 || !planPath)
      return Promise.reject(new Error('Plan ATS d’approche introuvable ou invalide'));
    const req=newReq();
    // Legacy réservé aux modèles non modulaires sélectionnés par FSLTL.
    return this.wait(req,h.aICreateEnrouteATCAircraft(title,tail,flightNumber,planPath,fraction,false,req),8500,'Création ATS approche',true)
      .catch(e=>{
        if(this.handle===h && /pas de réponse/.test(e.message)){
          this.expiredCruise.add(req);
          setTimeout(()=>this.expiredCruise.delete(req),60000).unref?.();
        }
        throw e;
      });
  }
  createGroundObserved(title, contact) {
    const h=this.handle;
    if(!h || !/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(contact?.callsign||'') ||
       ![contact.lat,contact.lon,contact.alt,contact.track].every(Number.isFinite) ||
       Math.abs(contact.lat)>90||Math.abs(contact.lon)>180||contact.alt< -1500||contact.alt>15000||
       contact.track<0||contact.track>360) return Promise.reject(new Error('Position ADS-B au sol invalide'));
    const req=newReq(),init=new InitPosition();
    Object.assign(init,{latitude:contact.lat,longitude:contact.lon,altitude:contact.alt,
      heading:contact.track,onGround:true,airspeed:0});
    return this.wait(req,h.aICreateNonATCAircraft(title,contact.callsign,init,req),8500,'Création ADS-B sol')
      .then(id=>{if(this.handle===h)this.groundObservedIds.add(id);return id;})
      .catch(e=>{
        if(this.handle===h&&/pas de réponse/.test(e.message)){
          this.expiredCruise.add(req);
          setTimeout(()=>this.expiredCruise.delete(req),60000).unref?.();
        }
        throw e;
      });
  }
  // MSFS SDK: ON_GROUND for taxi, REVERSE (first waypoint only) for
  // observed backing. A single observed endpoint, never a generated route.
  // https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/api-reference/structures-and-enumerations/simconnect_waypoint_flags/
  async stopGroundObserved(objectId,target){
    const p=this.live.get(objectId),now=Date.now();
    if(!p||p.onGround!==true||!Number.isFinite(p.at)||now-p.at>4000||p.at>now+1000||!Number.isFinite(p.gs)||p.gs>12||p.gs<0||!Number.isFinite(target?.lat)||!Number.isFinite(target?.lon)||require('./geo').nm(p,target)*1852>20)throw new Error('Arrêt IA sans position fraîche');
    return this.setGroundObservedWaypoint(objectId,target,0,false,true);
  }
  async setGroundObservedWaypoint(objectId, target, kt, reverse=false, stopping=false) {
    const h=this.handle;
    if(!h||!this.groundObservedIds.has(objectId)||!this.objReq.has(objectId)||
       ![target?.lat,target?.lon,kt].every(Number.isFinite)||Math.abs(target.lat)>90||Math.abs(target.lon)>180||
       (stopping?kt!==0||reverse:kt<2||kt>(reverse?4:12)))throw new Error('Déplacement ADS-B sol invalide');
    if(this.cruiseRouteHandle!==h){
      h.addToDataDefinition(DEF_CRUISE_ROUTE,'AI WAYPOINT LIST','number',SimConnectDataType.WAYPOINT);
      this.cruiseRouteHandle=h;
    }
    const waypoint=Object.assign(new Waypoint(),{latitude:target.lat,longitude:target.lon,altitude:0,speed:kt,
      flags:SimConnectConstants.WAYPOINT_ON_GROUND|SimConnectConstants.WAYPOINT_ALTITUDE_IS_AGL|
        SimConnectConstants.WAYPOINT_SPEED_REQUESTED|(reverse?SimConnectConstants.WAYPOINT_REVERSE:0)});
    const req=newReq(), sendId=h.setDataOnSimObject(DEF_CRUISE_ROUTE,objectId,[waypoint]);
    const p=this.wait(req,sendId,4000,'Déplacement ADS-B sol');
    const timer=setTimeout(()=>{const x=this.pending.get(req);if(x){this.pending.delete(req);clearTimeout(x.timer);x.resolve(true);}},800);
    try{return await p;}finally{clearTimeout(timer);this.sends.delete(sendId);}
  }
  createGuidedCruise(title, contact) { return this.createGuidedTraffic(title,contact,false); }
  createGuidedTerminal(title, contact) { return this.createGuidedTraffic(title,contact,true); }
  createGuidedTraffic(title, contact, terminal) {
    if (!this.handle) return Promise.reject(new Error('Simulateur non connecté'));
    if(!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(contact?.callsign || '') ||
       ![contact.lat,contact.lon,contact.alt,contact.track].every(Number.isFinite) ||
       Math.abs(contact.lat)>90 || Math.abs(contact.lon)>180 || contact.alt<(terminal?2500:17500) ||
       contact.alt>(terminal?24500:47000) || contact.track<0 || contact.track>360 ||
       (terminal && (!Number.isFinite(contact.gs)||contact.gs<135||contact.gs>245))) return Promise.reject(new Error('Position de trafic guidé invalide'));
    const req = newReq(), h=this.handle, init=new InitPosition();
    Object.assign(init,{latitude:contact.lat,longitude:contact.lon,altitude:contact.alt,
      heading:contact.track,onGround:false,airspeed:terminal?Math.round(contact.gs):Airspeed.Cruise});
    return this.wait(req,h.aICreateNonATCAircraft(title,contact.callsign,init,req),8500,terminal?'Création approche':'Création croisière')
      .catch(e=>{
        if(this.handle===h && /pas de réponse/.test(e.message)){
          this.expiredCruise.add(req);
          setTimeout(()=>this.expiredCruise.delete(req),60000).unref?.();
        }
        throw e;
      });
  }
  setCruiseWaypoints(objectId, route) { return this.setTrafficWaypoints(objectId,route,false); }
  setTerminalWaypoints(objectId, route) { return this.setTrafficWaypoints(objectId,route,true); }
  async setTrafficWaypoints(objectId, route, terminal) {
    const h=this.handle;
    if(!h || !this.objReq.has(objectId) || !Array.isArray(route) || route.length<2 || route.length>5 ||
       route.some(p=>![p.lat,p.lon,p.alt].every(Number.isFinite) || Math.abs(p.lat)>90 ||
         Math.abs(p.lon)>180 || p.alt<(terminal?1800:17000) || p.alt>(terminal?24500:47000) ||
         (terminal && (!Number.isFinite(p.kt)||p.kt<145||p.kt>215))))
      throw new Error('Route invalide ou objet non suivi');
    if(this.cruiseRouteHandle!==h){
      h.addToDataDefinition(DEF_CRUISE_ROUTE,'AI WAYPOINT LIST','number',SimConnectDataType.WAYPOINT);
      this.cruiseRouteHandle=h;
    }
    const items=route.map(p=>Object.assign(new Waypoint(),{latitude:p.lat,longitude:p.lon,
      altitude:p.alt,speed:terminal?p.kt:0,flags:SimConnectConstants.WAYPOINT_COMPUTE_VERTICAL_SPEED |
      (terminal?SimConnectConstants.WAYPOINT_SPEED_REQUESTED:0)}));
    const req=newReq(), sendId=h.setDataOnSimObject(DEF_CRUISE_ROUTE,objectId,items);
    const p=this.wait(req,sendId,4000,terminal?'Route d’approche':'Route de croisière');
    const timer=setTimeout(()=>{
      const x=this.pending.get(req);
      if(x){this.pending.delete(req);clearTimeout(x.timer);x.resolve(true);}
    },800);
    try {return await p;} finally {clearTimeout(timer);this.sends.delete(sendId);}
  }
  setPlan(objectId, planPath) {
    if (!this.handle) return Promise.reject(new Error('Simulateur non connecté'));
    const req = newReq();
    const p = this.wait(req, this.handle.aISetAircraftFlightPlan(objectId, planPath, req), 60000, 'Plan de vol');
    setTimeout(() => { const x = this.pending.get(req); if (x) { this.pending.delete(req); clearTimeout(x.timer); x.resolve(true); } }, 2000);
    return p;
  }
  async remove(objectId) {
    const req = this.objReq.get(objectId);
    // En cas de refus immédiat, garder le suivi pour réessayer au prochain relevé.
    if (this.handle) await this.handle.aIRemoveObject(objectId, newReq());
    this.live.delete(objectId); this.objReq.delete(objectId); this.nativeReq.delete(objectId); this.nativeState.delete(objectId); this.groundObservedIds.delete(objectId);
    if (!this.handle) return Promise.resolve();
    try { if (req != null) this.handle.requestDataOnSimObject(req, DEF_AI, objectId, SimConnectPeriod.NEVER); } catch (e) { /* rien */ }
    return Promise.resolve();
  }

  // aéroport complet : coordonnées, nom, pistes, fréquences
  airportFull(icao) {
    if (!this.handle) return Promise.resolve(null);
    const req = newReq();
    return new Promise((resolve) => {
      const data = { icao, name: icao, runways: [], freqs: [], ilsRunways: [] };
      const timer = setTimeout(() => { this.facReq.delete(req); resolve(null); }, 15000);
      this.facReq.set(req, { data, timer, resolve: (d) => {
        if (!d || !Number.isFinite(d.lat) || (!d.lat && !d.lon)) return resolve(null);
        resolve({ icao, name: d.name || icao, lat: d.lat, lon: d.lon, alt: Math.round((d.altM || 0) * 3.28084), runways: d.runways, freqs: d.freqs, ilsRunways: d.ilsRunways });
      } });
      try { this.sends.set(this.handle.requestFacilityData(DEF_FAC, req, icao), req); } catch (e) { clearTimeout(timer); this.facReq.delete(req); resolve(null); }
    });
  }
  airport(icao) { return this.airportFull(icao); }
  airportApproaches(icao) {
    if (!this.handle || !this.navApproachSupported) return Promise.resolve(null);
    const req=newReq();
    return new Promise(resolve=>{
      const data={approaches:new Map(),legs:new Map()};
      const timer=setTimeout(()=>{this.facReq.delete(req);resolve(null);},12000);
      this.facReq.set(req,{navApproach:true,data,timer,resolve:d=>resolve(d?navApproach.complete(d):null)});
      try { this.sends.set(this.handle.requestFacilityData(DEF_NAV_APPROACH,req,icao),req); }
      catch { clearTimeout(timer);this.facReq.delete(req);resolve(null); }
    });
  }

  airportStars(icao){
    if(!this.handle||!this.navStarSupported)return Promise.resolve(null);
    const req=newReq();
    return new Promise(resolve=>{
      const data=navStar.init();
      const timer=setTimeout(()=>{this.facReq.delete(req);resolve(null);},15000);
      this.facReq.set(req,{navStar:true,data,timer,resolve:d=>resolve(d?navStar.complete(d):null)});
      try{this.sends.set(this.handle.requestFacilityData(DEF_NAV_STAR,req,icao),req);}
      catch{clearTimeout(timer);this.facReq.delete(req);resolve(null);}
    });
  }

  airportMissedApproaches(icao){
    if(!this.handle||!this.navMissedSupported)return Promise.resolve(null);
    const req=newReq();
    return new Promise(resolve=>{
      const data=navMissed.init();
      const timer=setTimeout(()=>{this.facReq.delete(req);resolve(null);},12000);
      this.facReq.set(req,{navMissed:true,data,timer,resolve:d=>resolve(d?navMissed.complete(d):null)});
      try{this.sends.set(this.handle.requestFacilityData(DEF_NAV_MISSED,req,icao),req);}
      catch{clearTimeout(timer);this.facReq.delete(req);resolve(null);}
    });
  }

  airportParkingAirlines(icao){
    if(!this.handle||!this.parkingAirlinesSupported)return Promise.resolve(null);
    const req=newReq();
    return new Promise(resolve=>{
      const data={parking:new Map(),airlines:new Map()};
      const timer=setTimeout(()=>{this.facReq.delete(req);resolve(null);},15000);
      this.facReq.set(req,{parkingAirlines:true,data,timer,resolve:d=>resolve(d?parkingAirlines.complete(d):null)});
      try{this.sends.set(this.handle.requestFacilityData(DEF_PARKING_AIRLINES,req,icao),req);}
      catch{clearTimeout(timer);this.facReq.delete(req);resolve(null);}
    });
  }

  // réseau de roulage d'un aéroport (peut être gros : 60 s au plus)
  airportTaxi(icao) {
    if (!this.handle) return Promise.resolve(null);
    const req = newReq();
    return new Promise((resolve) => {
      const data = { icao, lat: NaN, lon: NaN, points: [], parkings: [], paths: [], names: [] };
      const timer = setTimeout(() => { this.facReq.delete(req); resolve(null); }, 60000);
      this.facReq.set(req, { taxi: true, data, timer, resolve: (d) => resolve(d && Number.isFinite(d.lat) && d.paths.length ? d : null) });
      try { this.sends.set(this.handle.requestFacilityData(DEF_TAXI, req, icao), req); } catch (e) { clearTimeout(timer); this.facReq.delete(req); resolve(null); }
    });
  }
}

function explain(name) {
  const n = String(name || '');
  if (/OBJECT_OUTSIDE_REALITY_BUBBLE/i.test(n)) return 'hors zone active du simulateur (' + n + ')';
  if (/CREATE_OBJECT_FAILED|OBJECT_CONTAINER/i.test(n)) return 'création d’avion refusée par le simulateur (' + n + ')';
  if (/NO_PARKING|PARKING|ATC_FAILED/i.test(n)) return 'aucune place de parking libre';
  if (/FLIGHT_PLAN/i.test(n)) return 'plan de vol refusé par le simulateur';
  return 'refusé par le simulateur (' + n + ')';
}

module.exports = { Sim, explain, rwyName };

