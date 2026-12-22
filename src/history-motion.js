'use strict';
// MSFS simulation only. This is a generated apron movement for an actual
// historical identity, not an observed present-day position or ATC clearance.
// Never use a runway edge. Only a single unique linked parking exit and a
// forward taxi edge selected by connected scene route may be used. No takeoff or arrival claim.
const geo=require('./geo');
const {runwayClear,distanceToSegment,withinMotion,motionProgress}=require('./ground-motion');
const m=(a,b)=>geo.nm(a,b)*1852;
const valid=p=>Number.isFinite(p?.lat)&&Number.isFinite(p?.lon)&&Math.abs(p.lat)<=90&&Math.abs(p.lon)<=180;
function uniqueEdge(start,geometry,filter){
 const paths=(geometry?.paths||[]).flatMap(e=>{
  if(!valid(e.a)||!valid(e.b)||!filter(e))return [];
  const a=m(start,e.a)<=2,b=m(start,e.b)<=2;
  if(a===b)return [];
  return [{...e,from:a?e.a:e.b,to:a?e.b:e.a}];
 });
 return paths.length===1?paths[0]:null;
}
function makeMove(from,to,heading,airport,parking,routed=false){
 if(!valid(from)||!valid(to)||!Number.isFinite(heading)||!runwayClear(from,to,airport))return null;
 const distance=m(from,to),offset=geo.angle(geo.bearing(from,to),heading);
 const reverse=parking&&offset>=145&&distance<=90;
 if(distance<(routed?10:18)||distance>(reverse?90:240)||!reverse&&offset>(parking?45:100))return null;
 const kt=reverse?3:offset>45?4:6;
 return {kind:reverse?'pushback':'taxi',from,to,distance,kt,durationMs:Math.min(110000,Math.max(20000,distance/(kt*.514444)*1000+16000))};
}
function exitMove(stand,position,geometry,airport){
 if(!valid(stand)||!valid(position)||position.gs>2||m(stand,position)>10||!Number.isFinite(position.hdg)||geo.angle(stand.hdg,position.hdg)>25)return null;
 const e=uniqueEdge(stand,geometry,p=>p.parking===true);
 return e?makeMove(e.from,e.to,position.hdg,airport,true):null;
}
function taxiMove(position,previous,geometry,airport,route=null,stand=previous.from){
 if(!valid(position)||m(position,previous.to)>8||position.gs>2||!Number.isFinite(position.hdg))return null;
 const routeMove=()=>{
  if(!route?.holdingConfirmed||!Array.isArray(route.points)||route.points.length<2)return null;
  const points=route.points,start=points[0];
  if(!valid(start)||m(position,start)>12)return null;
  const next=points[1];if(!valid(next))return null;
  // Match a single actual scene connector, including unnamed taxi/path
  // edges. No unnamed fallback without a confirmed runway route. It may start
  // inside it. Split very long edges instead of drawing a chord.
  const edges=(geometry?.paths||[]).filter(e=>!e.parking&&(e.type===1||e.type===4||e.type==null&&/^[A-Z][A-Z0-9]{0,5}$/i.test(e.name||''))&&valid(e.a)&&valid(e.b)&&distanceToSegment(start,e.a,e.b)<3&&distanceToSegment(next,e.a,e.b)<3);
  if(edges.length!==1||distanceToSegment(stand,start,next)<25)return null;
  const target=m(start,next)>170?geo.along(start,next,170/m(start,next)):next;
  const move=makeMove(start,target,position.hdg,airport,false,true);return move?{...move,routed:true}:null;
 };
 if(route?.holdingConfirmed)return routeMove();
 const e=uniqueEdge(previous.to,geometry,p=>!p.parking&&/^[A-Z][A-Z0-9]{0,5}$/i.test(p.name||'')&&
 [p.a,p.b].some(q=>valid(q)&&m(q,previous.from)>15&&m(q,previous.to)>15));
 // Never roll back through the stand after a reverse manoeuvre.
 if(!e||distanceToSegment(stand,e.from,e.to)<25)return null;
 return makeMove(e.from,e.to,position.hdg,airport,false);
}
function clear(move,own,traffic,now,radius){
 if(!valid(own)||!Number.isFinite(own.at)||now-own.at>4000||own.at>now+1000)return false;
 if(distanceToSegment(own,move.from,move.to)<Math.max(150,radius+95))return false;
 for(const p of traffic){
  if(!valid(p)||p.onGround!==true)continue;
  if(distanceToSegment(p,move.from,move.to)<Math.max(110,radius+75))return false;
 }
 return true;
}
// Sample the candidate segment at <=10m intervals. A 15m margin over
// the 110m stationary separation covers sampling and local projection error.
// Intersections, shared endpoints and parallel nearby paths all conflict.
function conflicts(move,others){
 if(!valid(move?.from)||!valid(move?.to))return true;
 for(const other of others){
  if(!valid(other?.from)||!valid(other?.to))return true;
  const n=Math.max(1,Math.ceil(m(move.from,move.to)/10));
  for(let i=0;i<=n;i++)if(distanceToSegment(geo.along(move.from,move.to,i/n),other.from,other.to)<125)return true;
 }
 return false;
}
// Resume only the remainder of the same previously validated taxi segment.
function remaining(move,p,airport,now){
 if(move?.kind!=='taxi'||!valid(p)||p.onGround!==true||!Number.isFinite(p.at)||now-p.at>4000||p.at>now+1000||!Number.isFinite(p.gs)||p.gs<0||p.gs>12)return null;
 const along=motionProgress(p,move);
 if(!Number.isFinite(along)||distanceToSegment(p,move.from,move.to)>8)return null;
 const start=geo.along(move.from,move.to,Math.max(0,Math.min(1,along/move.distance)));
 if(!runwayClear(start,move.to,airport))return null;
 const distance=m(start,move.to);
 return {...move,from:start,distance,routed:true,durationMs:Math.min(110000,Math.max(20000,distance/(move.kt*.514444)*1000+16000))};
}
function stopPoint(move,p,airport,now){
 const r=remaining(move,p,airport,now);
 if(!r)return null;
 const target=r.distance>6?geo.along(r.from,r.to,6/r.distance):r.to;
 return m(p,target)<=15?target:null;
}
function update(move,p,now){
 if(!p||!valid(p)||p.onGround!==true||!Number.isFinite(p.gs)||p.gs>15||!Number.isFinite(p.at)||now-p.at>10000||p.at>now+1000)return 'lost';
 if(now>move.deadline||!withinMotion(p,move))return 'lost';
 const progress=motionProgress(p,move);
 // The previous endpoint was physically confirmed before the command. A
 // newer observed position well inside the commanded edge also confirms
 // displacement even when MSFS reports stopped by the next sampling tick.
 const shortRouted=move.routed&&move.distance<18;
 if(progress>(shortRouted?Math.max(5,move.distance*.65):15)&&p.at>move.started&&now-move.started>=1000)move.verified=true;
 if(move.verified&&progress>=move.distance-(shortRouted?3:8)&&p.gs<=2)return 'done';
 if(!move.verified&&now-move.started>20000)return 'lost';
 return move.verified?'moving':'pending';
}
module.exports={exitMove,taxiMove,clear,conflicts,remaining,stopPoint,update};
