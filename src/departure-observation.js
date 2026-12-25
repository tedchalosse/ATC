'use strict';
// ADS-B observation diagnostics only. No SimConnect object, route, clearance,
// runway occupancy or predicted position. Each transition requires consecutive
// reports in the same airport snapshot stream.
const geo=require('./geo'),RW=require('./runways');
const MAX_FRAME_GAP=100000, RECENT=180000, MAX_RECORDS=400, MAX_ROWS=12;
const finite=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
const position=a=>finite(a?.lat,-90,90)&&finite(a?.lon,-180,180);
function same(a,b){return a&&b&&a.hex===b.hex&&a.callsign===b.callsign&&a.type===b.type;}
function record(a,airport,stamp,now){
  if(!position(a)||!/^[0-9a-f]{6}$/.test(a.hex||'')||!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(a.flight||'')||
    !/^[A-Z0-9]{2,4}$/.test(a.t||'')||!finite(a.seen_pos,0,12)||!finite(stamp,now-15000,now+3000)||
    !finite(a.gs,0,320)||(a.rc!=null&&!finite(a.rc,0,250)))return null;
  const at=stamp-a.seen_pos*1000;
  if(now-at>22000||at>now+1000)return null;
  const ground=a.alt_baro==='ground';
  if(ground&&(!finite(a.gs,0,180)||geo.nm(a,airport)>4.5))return null;
  const rate=a.geom_rate??a.baro_rate;
  if(!ground&&(!finite(a.alt_geom-airport.alt,150,9500)||!finite(a.alt_baro-airport.alt,100,10000)||
      Math.abs(a.alt_geom-a.alt_baro)>1200||!finite(a.gs,100,320)||!finite(a.track,0,360)||
      !finite(rate,-500,5500)||geo.nm(a,airport)>22))return null;
  return {hex:a.hex,callsign:a.flight,type:a.t,lat:a.lat,lon:a.lon,ground,alt:ground?null:a.alt_geom,at,gs:a.gs,
    track:finite(a.track,0,360)?a.track:null,rate:ground?null:rate,trueHeading:finite(a.true_heading,0,360)?a.true_heading:null};
}
function plausible(a,b){
  if(!same(a,b))return false;
  const sec=(b.at-a.at)/1000, dist=geo.nm(a,b);
  if(!finite(sec,8,90)||!finite(dist,0.05,8))return false;
  // Actual point-to-point displacement consistent with observed speed.
  // Never extrapolate, and allow small ADS-B timing/position uncertainty.
  const speed=dist*3600/sec, bearing=geo.bearing(a,b);
  return speed<=Math.min(350,Math.max(a.gs,b.gs)+60)&&geo.angle(bearing,b.track)<=48;
}
function runway(a,b,airport){
  if(!a.ground||a.gs<35||!finite(a.track,0,360))return null;
  const matches=RW.ends(airport.runways).filter(e=>{
    if(!/^\d{2}[LRC]?$/.test(e.name||'')||!position(e.threshold)||!position(e.end)||!finite(e.lengthM,1000,7000))return false;
    const g=RW.project(e,a),p=RW.project(e,b);
    return g.along>=0&&g.along<=e.lengthM&&Math.abs(g.cross)<=Math.min(50,e.widthM/2+20)&&
      geo.angle(e.hdg,a.track)<=20&&geo.angle(e.hdg,b.track)<=35&&p.along>=g.along+100&&Math.abs(p.cross)<=600;
  });
  return matches.length===1?matches[0].name:null;
}
class DepartureObservation{
  constructor(){this.reset();}
  reset(){this.airport=null;this.frame=null;this.previous=new Map();this.active=new Map();this.recent=new Map();this.transitions=0;this.groundCount=0;this.airCount=0;}
  ingest(airport,rows,stamp,now){
    if(!/^[A-Z0-9]{4}$/.test(airport?.icao||'')||!position(airport)||!finite(airport.alt,-1500,15000)||
       !finite(stamp,now-15000,now+3000)||!Array.isArray(rows))return;
    if(this.airport!==airport.icao){this.reset();this.airport=airport.icao;}
    if(this.frame!==null&&stamp<=this.frame)return; // same/older provider frame cannot advance a track
    if(this.frame!==null&&stamp-this.frame>MAX_FRAME_GAP){for(const [hex,d] of this.active)this.recent.set(hex,{...d,status:'interrupted'});this.previous.clear();this.active.clear();}
    const frame=new Map(),ambiguous=new Set();
    for(const a of rows){
      const p=record(a,airport,stamp,now);if(!p)continue;
      const old=frame.get(p.hex);
      if(old){if(!same(old,p)||old.ground!==p.ground||old.alt!==p.alt||geo.nm(old,p)>0.02)ambiguous.add(p.hex);continue;}
      if(frame.size<MAX_RECORDS)frame.set(p.hex,p);
    }
    for(const hex of ambiguous)frame.delete(hex);
    const next=new Map();
    for(const [hex,p] of frame){
      const before=this.previous.get(hex),prior=this.active.get(hex);
      if(!p.ground&&before&&before.ground&&p.rate>=250&&p.alt-airport.alt<=5500&&geo.nm(p,airport)<=12&&plausible(before,p)){
        const d={hex,callsign:p.callsign,type:p.type,runway:runway(before,p,airport),groundAt:before.at,startedAt:p.at,
          lastAt:p.at,alt:p.alt,lat:p.lat,lon:p.lon,points:2,status:'observed'};
        next.set(hex,d);this.recent.delete(hex);this.transitions++;
      }else if(!p.ground&&before&&!before.ground&&prior&&same(before,p)&&plausible(before,p)&&p.alt>=before.alt-300){
        next.set(hex,{...prior,lastAt:p.at,alt:p.alt,lat:p.lat,lon:p.lon,points:prior.points+1});
      }
    }
    for(const [hex,d] of this.active)if(!next.has(hex))this.recent.set(hex,{...d,status:'interrupted'});
    for(const [hex,d] of this.recent)if(now-d.lastAt>RECENT||next.has(hex))this.recent.delete(hex);
    while(this.recent.size>MAX_RECORDS)this.recent.delete(this.recent.keys().next().value);
    this.previous=frame;this.active=next;this.frame=stamp;
    this.groundCount=[...frame.values()].filter(p=>p.ground).length;
    this.airCount=frame.size-this.groundCount;
  }
  view(now,msfs=[]){
    const fresh=finite(this.frame,now-MAX_FRAME_GAP,now+3000);
    const eligible=[...this.active.values(),...this.recent.values()].filter(d=>finite(d.lastAt,now-RECENT,now+1000));
    const active=eligible.filter(d=>fresh&&d.status==='observed'&&now-d.lastAt<=MAX_FRAME_GAP).length;
    const rows=eligible.sort((a,b)=>b.lastAt-a.lastAt).slice(0,MAX_ROWS).map(d=>{
        const current=fresh&&d.status==='observed'&&now-d.lastAt<=MAX_FRAME_GAP;
        // A separate SimConnect position is corroborated only from a fresh LIVE
        // source, same callsign AND aircraft type, geographically close. Historic
        // reconstructed rows can never satisfy this evidence. Never added to radar.
        const msfsConfirmed=current&&msfs.some(p=>
          (p.source==='adsb'||p.source==='adsb-terminal')&&p.historical!==true&&p.onGround===false&&
          p.callsign===d.callsign&&p.type===d.type&&position(p)&&finite(p.at,now-10000,now+1000)&&
          geo.nm(p,d)<=2&&finite(p.alt,d.alt-1400,d.alt+1400));
        return {callsign:d.callsign,type:d.type,runway:d.runway,groundAt:d.groundAt,startedAt:d.startedAt,lastAt:d.lastAt,
          alt:Math.round(d.alt),points:d.points,status:current?'observed':'interrupted',msfsConfirmed};
      });
    return {airport:this.airport,frameAt:this.frame,coverageFresh:fresh,ground:fresh?this.groundCount:null,lowAir:fresh?this.airCount:null,
      transitions:this.transitions,active,rows};
  }
}
module.exports={DepartureObservation,record,plausible,runway};
