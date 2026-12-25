'use strict';
// A separate observation-only layer. These contacts are NOT local simulator aircraft:
// no extrapolation, no waypoints, no controller/ATC use, no native arrival and no injection.
const geo=require('./geo');
const MAX_AGE=18000, MAX=40;
const finite=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
const position=a=>finite(a?.lat,-90,90)&&finite(a?.lon,-180,180);
const callsign=a=>/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(a?.flight||'');
const hex=a=>/^[0-9a-f]{6}$/i.test(a?.hex||'');
function samplePoint(a,airport,snapshot,now) {
  if(!position(a)||!position(airport)||!finite(airport.alt,-500,15000)||!callsign(a)||!hex(a)||
    !finite(snapshot,now-17000,now+1000)||!finite(a.seen_pos,0,10)||
    !finite(a.alt_baro-airport.alt,1000,14000)||!finite(a.alt_geom-airport.alt,1000,14000)||
    Math.abs(a.alt_baro-a.alt_geom)>1200||!finite(a.gs,100,350)||!finite(a.track,0,360)||
    geo.nm(a,airport)>29)return null;
  const at=snapshot-a.seen_pos*1000;
  if(now-at<0||now-at>MAX_AGE)return null;
  return {lat:a.lat,lon:a.lon,alt:a.alt_geom,gs:a.gs,track:a.track,hdg:a.track,callsign:a.flight,
    hex:a.hex.toLowerCase(),type:/^[A-Z0-9]{2,4}$/.test(a.t||'')?a.t:'',at,seenAt:at,to:airport.icao,
    source:'adsb-terminal-radar',radarOnly:true,onGround:false};
}
class TerminalObservation {
  constructor(){this.clear();}
  clear(){this.apt=null;this.key=null;this.contacts=[];this.lastSnapshot=-Infinity;}
  context(airport,key){
    if(airport!==this.apt||key!==this.key){this.clear();this.apt=airport;this.key=key;}
  }
  ingest(airport,key,rows,snapshot,now,finalHex=new Set()){
    this.context(airport,key);
    if(!Number.isFinite(snapshot)||snapshot<=this.lastSnapshot)return;
    this.lastSnapshot=snapshot;
    // Duplicate hex or callsign must not be reconstructed as two positions.
    const countsHex=new Map(),countsCall=new Map();
    for(const a of rows){if(hex(a)){const h=a.hex.toLowerCase();countsHex.set(h,(countsHex.get(h)||0)+1);}if(callsign(a))countsCall.set(a.flight,(countsCall.get(a.flight)||0)+1);}
    const measured=[];
    for(const a of rows){
      const p=samplePoint(a,airport,snapshot,now);
      if(!p||countsHex.get(p.hex)!==1||countsCall.get(p.callsign)!==1)continue;
      measured.push({...p,finalCompatible:finalHex.has(p.hex)});
    }
    this.contacts=measured.sort((a,b)=>b.at-a.at||a.callsign.localeCompare(b.callsign)).slice(0,MAX);
  }
  count(){return this.contacts.length;}
  view({user,now,key,enabled,radiusNm=25,blocked=new Set()}){
    if(!enabled||key!==this.key||!this.apt||!position(user)||!finite(user.at,now-9000,now+1000)||
      !finite(user.simTime,now-900000,now+900000)||geo.nm(user,this.apt)>32||
      !(user.onGround||finite(user.alt,Math.max(-1000,this.apt.alt-1000),this.apt.alt+12000)))return [];
    return this.contacts.filter(c=>finite(c.at,now-MAX_AGE,now)&&!blocked.has(c.callsign)&&geo.nm(user,c)<=radiusNm)
      .map(({hex,...c})=>c); // raw ICAO address deliberately stays private to this process
  }
}
module.exports={TerminalObservation,samplePoint,MAX_AGE};
