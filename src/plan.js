'use strict';
// Plans de vol au format de MSFS (.PLN) donnés aux avions IA.
// La route suit le grand cercle avec des points intermédiaires ; l'IA du simulateur s'occupe
// du repoussage, du roulage, du décollage, de l'atterrissage et du roulage jusqu'au parking.
const fs = require('fs');
const path = require('path');
const geo = require('./geo');
const HistoricalIfr = require('./history-ifr');

// niveau de croisière réaliste selon la distance (pieds), arrondi au niveau impair/pair selon le sens
function cruiseFeet(distNm, track) {
  let fl;
  if (distNm < 120) fl = 160;
  else if (distNm < 250) fl = 260;
  else if (distNm < 450) fl = 340;
  else if (distNm < 2000) fl = 370;
  else fl = 380;
  // règle semi-circulaire : vers l'est niveaux impairs (FL370), vers l'ouest pairs (FL360)
  const east = track != null ? track < 180 : true;
  const odd = Math.round(fl / 10) % 2 === 1;
  if (east && !odd) fl -= 10;
  if (!east && odd) fl -= 10;
  return fl * 100;
}

// N49° 0' 34.92",E2° 32' 52.44",+000392.00
function dms(v, pos, neg) {
  const h = v >= 0 ? pos : neg;
  const a = Math.abs(v);
  const d = Math.floor(a);
  const mf = (a - d) * 60;
  const m = Math.floor(mf);
  const s = (mf - m) * 60;
  return `${h}${d}° ${m}' ${s.toFixed(2)}"`;
}
function lla(p, altFt) {
  const alt = (altFt >= 0 ? '+' : '-') + String(Math.abs(altFt || 0).toFixed(2)).padStart(9, '0');
  return `${dms(p.lat, 'N', 'S')},${dms(p.lon, 'E', 'W')},${alt}`;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Points intermédiaires tous les ~stepNm (au plus 40), sans compter les aéroports
function waypoints(a, b, stepNm) {
  const d = geo.nm(a, b);
  const n = Math.min(40, Math.max(0, Math.floor(d / (stepNm || 250)) - 1));
  const out = [];
  for (let i = 1; i <= n; i++) out.push(geo.along(a, b, i / (n + 1)));
  return out;
}

// dep / arr : { icao, name, lat, lon, alt }
function build(dep, arr, runways = {}, terminal = null) {
  const hint = value => {
    const m = /^(0?[1-9]|[12][0-9]|3[0-6])([LCR]?)$/.exec(value || '');
    return m ? {number:Number(m[1]), designator:{L:'LEFT',C:'CENTER',R:'RIGHT'}[m[2]]} : null;
  };
  const dist = geo.nm(dep, arr);
  const cruise = terminal ? terminal.alt : cruiseFeet(dist, geo.bearing(dep, arr));
  const wps = terminal ? terminal.wps : waypoints(dep, arr, 250);
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<SimBase.Document Type="AceXML" version="1,0">');
  lines.push('    <Descr>AceXML Document</Descr>');
  lines.push('    <FlightPlan.FlightPlan>');
  lines.push(`        <Title>${esc(dep.icao)} to ${esc(arr.icao)}</Title>`);
  lines.push('        <FPType>IFR</FPType>');
  lines.push(terminal ? '        <RouteType>LowAlt</RouteType>' : '        <RouteType>HighAlt</RouteType>');
  lines.push(`        <CruisingAlt>${cruise}</CruisingAlt>`);
  lines.push(`        <DepartureID>${esc(dep.icao)}</DepartureID>`);
  lines.push(`        <DepartureLLA>${lla(dep, dep.alt || 0)}</DepartureLLA>`);
  lines.push(`        <DestinationID>${esc(arr.icao)}</DestinationID>`);
  lines.push(`        <DestinationLLA>${lla(arr, arr.alt || 0)}</DestinationLLA>`);
  lines.push(`        <Descr>${esc(dep.icao)}, ${esc(arr.icao)}</Descr>`);
  lines.push(`        <DepartureName>${esc(dep.name || dep.icao)}</DepartureName>`);
  lines.push(`        <DestinationName>${esc(arr.name || arr.icao)}</DestinationName>`);
  lines.push('        <AppVersion>');
  lines.push('            <AppVersionMajor>11</AppVersionMajor>');
  lines.push('            <AppVersionBuild>282174</AppVersionBuild>');
  lines.push('        </AppVersion>');
  const ap = (p, runway, approach = null) => {
    const selected = hint(runway);
    lines.push(`        <ATCWaypoint id="${esc(p.icao)}">`);
    lines.push('            <ATCWaypointType>Airport</ATCWaypointType>');
    lines.push(`            <WorldPosition>${lla(p, p.alt || 0)}</WorldPosition>`);
    if (approach==='ILS') lines.push('            <ApproachTypeFP>ILS</ApproachTypeFP>');
    if (selected) {
      lines.push(`            <RunwayNumberFP>${selected.number}</RunwayNumberFP>`);
      if (selected.designator) lines.push(`            <RunwayDesignatorFP>${selected.designator}</RunwayDesignatorFP>`);
    }
    lines.push(`            <ICAO><ICAOIdent>${esc(p.icao)}</ICAOIdent></ICAO>`);
    lines.push('        </ATCWaypoint>');
  };
  ap(dep,runways.dep);
  wps.forEach((w, i) => {
    lines.push(`        <ATCWaypoint id="WP${String(i + 1).padStart(2, '0')}">`);
    lines.push('            <ATCWaypointType>User</ATCWaypointType>');
    lines.push(`            <WorldPosition>${lla(w, w.alt ?? cruise)}</WorldPosition>`);
    lines.push('        </ATCWaypoint>');
  });
  ap(arr,runways.arr,terminal ? 'ILS' : null);
  lines.push('    </FlightPlan.FlightPlan>');
  lines.push('</SimBase.Document>');
  return { xml: lines.join('\r\n') + '\r\n', cruise, distNm: dist, waypoints: wps.length };
}

// Écrit le plan dans le dossier donné ; renvoie le chemin SANS « .pln » (format attendu par SimConnect)
function write(dir, name, dep, arr, runways) {
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, name.replace(/[^A-Za-z0-9_-]/g, '_'));
  const p = build(dep, arr, runways);
  fs.writeFileSync(base + '.pln', p.xml, 'utf8');
  return Object.assign({ path: base }, p);
}

