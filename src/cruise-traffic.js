'use strict';
// Des avions civils observés donnent un point de départ à l'IA locale.
// Après création, seules les positions effectivement lues dans MSFS sont affichées.
const geo = require('./geo');
const { pressureAlt } = require('./traffic-level');
const LIVE_MS = 8500, ACQUIRE_MS = 30000, GUIDE_MS = 110000, KEEP_MS = 7 * 60000, MAX_KEEP_MS = 18 * 60000, REACQUIRE_MS = 180000;
const MAX_AI = 12;
const MAX_CREATE_PER_SAMPLE = 3, MAX_ATTEMPTS_PER_SAMPLE = 6;
const SAMPLE_GAP_MS = 12000, STABLE_MS = 8000, DIAG_MS = 15*60000;
const TARGET_BAND = 140, SAMPLE_DELTA = 35, TOTAL_DELTA = 150;
const VERTICAL_REASON = {
  awaiting:'commande envoyée, mouvement non vérifié', moving:'tendance vers la cible vérifiée',
  stabilized:'altitude stabilisée à la cible', timeout:'délai dépassé sans stabilisation',
  wrong_direction:'mouvement confirmé à l’opposé de la cible', wrong_target:'stabilisation hors de la cible',
  lost:'télémétrie perdue avant confirmation', refused:'commande verticale refusée'
};
const TERMINAL_VERTICAL = new Set(['stabilized','timeout','wrong_direction','wrong_target','lost','refused']);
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

function admitted(row, snapshotTime, user, time, radius, onReject=()=>{}) {
  const reject=why=>{onReject(why);return null;};
  if(!row||!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(row.flight||''))return reject('identite');
  if(!finite(row.lat,-90,90)||!finite(row.lon,-180,180)||!finite(row.track,0,360))return reject('position');
  if(!finite(row.alt_baro,18000,46000)||!finite(row.gs,230,650))return reject('niveauVitesse');
  if(!finite(row.seen_pos,0,12)||!finite(snapshotTime,time-28000,time+10000))return reject('ancien');
  if(!finite(row.baro_rate??row.geom_rate,-500,500))return reject('vertical');
  const age = Math.max(0,(time-snapshotTime)/1000+row.seen_pos);
  if (age>30) return reject('ancien');
  const pos = geo.dest(row,row.track,row.gs*age/3600);
  const c = {...pos, callsign:row.flight, hex:/^[0-9a-f]{6}$/i.test(row.hex||'')?row.hex.toLowerCase():null, airline:row.flight.slice(0,3), type:row.t || '',
    alt:finite(row.alt_geom,17500,47000) && Math.abs(row.alt_geom-row.alt_baro)<2000 ? row.alt_geom : row.alt_baro,
    gs:row.gs, track:row.track};
  const dist=geo.nm(user,c);
  if(dist<12||dist>radius)return reject('rayon');
  if(Math.abs(c.alt-user.alt)>14000)return reject('niveauRelatif');
  if(!separated(user,c))return reject('separation');
  return {...c,dist};
}

// Cap conservé, ordre appliqué aux prochains points, sans déplacer l’avion directement.
function route(contact, altitude) {
  const heading = contact.track ?? contact.hdg;
  return [6,18,38,72].map(n=>({...geo.dest(contact,heading,n),alt:altitude}));
}

