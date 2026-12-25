'use strict';
// A ground movement is a replay between two actual, fresh ADS-B positions.
// No extrapolation, no generated route, no guessed pushback or taxi clearance.
const geo=require('./geo');
const RW=require('./runways');
const meters=(a,b)=>geo.nm(a,b)*geo.M_PER_NM;
const valid=p=>Number.isFinite(p?.lat)&&Number.isFinite(p?.lon)&&Math.abs(p.lat)<=90&&Math.abs(p.lon)<=180;
function project(p,a,b){
  const length=meters(a,b);
  if(!Number.isFinite(length)||length<1)return null;
  const angle=geo.angle(geo.bearing(a,b),geo.bearing(a,p))*Math.PI/180;
  const d=meters(a,p),along=d*Math.cos(angle),cross=Math.abs(d*Math.sin(angle));
  return {length,along,cross,dist:Math.hypot(cross,along<0?-along:Math.max(0,along-length))};
}
function distanceToSegment(p,a,b){return project(p,a,b)?.dist??meters(p,a);}
function runwayClear(a,b,airport){
  const ends=RW.ends(airport?.runways);
  if(!ends.length)return false;
  const n=Math.max(2,Math.ceil(meters(a,b)/10));
  for(let i=0;i<=n;i++){
    const p=geo.along(a,b,i/n);
    if(ends.some(e=>{const q=RW.project(e,p);return q.along>=-70&&q.along<=e.lengthM+70&&Math.abs(q.cross)<=e.widthM/2+55;}))return false;
  }
  return true;
}
// Real scenery can split one straight taxiway into multiple graph edges.
// The endpoint command is still the actual ADS-B endpoint, not a waypoint
// generated from a guessed route. Only a unique, unbranched, typed/name-matched
// straight pair is allowed; parking connectors, turns and intersections stay out.
function continuousStraightTaxi(a,b,geometry){
  const paths=(geometry?.paths||[]).filter(p=>valid(p.a)&&valid(p.b));
  const inside=(p,x)=>{const q=project(x,p.a,p.b);return q&&q.cross<=10&&q.along>=0&&q.along<=q.length;};
  const start=paths.filter(p=>inside(p,a)),end=paths.filter(p=>inside(p,b));
  if(start.length!==1||end.length!==1||start[0]===end[0])return null;
  const p=start[0],q=end[0];
  if(p.type!==1||q.type!==1||p.parking!==false||q.parking!==false||typeof p.name!=='string'||
     !/^[A-Z0-9]{1,8}$/i.test(p.name)||p.name.toUpperCase()!==String(q.name).toUpperCase())return null;
  const joins=[];
  for(const x of [p.a,p.b])for(const y of [q.a,q.b])if(meters(x,y)<=0.5)joins.push(x);
  if(joins.length!==1)return null;
  const join=joins[0];
  if(paths.some(z=>z!==p&&z!==q&&distanceToSegment(join,z.a,z.b)<=1))return null;
  if(meters(a,join)<8||meters(b,join)<8||geo.angle(geo.bearing(a,join),geo.bearing(join,b))>8||
     distanceToSegment(join,a,b)>6)return null;
  const steps=Math.max(2,Math.ceil(meters(a,b)/10));
  for(let i=0;i<=steps;i++){const x=geo.along(a,b,i/steps);if(Math.min(distanceToSegment(x,p.a,p.b),distanceToSegment(x,q.a,q.b))>12)return null;}
  return {parking:false,name:p.name,type:1};
}
function observedMove(a,b,geometry,airport){
  if(!valid(a)||!valid(b)||a.hex!==b.hex||a.callsign!==b.callsign||a.type!==b.type||
     a.airport!==b.airport||a.airport!==airport?.icao||a.headingSource==='scene'||b.headingSource==='scene'||![a.seenAt,b.seenAt,a.gs,b.gs].every(Number.isFinite))return null;
  const seconds=(b.seenAt-a.seenAt)/1000, distance=meters(a,b), kt=distance/seconds/0.514444;
  if(seconds<15||seconds>65||distance<20||distance>240||kt<0.7||kt>16||
    Math.max(a.gs,b.gs)<1.5||kt>Math.max(a.gs,b.gs)+3||!runwayClear(a,b,airport))return null;
  // Both positions must be on the same scene segment, or a uniquely
  // confirmed straight pair of connected edges on the same named taxiway.
  // Never draw across an intersection, curve, parking gap or runway.
  const paths=(geometry?.paths||[]).filter(p=>valid(p.a)&&valid(p.b)&&
      distanceToSegment(a,p.a,p.b)<=14&&distanceToSegment(b,p.a,p.b)<=14);
  if(paths.length>1)return null;
  const segment=paths[0]||continuousStraightTaxi(a,b,geometry);
  if(!segment)return null;
  const bearing=geo.bearing(a,b);
  const trueHeading=Number.isFinite(a.trueHeading)&&Number.isFinite(b.trueHeading);
  const backwards=trueHeading&&geo.angle(a.trueHeading,b.trueHeading)<=30&&
    geo.angle(bearing,a.trueHeading)>=145&&geo.angle(bearing,b.trueHeading)>=145;
  let kind;
  if(backwards){
    if(!segment.parking||kt>5||distance>90||
       !(geometry?.stands||[]).some(s=>valid(s)&&meters(a,s)<=Math.max(25,Math.min(60,(s.radius||0)+15))&&meters(b,s)>meters(a,s)+15))return null;
    kind='pushback';
  } else {
    if(!Number.isFinite(b.track)||geo.angle(bearing,b.track)>40||
       (trueHeading&&geo.angle(a.trueHeading,b.trueHeading)>45))return null;
    kind='taxi';
  }
  const speed=Math.max(2,Math.min(kind==='pushback'?4:12,kt));
  return {kind,from:{lat:a.lat,lon:a.lon},to:{lat:b.lat,lon:b.lon},kt:speed,distance,
    // At most the next sample interval. The route is not extended if updates disappear.
    durationMs:Math.min(40000,Math.max(12000,distance/(speed*0.514444)*1000+8000))};
}
function withinMotion(p,m){
  const q=project(p,m.from,m.to);
  return !!q&&q.cross<=20&&q.along>=-15&&q.along<=q.length+12;
}
function motionProgress(p,m){
  const q=project(p,m.from,m.to);
  return q&&withinMotion(p,m)?q.along:null;
}
module.exports={observedMove,withinMotion,motionProgress,distanceToSegment,runwayClear};
