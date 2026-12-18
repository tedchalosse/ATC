'use strict';
// Des avions civils observés donnent un point de départ à l'IA locale.
// Après création, seules les positions effectivement lues dans MSFS sont affichées.
const geo = require('./geo');
const { pressureAlt } = require('./traffic-level');
const LIVE_MS = 8500, ACQUIRE_MS = 30000, GUIDE_MS = 110000, KEEP_MS = 7 * 60000;
const MAX_AI = 4;
const finite = (n,low,high) => Number.isFinite(n) && n >= low && n <= high;
const shortest = (a,b) => Math.abs(((a-b+540)%360)-180);

function separated(user, contact, min=9) {
  const bearing = geo.bearing(user,contact) * Math.PI / 180;
  const d = geo.nm(user,contact);
  if (!Number.isFinite(d) || d < min) return false;
  const angle = (user.track ?? user.hdg) * Math.PI / 180;
  const heading = (contact.track ?? contact.hdg) * Math.PI / 180;
  if (![angle,heading,user.gs,contact.gs].every(Number.isFinite)) return false;
  const dx = Math.sin(bearing)*d, dy = Math.cos(bearing)*d;
  const vx = (Math.sin(heading)*contact.gs-Math.sin(angle)*user.gs)/3600;
  const vy = (Math.cos(heading)*contact.gs-Math.cos(angle)*user.gs)/3600;
  const v2 = vx*vx+vy*vy;
  const t = v2 ? Math.min(180,Math.max(0,-(dx*vx+dy*vy)/v2)) : 0;
  return Math.hypot(dx+vx*t,dy+vy*t)>=min;
}

function admitted(row, snapshotTime, user, time, radius) {
  if (!row || !/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(row.flight || '') ||
      !finite(row.lat,-90,90) || !finite(row.lon,-180,180) ||
      !finite(row.alt_baro,18000,46000) || !finite(row.gs,260,650) ||
      !finite(row.track,0,360) || !finite(row.seen_pos,0,12) ||
      !finite(row.baro_rate ?? row.geom_rate,-500,500) || !finite(snapshotTime,time-28000,time+10000)) return null;
  const age = Math.max(0,(time-snapshotTime)/1000+row.seen_pos);
  if (age>30) return null;
  const pos = geo.dest(row,row.track,row.gs*age/3600);
  const c = {...pos, callsign:row.flight, airline:row.flight.slice(0,3), type:row.t || '',
    alt:finite(row.alt_geom,17500,47000) && Math.abs(row.alt_geom-row.alt_baro)<2000 ? row.alt_geom : row.alt_baro,
    gs:row.gs, track:row.track};
  const dist=geo.nm(user,c);
  if (dist<14 || dist>radius || Math.abs(c.alt-user.alt)>10000 || !separated(user,c)) return null;
  return {...c,dist};
}

// Cap conservé, ordre appliqué aux prochains points, sans déplacer l’avion directement.
function route(contact, altitude) {
  const heading = contact.track ?? contact.hdg;
  return [6,18,38,72].map(n=>({...geo.dest(contact,heading,n),alt:altitude}));
}