class CruiseTraffic {
  constructor({sim,source,model,log=()=>{},announce=()=>{},readback=()=>{}}) {
    Object.assign(this,{sim,source,model,log,announce,readback});
    this.units=new Map();
    this.diagnosticRows=new Map();
    this.tried=new Map();
    this.status='off';
    this.next=0;
    this.epoch=0;
    this.sampleSummary=null;
  }
  reset() {
    this.epoch++; this.units.clear(); this.tried.clear(); this.diagnosticRows.clear();
    this.next=0; this.status='off';this.sampleSummary=null;
  }
  count() { return this.units.size; }
  claimed() { return new Set(this.units.keys()); }
  live(unit, now) {
    const o=this.sim.objects().get(unit.id);
    return o && finite(o.lat,-90,90) && finite(o.lon,-180,180) && finite(o.alt,14000,50000) &&
      finite(o.gs,120,800) && !o.onGround && finite(o.at,now-LIVE_MS,now+1000) ? o : null;
  }
  remember(c,status,reason,at,v) {
    this.diagnosticRows.delete(c.callsign);
    for(const [key,row] of this.diagnosticRows) if(at-row.at>DIAG_MS)this.diagnosticRows.delete(key);
    this.diagnosticRows.set(c.callsign,{c,at,status,reason,v});
    while(this.diagnosticRows.size>100)this.diagnosticRows.delete(this.diagnosticRows.keys().next().value);
  }
  diagnostics(user,now=Date.now()) {
    const rows=[...this.diagnosticRows.values()].filter(r=>now-r.at<=DIAG_MS);
    return rows.map(({c,status,reason,at,v})=>{
      const u=this.units.get(c.callsign), pos=u && this.live(u,now);
      if(u && pos){status='confirmed'; reason='télémétrie MSFS confirmée'; at=pos.at;}
      else if(u && u.lastSeen){status='stale'; reason='dernière télémétrie périmée';}
      const distanceNm=user&&[user.lat,user.lon].every(Number.isFinite) ? Math.round(geo.nm(user,pos||c)*10)/10 : null;
      const vert=u?.vertical||v;
      return {callsign:c.callsign,source:'adsb-cruise',status,reason,distanceNm,at,...(vert ? {
        targetFl:vert.pressure ? Math.round(vert.target/100) : null,
        verticalStatus:vert.status,verticalReason:VERTICAL_REASON[vert.status]
      } : {})};
    });
  }
  verticalState(u,status) {
    const v=u.vertical;
    if(v.status===status)return;
    v.status=status;
    this.log('Croisière ADS-B : '+u.c.callsign+' '+(status==='stabilized' ?
      (v.pressure ? 'niveau confirmé FL'+Math.round(v.target/100) : 'altitude géométrique confirmée '+Math.round(v.target)+' ft') :
      (v.pressure ? 'FL'+Math.round(v.target/100)+' · ' : '')+VERTICAL_REASON[status]));
  }
  observeVertical(u,o,now,allowRadio) {
    const v=u.vertical;
    if(!v?.accepted || TERMINAL_VERTICAL.has(v.status))return;
    if(now-v.commanded>=GUIDE_MS){
      this.verticalState(u,'timeout');
      return;
    }
    const baro=o ? pressureAlt(o.pressureAlt) : null;
    const value=o && v.pressure && baro!==null && Math.abs(baro-o.alt)<=2500 && baro>=18000 ? baro :
      (o && !v.pressure ? o.alt : null);
    if(value===null || !o) {
      // Ne pas relier deux échantillons par-dessus une absence de mesure.
      v.previous=null; v.toward=0; v.away=0; v.stable=null;
      return;
    }
    if(o.at<=v.commanded || o.at<=(v.lastAt??v.commanded))return;
    v.lastAt=o.at;
    const prior=v.previous;
    v.previous={at:o.at,value};
    if(!prior || o.at-prior.at>SAMPLE_GAP_MS){
      v.toward=0; v.away=0; v.stable=null;
      return;
    }
    const elapsed=o.at-prior.at, delta=value-prior.value;
    const d=Math.sign(v.target-v.initial);
    const progressed=(value-v.initial)*d, remaining=(v.target-value)*d;
    const freshLevel=o.levelState?.at===o.at ? o.levelState : null;
    const opposite=freshLevel?.motion===(d>0?'descend':'climb');
    const onCourse=(Math.abs(v.target-value) < Math.abs(v.target-prior.value)) && delta*d>=SAMPLE_DELTA &&
      Math.abs(delta)*60000/elapsed<=10000 && !opposite;
    v.toward=onCourse?v.toward+1:0;
    v.away=delta*d<=-SAMPLE_DELTA && progressed<=-SAMPLE_DELTA?v.away+1:0;
    if(v.away>=2 && progressed<=-TOTAL_DELTA){
      this.verticalState(u,'wrong_direction');
      return;
    }
    if(v.toward>=2 && progressed>=TOTAL_DELTA && remaining>=-TARGET_BAND){
      this.verticalState(u,'moving');
      if(v.pressure && !v.radioTried && v.radioContext!==false && allowRadio){
        v.radioTried=true;
        this.readback(u.c.callsign,v.target,v.initial,v.radioContext);
      }
    }
    const slow=Math.abs(delta)*60000/elapsed<=220 &&
      freshLevel?.motion!=='climb' && freshLevel?.motion!=='descend';
    const inBand=Math.abs(v.target-value)<=TARGET_BAND && Math.abs(v.target-prior.value)<=TARGET_BAND;
    const leftOfTarget=Math.abs(v.target-value)>TARGET_BAND && Math.abs(v.target-prior.value)>TARGET_BAND &&
      (v.target-value)*(v.target-prior.value)>0;
    const stableKind=slow && inBand && v.status==='moving'?'target':slow && progressed>=300 && leftOfTarget?'wrong':null;
    if(stableKind && v.stable?.kind===stableKind) v.stable.samples++;
    else v.stable=stableKind?{kind:stableKind,since:prior.at,samples:2}:null;
    if(v.stable && v.stable.samples>=3 && o.at-v.stable.since>=STABLE_MS)
      this.verticalState(u,v.stable.kind==='target'?'stabilized':'wrong_target');
  }
  aircraft(now=Date.now()) {
    return [...this.units.values()].flatMap(u=>{
      const o=this.live(u,now);
      return o ? [{...o,objectId:u.id,callsign:u.c.callsign,type:u.c.type,isLat:false,seenAt:o.at,source:'adsb',cruise:null,assignedPressureAlt:u.vertical?.pressure && ['moving','stabilized'].includes(u.vertical.status) ? u.vertical.target : null, verticalState:u.vertical?.status || null}] : [];
    });
  }
  rows(now=Date.now()) {
    return this.aircraft(now).map(o=>({id:'live-'+o.callsign,callsign:o.callsign,type:o.type,
      source:'adsb',kind:'ai',lat:false, status:'Issu d’ADS-B · '+(pressureAlt(o.pressureAlt)!==null && o.pressureAlt>=18000 ? 'FL'+Math.round(o.pressureAlt/100) : Math.round(o.alt)+' ft géom.')}));
  }
  async remove(u, why, now=Date.now(), diagnosticStatus='removed') {
    try {
      await this.sim.remove(u.id);
      if(this.units.get(u.c.callsign)===u)this.units.delete(u.c.callsign);
      if(why!=='option arrêtée')this.tried.set(u.c.callsign,Math.max(this.tried.get(u.c.callsign)||0,now+REACQUIRE_MS));
      if(u.vertical && !TERMINAL_VERTICAL.has(u.vertical.status))this.verticalState(u,'lost');
      this.remember(u.c,diagnosticStatus,why,now,u.vertical);
      this.log('Croisière ADS-B : '+u.c.callsign+' retiré ('+why+')');
    } catch (e) { this.log('Croisière ADS-B : retrait non confirmé ('+e.message+')'); }
  }
  async clear() {
    this.status='off'; this.epoch++;
    for (const u of this.units.values()) await this.remove(u,'option arrêtée');
  }
  async tick({user,now,maxAi,scheduled=0,blocked=new Set(),enabled,radiusNm,density,allowRadio,isCurrent=()=>true}) {
    const airborne=user?.onGround===false&&finite(user.alt,9000,50000)&&user.gs>=170;
    const frame=finite(user?.at,now-9000,now+1000),clockOk=finite(user?.simTime,now-900000,now+900000);
    const ready=enabled&&airborne&&frame&&clockOk;
    const cap=Math.max(0,Math.min(MAX_AI,Math.ceil(MAX_AI*density/100),maxAi-scheduled));
    if(this.sampleSummary)this.sampleSummary.capacity=cap;
    const radius=Math.min(60,radiusNm);
    const epoch=this.epoch;
    const entries=[...this.units];
    if(this.units.size>cap&&user)entries.sort(([,a],[,b])=>{
      const gap=u=>{const p=this.live(u,now);return p?geo.nm(user,p):Infinity;};
      return (gap(b)-gap(a))||a.created-b.created;
    });
    for(const [cs,u] of entries){
      const o=this.live(u,now);
      const far=o && user && geo.nm(user,o)>radius*1.35;
      const lost=!o && now-(u.lastSeen||u.created)>ACQUIRE_MS;
      const expired=now-u.created>MAX_KEEP_MS||now-(u.lastMatch||u.created)>KEEP_MS;
      if(!ready || this.units.size>cap || blocked.has(cs) || far || expired ||
        lost || (o && !separated(user,o,6))) {
        await this.remove(u,lost?(u.lastSeen?'dernière position MSFS périmée':'aucune position MSFS reçue après création'):
          expired?'contrôle ADS-B trop ancien ou durée maximale atteinte':'hors secteur ou trajectoire non confirmée',now,lost?(u.lastSeen?'stale':'no_telemetry'):'removed'); continue;
      }
      if(u.vertical){
        this.observeVertical(u,o,now,allowRadio && isCurrent());
        if(o)u.lastSeen=o.at;
        continue;
      }
      if(!o)continue;
      if(!u.lastSeen){
        this.log('Croisière ADS-B : '+cs+' confirmé dans MSFS');
        this.remember(u.c,'confirmed','télémétrie MSFS confirmée',o.at);
      }
      u.lastSeen=o.at;
      const hdg=o.track ?? o.hdg;
      if(user.alt<18000 || Math.abs(o.alt-user.alt)>10000 || now-u.created<25000 || !allowRadio || !finite(hdg,0,360) || shortest(hdg,u.c.track)>35 ||
        geo.nm(user,o)<20 || Math.abs(o.alt-u.c.alt)>900)continue;
      const baro=pressureAlt(o.pressureAlt);
      const reported=baro!=null && Math.abs(baro-o.alt)<=2500 && baro>=18000 ? baro : null;
      const base = Math.round((reported ?? o.alt)/1000)*1000;
      const assigned=base+(o.alt>=user.alt ? 1000 : -1000);
      if(reported!=null && !finite(assigned,19000,45000))continue;
      const target=assigned+(reported==null?0:o.alt-reported);
      if(!finite(target,19000,45000))continue;
      u.vertical={target:reported==null?target:assigned,initial:reported??o.alt,pressure:reported!=null,commanded:now,
        previous:{at:o.at,value:reported??o.alt},toward:0,away:0,stable:null,status:'awaiting',accepted:false};
      const v=u.vertical;
      try{
        await this.sim.setCruiseWaypoints(u.id,route(o,target));
        if(epoch===this.epoch && this.units.get(cs)===u && isCurrent()){
          v.accepted=true;
          this.log('Croisière ADS-B : '+cs+' route envoyée vers '+(reported==null?Math.round(target)+' ft géom.':'FL'+Math.round(assigned/100)));
          if(reported!=null)v.radioContext=this.announce(u.c.callsign,assigned,reported);
        }
      } catch(e) { this.verticalState(u,'refused'); this.log('Croisière ADS-B : commande refusée ('+e.message+')'); }
    }
    if(!ready) { this.status=!enabled?'off':!frame?'telemetry':!clockOk?'clock':!airborne?'waiting':'off';this.sampleSummary=null;return; }
    if (!cap || !isCurrent()) { if (!cap) this.status='cap'; return; }
    if (now<this.next) return;
    this.next=now+120000;
    this.status='search';
    const sample=await this.source.sampleCruise(user,radius);
    if(epoch!==this.epoch || !isCurrent()) return;
    this.status=sample.status;
    if(sample.status!=='ok') {
      if(sample.status!=='cooldown')this.sampleSummary=null;
      if(sample.status==='cooldown')this.next=now+15000;
      else this.log('Croisière ADS-B : '+sample.status);
      return;
    }
    for (const [cs, until] of this.tried) if(until<=now)this.tried.delete(cs);
    const rejected={};
    const sorted=sample.aircraft.map(a=>admitted(a,sample.observedAt,user,now,radius,why=>{rejected[why]=(rejected[why]||0)+1;})).filter(Boolean)
      .sort((a,b)=>a.dist-b.dist);
    let reconciled=0;
    for(const c of sorted){
      const u=this.units.get(c.callsign),p=u&&this.live(u,now);
      // A fresh match extends an existing object's life, not a position jump.
      if(c.hex&&u?.c.hex===c.hex&&p&&geo.nm(p,c)<=8&&Math.abs(p.alt-c.alt)<=2500&&
         finite(p.track??p.hdg,0,360)&&shortest(p.track??p.hdg,c.track)<30){
        u.lastMatch=now;reconciled++;
      }
    }
    const funnel={existing:0,cap:0,perPass:0,context:0,identity:0,cooldown:0,model:0,created:0,refused:0};
    this.sampleSummary={received:sample.aircraft.length,eligible:sorted.length,reconciled,capacity:cap,rejected,admission:funnel,at:now,observedAt:sample.observedAt};
    if(!sorted.length)this.status='no-match';
    else if(this.units.size>=cap)this.status='cap';
    this.log('Croisière ADS-B : '+sorted.length+' contact(s) compatible(s) sur '+sample.aircraft.length+', '+reconciled+' recoupé(s) avec MSFS');
    let attempts=0, creations=0;
    for(const [index,c] of sorted.entries()){
      if(epoch!==this.epoch||!isCurrent()){funnel.context=sorted.length-index;break;}
      if(this.units.size>=cap){funnel.cap=sorted.length-index;break;}
      if(attempts>=MAX_ATTEMPTS_PER_SAMPLE||creations>=MAX_CREATE_PER_SAMPLE){funnel.perPass=sorted.length-index;break;}
      if(blocked.has(c.callsign)){funnel.identity++;continue;}
      if(this.units.has(c.callsign)){funnel.existing++;continue;}
      if(this.tried.has(c.callsign)){funnel.cooldown++;continue;}
      attempts++;
      this.remember(c,'detected','observation ADS-B compatible',now);
      const model=this.model(c);
      if(!model){funnel.model++;this.tried.set(c.callsign,now+10*60000);this.remember(c,'missing_model','aucun modèle disponible',now);this.log('Croisière ADS-B : '+c.callsign+' sans modèle disponible');continue;}
      let id;
      try {
        id=await this.sim.createGuidedCruise(model.title,c);
        if(epoch!==this.epoch || !isCurrent()){await this.sim.remove(id);break;}
        await this.sim.setCruiseWaypoints(id,route(c,c.alt));
        if(epoch!==this.epoch || !isCurrent()){await this.sim.remove(id);break;}
        this.units.set(c.callsign,{id,c,created:now});
        creations++;funnel.created++;
        this.remember(c,'awaiting_telemetry','objet créé, télémétrie en attente',now);
        this.log('Croisière ADS-B : '+c.callsign+' créé, télémétrie en attente');
      } catch(e) {
        funnel.refused++;
        if(id!=null) {
          const u={id,c,created:now-KEEP_MS};
          this.units.set(c.callsign,u);await this.remove(u,'initialisation refusée',now);
        }
        this.remember(c,'refused','initialisation refusée par MSFS',now);
        this.tried.set(c.callsign,now+8*60000);
        this.log('Croisière ADS-B : '+c.callsign+' non injecté ('+e.message+')');
      }
    }
  }
}
module.exports={CruiseTraffic, admitted, route, separated};
