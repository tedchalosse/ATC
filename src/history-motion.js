'use strict';
// MSFS simulation only. This is a generated apron movement for an actual
// historical identity, not an observed present-day position or ATC clearance.
// Never use a runway edge. Only a single unique linked parking exit and a
// unique named forward taxi edge may be used. No takeoff or arrival claim.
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
function makeMove(from,to,heading,airport,parking){
 if(!valid(from)||!valid(to)||!Number.isFinite(heading)||!runwayClear(from,to,airport))return null;
 const distance=m(from,to),offset=geo.angle(geo.bearing(from,to),heading);
 const reverse=parking&&offset>=145&&distance<=90;
 if(distance<18||distance>(reverse?90:240)||!reverse&&offset>(parking?45:100))return null;
 const kt=reverse?3:offset>45?4:6;
 return {kind:reverse?'pushback':'taxi',from,to,distance,kt,durationMs:Math.min(110000,Math.max(20000,distance/(kt*.514444)*1000+16000))};
}
function exitMove(stand,position,geometry,airport){
 if(!valid(stand)||!valid(position)||position.gs>2||m(stand,position)>10||!Number.isFinite(position.hdg)||geo.angle(stand.hdg,position.hdg)>25)return null;
 const e=uniqueEdge(stand,geometry,p=>p.parking===true);
 return e?makeMove(e.from,e.to,position.hdg,airport,true):null;
}
function taxiMove(position,previous,geometry,airport){
 if(!valid(position)||m(position,previous.to)>8||position.gs>2||!Number.isFinite(position.hdg))return null;
 const e=uniqueEdge(previous.to,geometry,p=>!p.parking&&/^[A-Z][A-Z0-9]{0,5}$/i.test(p.name||'')&&
 [p.a,p.b].some(q=>valid(q)&&m(q,previous.from)>15&&m(q,previous.to)>15));
 // Never roll back through the stand after a reverse manoeuvre.
 if(!e||distanceToSegment(previous.from,e.from,e.to)<25)return null;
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
function update(move,p,now){
 if(!p||!valid(p)||p.onGround!==true||!Number.isFinite(p.gs)||p.gs>15||!Number.isFinite(p.at)||now-p.at>10000||p.at>now+1000)return 'lost';
 if(now>move.deadline||!withinMotion(p,move))return 'lost';
 const progress=motionProgress(p,move);
 if(progress>8&&p.gs>.5)move.verified=true;
 if(move.verified&&progress>=move.distance-8&&p.gs<=2)return 'done';
 if(!move.verified&&now-move.started>20000)return 'lost';
 return move.verified?'moving':'pending';
}
module.exports={exitMove,taxiMove,clear,update};