class CruiseTraffic {
  constructor({sim,source,model,log=()=>{},announce=()=>{}}) {
    Object.assign(this,{sim,source,model,log,announce});
    this.units=new Map();
    this.tried=new Map();
    this.status='off';
    this.next=0;
    this.epoch=0;
  }
  reset() {
    this.epoch++; this.units.clear(); this.tried.clear();
    this.next=0; this.status='off';
  }
  count() { return this.units.size; }
  claimed() { return new Set(this.units.keys()); }
  live(unit, now) {
    const o=this.sim.objects().get(unit.id);
    return o && finite(o.lat,-90,90) && finite(o.lon,-180,180) && finite(o.alt,14000,50000) &&
      finite(o.gs,120,800) && !o.onGround && finite(o.at,now-LIVE_MS,now+1000) ? o : null;
  }
  aircraft(now=Date.now()) {
    return [...this.units.values()].flatMap(u=>{
      const o=this.live(u,now);
      return o ? [{...o,objectId:u.id,callsign:u.c.callsign,type:u.c.type,isLat:false,seenAt:o.at,source:'adsb',cruise:null,assignedPressureAlt:u.accepted && !u.timedOut ? u.targetPressure : null}] : [];
    });
  }
  rows(now=Date.now()) {
    return this.aircraft(now).map(o=>({id:'live-'+o.callsign,callsign:o.callsign,type:o.type,
      source:'adsb',kind:'ai',lat:false, status:'ADS-B simulé · '+(pressureAlt(o.pressureAlt)!==null && o.pressureAlt>=18000 ? 'FL'+Math.round(o.pressureAlt/100) : Math.round(o.alt)+' ft géom.')}));
  }
  async remove(u, why) {
    try {
      await this.sim.remove(u.id);
      if(this.units.get(u.c.callsign)===u)this.units.delete(u.c.callsign);
      this.log('Croisière ADS-B : '+u.c.callsign+' retiré ('+why+')');
    } catch (e) { this.log('Croisière ADS-B : retrait non confirmé ('+e.message+')'); }
  }
  async clear() {
    this.status='off'; this.epoch++;
    for (const u of this.units.values()) await this.remove(u,'option arrêtée');
  }
  async tick({user,now,maxAi,scheduled=0,blocked=new Set(),enabled,radiusNm,density,allowRadio,isCurrent=()=>true}) {
    const ready=enabled && user?.onGround===false && finite(user.alt,18000,50000) && user.gs>=220 &&
      finite(user.at,now-9000,now+1000) && finite(user.simTime,now-900000,now+900000);
    const cap=Math.max(0,Math.min(MAX_AI,Math.ceil(MAX_AI*density/100),maxAi-scheduled));
    const radius=Math.min(60,radiusNm);
    const epoch=this.epoch;
    for(const [cs,u] of this.units){
      const o=this.live(u,now);
      const far=o && user && geo.nm(user,o)>radius*1.35;
      if(!ready || this.units.size>cap || blocked.has(cs) || far || now-u.created>KEEP_MS ||
        (!o && now-(u.lastSeen||u.created)>ACQUIRE_MS) || (o && !separated(user,o,6))) {
        await this.remove(u,'hors secteur ou trajectoire non confirmée'); continue;
      }
      if(!o)continue;
      if(!u.lastSeen)this.log('Croisière ADS-B : '+cs+' confirmé dans MSFS');
      u.lastSeen=now;
      if(u.target){
        const baro=pressureAlt(o.pressureAlt);
        const reached=u.targetPressure!=null
          ? baro!=null && Math.abs(baro-u.targetPressure)<=350
          : Math.abs(o.alt-u.target)<=350;
        if(!u.confirmed && u.accepted && reached && Math.abs(o.alt-u.base)>=650){
          u.confirmed=true;this.log('Croisière ADS-B : '+cs+(u.targetPressure!=null
            ? ' niveau confirmé FL'+Math.round(baro/100)
            : ' altitude géométrique confirmée '+Math.round(o.alt)+' ft'));
        } else if(!u.confirmed && !u.timedOut && now-u.commanded>GUIDE_MS){
          u.timedOut=true;this.log('Croisière ADS-B : '+cs+' niveau non confirmé par MSFS');
        }
        continue;
      }
      const hdg=o.track ?? o.hdg;
      if(now-u.created<25000 || !allowRadio || !finite(hdg,0,360) || shortest(hdg,u.c.track)>35 ||
        geo.nm(user,o)<20 || Math.abs(o.alt-u.c.alt)>900)continue;
      const baro=pressureAlt(o.pressureAlt);
      const reported=baro!=null && Math.abs(baro-o.alt)<=2500 && baro>=18000 ? baro : null;
      const base = Math.round((reported ?? o.alt)/1000)*1000;
      const assigned=base+(o.alt>=user.alt ? 1000 : -1000);
      if(reported!=null && !finite(assigned,19000,45000))continue;
      const target=assigned+(reported==null?0:o.alt-reported);
      if(!finite(target,19000,45000))continue;
      u.target=target;u.base=o.alt;u.commanded=now;u.targetPressure=reported!=null?assigned:null;
      try{
        await this.sim.setCruiseWaypoints(u.id,route(o,target));
        if(epoch===this.epoch && this.units.get(cs)===u && isCurrent()){
          u.accepted=true;
          this.log('Croisière ADS-B : '+cs+' route envoyée vers '+(reported==null?Math.round(target)+' ft géom.':'FL'+Math.round(assigned/100)));
          if(reported!=null)this.announce(u.c.callsign,assigned,reported);
        }
      } catch(e) { u.timedOut=true;this.log('Croisière ADS-B : commande refusée ('+e.message+')'); }
    }
    if(!ready) { this.status=enabled?'waiting':'off';return; }
    if (this.units.size>=cap || !isCurrent()) { if (!cap) this.status='cap'; return; }
    if (now<this.next) return;
    this.next=now+120000;
    this.status='search';
    const sample=await this.source.sampleCruise(user,radius);
    if(epoch!==this.epoch || !isCurrent()) return;
    this.status=sample.status;
    if(sample.status!=='ok') {
      if(sample.status==='cooldown')this.next=now+15000;
      else this.log('Croisière ADS-B : '+sample.status);
      return;
    }
    for (const [cs, until] of this.tried) if(until<=now)this.tried.delete(cs);
    const sorted=sample.aircraft.map(a=>admitted(a,sample.observedAt,user,now,radius)).filter(Boolean)
      .sort((a,b)=>a.dist-b.dist);
    this.log('Croisière ADS-B : '+sorted.length+' contact(s) compatible(s) avant sélection');
    let attempts=0, creations=0;
    for(const c of sorted){
      if(epoch!==this.epoch || !isCurrent() || this.units.size>=cap || attempts>=4 || creations>=2)break;
      if(blocked.has(c.callsign)||this.units.has(c.callsign)||this.tried.has(c.callsign))continue;
      attempts++;
      const model=this.model(c);
      if(!model){this.tried.set(c.callsign,now+10*60000);this.log('Croisière ADS-B : '+c.callsign+' sans modèle disponible');continue;}
      let id;
      try {
        id=await this.sim.createGuidedCruise(model.title,c);
        if(epoch!==this.epoch || !isCurrent()){await this.sim.remove(id);break;}
        await this.sim.setCruiseWaypoints(id,route(c,c.alt));
        if(epoch!==this.epoch || !isCurrent()){await this.sim.remove(id);break;}
        this.units.set(c.callsign,{id,c,created:now});
        creations++;
        this.log('Croisière ADS-B : '+c.callsign+' créé, télémétrie en attente');
      } catch(e) {
        if(id!=null) {
          const u={id,c,created:now-KEEP_MS};
          this.units.set(c.callsign,u);await this.remove(u,'initialisation refusée');
        }
        this.tried.set(c.callsign,now+8*60000);
        this.log('Croisière ADS-B : '+c.callsign+' non injecté ('+e.message+')');
      }
    }
  }
}
module.exports={CruiseTraffic, admitted, route, separated};
