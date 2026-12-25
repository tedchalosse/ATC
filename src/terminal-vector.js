'use strict';
// A single simulation-only outer-terminal aircraft, backed by consecutive measured
// ADS-B positions. Never infers a flight plan, turn, runway, approach or landing.
const geo=require('./geo'),RW=require('./runways');
const {separated}=require('./cruise-traffic');
const {samplePoint}=require('./terminal-observation');
const {Diagnostics,positionState}=require('./traffic-diagnostics');
const finite=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
const position=a=>finite(a?.lat,-90,90)&&finite(a?.lon,-180,180);
const MAX_AGE=5000, HORIZON=24, DEADLINE=20, LIVE_MS=5000, ACQUIRE=8000;
function measured(a,airport,snapshot,now,onReject=()=>{}){
  const fail=reason=>{onReject(reason);return null;};
  const p=samplePoint(a,airport,snapshot,now),rate=a?.geom_rate??a?.baro_rate;
  if(!p)return fail('vectorData');
  if(now-p.at>MAX_AGE)return fail('vectorAge');
  if(!finite(p.gs,145,215))return fail('vectorSpeed');
  if(!finite(p.alt-airport.alt,3500,10000)||!finite(p.alt,2500,22000))return fail('vectorAlt');
  if(!finite(rate,-1500,1500))return fail('vectorVertical');
  if(!/^[A-Z0-9]{2,4}$/.test(p.type))return fail('vectorType');
  return {...p,rate,airline:p.callsign.slice(0,3)};
}
function coherent(prev,p){
  if(!prev||prev.hex!==p.hex||prev.callsign!==p.callsign||prev.type!==p.type)return null;
  const dt=(p.at-prev.at)/1000;if(!finite(dt,8,22))return null;
  const nm=geo.nm(prev,p),expected=(prev.gs+p.gs)*dt/7200,bearing=geo.bearing(prev,p),rate=(p.alt-prev.alt)*60/dt;
  if(!finite(nm,Math.max(.15,expected*.65),expected*1.35)||geo.angle(bearing,prev.track)>12||geo.angle(bearing,p.track)>12||
      geo.angle(prev.track,p.track)>10||Math.abs(prev.gs-p.gs)>20||!finite(rate,-1500,1500)||
      Math.abs(rate-p.rate)>500||Math.abs(rate-prev.rate)>600)return null;
  return {...p,rate};
}
function protectedPoint(p,airport){
  if(!position(p)||!finite(p.alt-airport.alt,3500,10500)||!finite(p.alt,2500,22000)||
      !finite(geo.nm(p,airport),8,29))return true;
  const ends=RW.ends(airport.runways);
  if(!ends.length||ends.some(e=>!position(e.threshold)||!finite(e.hdg,0,360)))return true;
  // Protect all physical runway axes including closed/opposite runways.
  return ends.some(e=>{
    const g=RW.project(e,p),n=-g.along/geo.M_PER_NM;
    return n>=-3&&n<=12&&Math.abs(g.cross)<=1.6*geo.M_PER_NM;
  });
}
function segment(p,airport){
  const points=[];
  for(let sec=0;sec<=HORIZON;sec+=2){
    const q={...geo.dest(p,p.track,p.gs*sec/3600),alt:p.alt+p.rate*sec/60,track:p.track,gs:p.gs};
    if(protectedPoint(q,airport))return null;points.push(q);
  }
  const route=[points[5],points.at(-1)].map(q=>({lat:q.lat,lon:q.lon,alt:q.alt,kt:Math.round(p.gs)}));
  return {p,points,route,length:p.gs*HORIZON/3600,until:p.at+DEADLINE*1000};
}
function safe(own,contacts,path,unitId=null){
  if(!position(own)||!finite(own.alt,-1000,60000)||typeof own.onGround!=='boolean')return false;
  const points=path.points;
  if(points.some(p=>geo.nm(own,p)<6)||(!own.onGround&&!separated(own,path.p,4)))return false;
  for(const a of contacts||[]){
    if(a?.objectId===unitId&&unitId!=null)continue;
    if(a?.callsign===path.p.callsign)return false;
    if(!position(a)||!finite(a.alt,-1000,60000)||typeof a.onGround!=='boolean')return false;
    if(a.onGround)continue;
    if(points.some(p=>Math.abs(p.alt-a.alt)<1800&&geo.nm(a,p)<5))return false;
    if(Math.abs(a.alt-path.p.alt)<1800&&!separated(a,path.p,4))return false;
  }
  return true;
}
function onSegment(a,path,airport){
  if(!position(a)||a.onGround!==false||!finite(a.alt,1800,24500)||!finite(a.gs,100,280)||
     protectedPoint(a,airport))return false;
  const track=a.track??a.hdg;if(!finite(track,0,360)||geo.angle(track,path.p.track)>25)return false;
  const d=geo.nm(path.p,a),angle=(geo.bearing(path.p,a)-path.p.track)*Math.PI/180;
  const along=d*Math.cos(angle),cross=Math.abs(d*Math.sin(angle));
  if(!finite(along,-.2,path.length+.15)||cross>.28||Math.abs(a.gs-path.p.gs)>45)return false;
  return Math.abs(a.alt-(path.p.alt+path.p.rate*(Math.max(0,along)/path.p.gs)*60))<=550;
}
class TerminalVectorTraffic {
  constructor({sim,model,clock=Date.now,log=()=>{},timer=setTimeout,cancel=clearTimeout}){
    Object.assign(this,{sim,model,clock,log,timer,cancel});this.units=new Map();this.diag=new Diagnostics();this.tracks=new Map();this.session=null;this.lastSnapshot=-Infinity;this.stats=null;this.generation=0;
  }
  count(){return this.units.size;}
  protection(now=this.clock()){
    return [...this.units.values()].map(u=>this.telemetry(u,now)||{...u.p,objectId:u.id,onGround:false});
  }
  claimed(){return new Set(this.units.keys());}
  reset(){
    this.generation++;for(const u of this.units.values())this.cancel(u.timer);this.units.clear();
    this.tracks.clear();this.diag.clear();this.session=null;this.lastSnapshot=-Infinity;this.stats=null;
  }
  async remove(u,reason){
    if(!u||this.units.get(u.p.callsign)!==u||u.removing)return;
    u.retired=true;u.removing=true;this.cancel(u.timer);
    this.diag.record({id:u.p.callsign,callsign:u.p.callsign,source:'adsb-terminal',status:'removed',reason:'Terminal observé : '+reason,at:this.clock()});
    try{
      await this.sim.remove(u.id);if(this.units.get(u.p.callsign)===u)this.units.delete(u.p.callsign);
      this.log('Terminal observé : '+u.p.callsign+' retiré ('+reason+')');
    }catch{this.log('Terminal observé : retrait à réessayer');}
    finally{u.removing=false;}
  }
  arm(u){
    this.cancel(u.timer);
    const remaining=Math.max(0,u.path.until-this.clock());
    u.timer=this.timer(()=>{void this.remove(u,'échéance du segment mesuré');},remaining);
    u.timer?.unref?.();
  }
  async clear(reason='suivi terminal arrêté'){
    this.generation++;this.session=null;this.tracks.clear();this.lastSnapshot=-Infinity;this.stats=null;
    for(const u of this.units.values())await this.remove(u,reason);
  }
  telemetry(u,now){
    const a=this.sim.objects?.().get(u.id);
    return position(a)&&finite(a.at,now-LIVE_MS,now+1000)&&onSegment(a,u.path,u.airport)?a:null;
  }
  check(u,now){
    if(u.retired||!u.ready||now>u.path.until)return null;
    const a=this.telemetry(u,now);if(!a)return null;
    if(a.at>(u.motionAt??-Infinity)){
      if(!u.first)u.first={...a};
      else if(geo.nm(u.first,a)>=.05&&a.at-u.first.at>=1000&&geo.angle(geo.bearing(u.first,a),u.p.track)<=25){
        u.confirmed=true;this.diag.forget(u.p.callsign);
      }
      u.motionAt=a.at;
    }
    return a;
  }
  aircraft(now=this.clock()){
    return [...this.units.values()].flatMap(u=>{const a=this.check(u,now);
      return a&&u.confirmed?[{...a,source:'adsb-terminal',terminalVector:true,objectId:u.id,callsign:u.p.callsign,
        type:u.p.type,to:u.airport.icao,isLat:false,seenAt:a.at,nativeStage:'vector'}]:[];
    });
  }
  diagnostics(user,now=this.clock()){
    const current=[];
    for(const u of this.units.values()){
      if(u.retired)continue;
      const a=this.check(u,now);
      current.push({id:u.p.callsign,callsign:u.p.callsign,source:'adsb-terminal',
        ...(a&&u.confirmed?positionState(a,user,now,u.created,u.motionAt,LIVE_MS):
          {status:'awaiting_telemetry',reason:'Terminal observé : mouvement SimConnect à confirmer',distanceNm:null,at:u.created})});
    }
    return this.diag.view(current,now);
  }
  async sweep({session,airport,own,contacts,blocked,now,cap,isCurrent}){
    if(!session||!isCurrent()||this.session!==session){if(this.session||this.units.size||this.tracks.size)await this.clear('session ou contexte changé');this.session=session&&isCurrent()?session:null;return;}
    for(const u of this.units.values()){
      const a=this.check(u,now),raw=this.sim.objects?.().get(u.id);
      if(u.retired||!cap||blocked.has(u.p.callsign)||u.airport!==airport||now>=u.path.until||
        !safe(own,contacts,u.path,u.id)||raw&&finite(raw.at,now-LIVE_MS,now+1000)&&!onSegment(raw,u.path,airport)||
        (!a||!u.confirmed)&&now-u.commandAt>ACQUIRE)
        await this.remove(u,'séparation, trajectoire, âge ou mouvement non confirmé');
    }
  }
  async observe({sample,airport,session,own,contacts,blocked,strictHex,now,isCurrent,currentUser=()=>own,currentContacts=()=>contacts}){
    const transition=new Set(), candidates=[];
    if(!session||!isCurrent()||this.session!==session||!Array.isArray(sample.radarAircraft)||
      !Number.isFinite(sample.observedAt)||sample.observedAt<=this.lastSnapshot)return {transition,candidates};
    this.lastSnapshot=sample.observedAt;
    const counts=new Map(),callCounts=new Map();
    for(const a of sample.radarAircraft){const h=String(a.hex||'').toLowerCase();counts.set(h,(counts.get(h)||0)+1);callCounts.set(a.flight,(callCounts.get(a.flight)||0)+1);}
    const fresh=new Map(),pairs=new Map();
    this.stats={received:sample.radarAircraft.length,measured:0,paired:0,eligible:0,created:0,confirmed:this.aircraft(now).length,rejected:{}};
    const reject=k=>{if(this.stats)this.stats.rejected[k]=(this.stats.rejected[k]||0)+1;};
    for(const a of sample.radarAircraft){
      const p=measured(a,airport,sample.observedAt,now,reject);
      if(!p)continue;
      if(counts.get(p.hex)!==1||callCounts.get(a.flight)!==1||blocked.has(p.callsign)||(sample.terminalAmbiguousHex||[]).includes(p.hex)){reject('vectorIdentity');continue;}
      fresh.set(p.hex,p);const c=coherent(this.tracks.get(p.hex),p);if(c)pairs.set(p.hex,c);else reject('vectorPair');
    }
    this.tracks=fresh;
    this.stats.measured=fresh.size;this.stats.paired=pairs.size;
    for(const u of this.units.values()){
      if(strictHex.has(u.p.hex)){transition.add(u.p.callsign);await this.remove(u,'finale observée : nouvelle admission distincte au prochain relevé');continue;}
      const p=pairs.get(u.p.hex),path=p&&segment(p,airport),a=this.check(u,now);
      if(!p||!path||!a||!u.confirmed||geo.nm(a,p)>.75||Math.abs(a.alt-p.alt)>650||!safe(currentUser(),currentContacts(),path,u.id)){
        await this.remove(u,'nouveau relevé absent, incohérent ou conflit');continue;
      }
      // Never reposition the object. Only refresh the bounded continuation while
      // measured and simulated motion still agree, before the independent deadline.
      try{
        await this.sim.setTerminalWaypoints(u.id,path.route);
        if(u.retired||!isCurrent()||this.clock()>=path.until||!safe(currentUser(),currentContacts(),path,u.id)){await this.remove(u,'contexte ou délai dépassé');continue;}
        u.path=path;u.p=p;u.commandAt=this.clock();u.first=null;u.confirmed=false;this.arm(u);
      }catch{await this.remove(u,'commande de trajectoire refusée');}
    }
    if(!isCurrent()||!this.stats||this.session!==session)return {transition,candidates:[]};
    for(const p of pairs.values()){
      if(strictHex.has(p.hex)||this.units.has(p.callsign)||transition.has(p.callsign))continue;
      const path=segment(p,airport);if(!path){reject('vectorRunway');continue;}
      if(!safe(currentUser(),currentContacts(),path)){reject('vectorSeparation');continue;}
      candidates.push({p,path});this.stats.eligible++;
    }
    return {transition,candidates};
  }
  async admit({candidates,airport,own,contacts,blocked,radiusNm,now,isCurrent,currentUser,currentContacts=()=>contacts,cap}){
    if(!cap||this.units.size||!isCurrent()||!this.stats)return;
    const queue=candidates.slice().sort((a,b)=>geo.nm(own,a.p)-geo.nm(own,b.p));
    for(const {p,path} of queue){
      if(blocked.has(p.callsign)||geo.nm(own,p)>radiusNm||this.clock()-p.at>MAX_AGE||!safe(currentUser(),currentContacts(),path))continue;
      const model=this.model(p);
      if(!model||model.type!==p.type){this.stats.rejected.vectorModel=(this.stats.rejected.vectorModel||0)+1;continue;}
      const generation=this.generation,handle=this.sim.handle;let id,u;
      try{
        // Initial coordinates are the actual measured coordinates, not extrapolated.
        id=await this.sim.createGuidedTerminal(model.title,p);
        if(this.sim.handle!==handle)return; // disconnected old simulator owns the old object
        u={id,p,path,airport,created:this.clock(),commandAt:this.clock(),ready:false,retired:false};
        this.units.set(p.callsign,u);this.arm(u);
        if(generation!==this.generation||!isCurrent()||this.clock()-p.at>12000||!safe(currentUser(),currentContacts(),path)){
          await this.remove(u,'création trop tardive ou contexte changé');return;
        }
        await this.sim.setTerminalWaypoints(id,path.route);
        if(u.retired||generation!==this.generation||!isCurrent()||this.clock()>=path.until||!safe(currentUser(),currentContacts(),path)){
          await this.remove(u,'commande tardive');return;
        }
        u.ready=true;u.commandAt=this.clock();if(this.stats)this.stats.created++;
        this.log('Terminal observé : '+p.callsign+' objet attribué, mouvement en attente');
        return;
      }catch(e){if(u)await this.remove(u,'initialisation refusée');if(this.stats)this.stats.rejected.vectorRefused=(this.stats.rejected.vectorRefused||0)+1;return;}
    }
  }
}
module.exports={TerminalVectorTraffic,measured,coherent,protectedPoint,segment,safe,onSegment,DEADLINE};