// Option d'essai : départ réservé à la construction du plan, jamais une origine publiée pour l'ADS-B.
// Les deux points User encadrent la position fraîche observée, sur le même segment.
// 1.5 = milieu des points d'index 1 et 2, pas un pourcentage du trajet.
// https://docs.flightsimulator.com/msfs2024/flighting/programming-apis/simconnect/api-reference/ai-object/simconnect_aicreateenrouteatcaircraft_ex1/
const { supportsNativeRunway } = require('./native-arrival-runway');
function buildTerminal(dep, arr, end, c) {
  const pos=p=>Number.isFinite(p?.lat)&&Math.abs(p.lat)<=90&&Number.isFinite(p?.lon)&&Math.abs(p.lon)<=180;
  if (!pos(dep)||!pos(arr)||!pos(end?.threshold)||!pos(c)||!/^[A-Z]{4}$/.test(dep.icao)||dep.icao===arr.icao||
      !supportsNativeRunway(arr,end)||
      !(c.n>=17&&c.n<=25)||!(c.alt>=4500&&c.alt<=8900)||!Number.isFinite(end.hdg))return null;
  const wps=[geo.dest(c,(end.hdg+180)%360,2),geo.dest(c,end.hdg,2)];
  return {...build(dep,arr,{arr:end.name},{alt:Math.round(c.alt),wps}),fraction:1.5};
}
function writeTerminal(dir, name, dep, arr, end, c) {
  const p=buildTerminal(dep,arr,end,c);
  if(!p||!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(name))return null;
  fs.mkdirSync(dir,{recursive:true});
  const base=path.join(dir,'native-'+name);
  fs.writeFileSync(base+'.pln',p.xml,'utf8');
  return {...p,path:base};
}
// Historical native arrival: simulated position derived from a scene ILS
// runway, not the ADS-B position or a published aircraft flight plan.
function writeHistoryNative(dir,f,c){
 const valid=p=>Number.isFinite(p?.lat)&&Math.abs(p.lat)<=90&&Number.isFinite(p?.lon)&&Math.abs(p.lon)<=180;
 const dep=f.fromA,arr=f.toA,end=f.end;
 if(!valid(dep)||!valid(arr)||!end||!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(f.callsign)||dep.icao===arr.icao)return null;
 if(f.role==='dep'){
  const p=write(dir,'history-dep-'+f.callsign,dep,arr,{dep:end.name});
  const proof=HistoricalIfr.nativePlan(f,p);
  return proof?{...p,historyIfrPlan:proof}:p;
 }
 if(f.role!=='arr'||!valid(c)||!arr.ilsRunways?.includes(end.name)||c.n!==18)return null;
 const wps=[geo.dest(c,(end.hdg+180)%360,2),geo.dest(c,end.hdg,2)];
 const p=build(dep,arr,{arr:end.name},{alt:Math.round(c.alt),wps});
 fs.mkdirSync(dir,{recursive:true});const base=path.join(dir,'history-arr-'+f.callsign);
 fs.writeFileSync(base+'.pln',p.xml,'utf8');return {...p,path:base,fraction:1.5};
}
module.exports = { build, write, cruiseFeet, lla, waypoints, buildTerminal, writeTerminal, writeHistoryNative };
