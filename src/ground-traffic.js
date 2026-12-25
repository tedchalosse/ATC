'use strict';
// Représentation locale, par relevés ADS-B. Sans trajectoire observée, aucun plan de roulage inventé.
const geo = require('./geo');
const RW = require('./runways');
const {parkingRadius}=require('./taxi');
const {Diagnostics,positionState}=require('./traffic-diagnostics');
const {observedMove,withinMotion,motionProgress,distanceToSegment}=require('./ground-motion');
const finite=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
const position=p=>finite(p?.lat,-90,90)&&finite(p?.lon,-180,180);
const CAP=20, MAX_SAMPLE_AGE=65000, CREATE_AGE=28000, PARKED_CREATE_AGE=35000, LIVE_AGE=10000, PARKED_HOLD_AGE=300000;
const meters=(a,b)=>geo.nm(a,b)*geo.M_PER_NM;
function segmentDistance(p,a,b) {
  const d=geo.nm(a,b);
  if(d<1e-8)return meters(p,a);
  const fraction=Math.max(0,Math.min(1,geo.nm(a,p)*Math.cos(geo.angle(geo.bearing(a,p),geo.bearing(a,b))*Math.PI/180)/d));
  return meters(p,geo.along(a,b,fraction));
}
function nearMovement(p,geometry) {
  return (geometry?.stands||[]).some(s=>position(s)&&meters(p,s)<=Math.max(35,Math.min(100,(s.radius||0)+25))) ||
    (geometry?.paths||[]).some(s=>position(s.a)&&position(s.b)&&
      meters(p,s.a)<=meters(s.a,s.b)+65&&segmentDistance(p,s.a,s.b)<=45);
}
// readsb fournit rc en mètres (rayon de confinement, pas une erreur mesurée).
// 186 m (NIC 8) est courant ; on garde le filtre de la scène et une marge locale élargie.
const motionMargin=c=>Math.max(180,(c.rc||0)+150);
// A stationary echo on exactly one real stand can be drawn closer to the
// user, while taxiing traffic keeps the original separation.
const ownMargin=c=>c.parked?Math.max(140,Math.min(280,(c.rc||0)+55)):motionMargin(c);
const occupiedMargin=c=>Math.max(52,(parkingRadius(c.type)||22)+30);
const createAge=c=>c.parked?PARKED_CREATE_AGE:CREATE_AGE;
function confirmedStand(a,geometry){
  if(!position(a)||!finite(a.gs,0,1))return null;
  const stands=(geometry?.stands||[]).filter(s=>position(s)&&finite(s.radius,10,75)&&
    meters(a,s)<=Math.min(25,s.radius));
  return stands.length===1?stands[0]:null;
}
const supportsGroundAirport=a=>/^[A-Z0-9]{4}$/.test(a?.icao||'')&&position(a)&&finite(a.alt,-1500,15000)&&RW.ends(a.runways).length>0;
function groundCandidate(a,observedAt,now,airport,geometry,onReject=()=>{}) {
  const reject=why=>{onReject(why);return null;};
  if(!supportsGroundAirport(airport)||!position(a)||a.alt_baro!=='ground'||
    geo.nm(a,airport)>4.5)return reject('position');
  if(!/^[0-9a-f]{6}$/.test(a.hex||'')||!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(a.flight||'')||
    !/^[A-Z0-9]{2,4}$/.test(a.t||''))return reject('identite');
  if(!finite(a.gs,0,45))return reject('vitesse');
  const stand=confirmedStand(a,geometry);
  if(!finite(a.seen_pos,0,stand?20:12)||!finite(observedAt,now-17000,now+3000))return reject('ancien');
  if(a.rc!=null&&!finite(a.rc,0,250))return reject('precision');
  const seenAt=Math.min(now,observedAt)-a.seen_pos*1000;
  if(now-seenAt>(stand?30000:20000))return reject('ancien');
  const headingSource=finite(a.true_heading,0,360)?'true':finite(a.track,0,360)?'track':stand&&finite(stand.hdg,0,360)?'scene':null;
  const heading=headingSource==='true'?a.true_heading:headingSource==='track'?a.track:headingSource==='scene'?stand.hdg:null;
  if(!finite(heading,0,360))return reject('cap');
  // Pas d'objet immobile artificiel sur une piste occupée ; les arrivées natives restent séparées.
  const ends=RW.ends(airport.runways);
  if(!ends.length||ends.some(e=>{const p=RW.project(e,a);return p.along>=-60&&p.along<=e.lengthM+60&&Math.abs(p.cross)<=e.widthM/2+45;}))return reject('piste');
  // Le relevé doit correspondre à un poste ou une voie de la scène, sans déplacer le point ADS-B.
  if(!nearMovement(a,geometry))return reject('scene');
  return {lat:a.lat,lon:a.lon,alt:airport.alt,airport:airport.icao,track:heading,hex:a.hex,callsign:a.flight,
    type:a.t,airline:a.flight.slice(0,3),gs:a.gs,seenAt,rc:a.rc??null,trueHeading:finite(a.true_heading,0,360)?a.true_heading:null,parked:!!stand,headingSource};
}
class GroundTraffic {
  constructor({sim,source,model,clock=Date.now,log=()=>{}}) {
    Object.assign(this,{sim,source,model,clock,log});
    this.units=new Map();this.diagnosticsLog=new Diagnostics();this.epoch=0;this.next=0;
    this.status='off';this.contacts=new Map();this.observed=0;this.failed=new Map();this.sampleStats=null;this.airportIcao=null;this.airportStarted=0;
  }
  count(){return this.units.size;}
  claimed(){return new Set(this.units.keys());}
  reset(){this.epoch++;this.units.clear();this.contacts.clear();this.failed.clear();this.next=0;this.observed=0;this.sampleStats=null;this.status='off';this.airportIcao=null;this.diagnosticsLog.clear();}
  async remove(u,reason,now=this.clock()){
    u.bad=true;
    try{await this.sim.remove(u.id);if(this.units.get(u.c.callsign)===u)this.units.delete(u.c.callsign);}
    catch(e){this.log('ADS-B sol : retrait à réessayer ('+u.c.callsign+')');}
    if(reason)this.diagnosticsLog.record({id:u.c.callsign,callsign:u.c.callsign,airport:u.c.airport,source:'adsb-ground',status:'removed',reason,at:now});
  }
  async clear(){this.epoch++;this.contacts.clear();this.observed=0;this.sampleStats=null;this.status='off';this.airportIcao=null;this.next=0;this.failed.clear();for(const u of this.units.values())await this.remove(u);}
  validUser(user,airport,now){return supportsGroundAirport(airport)&&position(user)&&typeof user.onGround==='boolean'&&
    finite(user.at,now-9000,now+1000)&&finite(user.simTime,now-900000,now+900000)&&geo.nm(user,airport)<=(user.onGround?5:8)&&
    (user.onGround||finite(user.alt-airport.alt,-200,3500));}
  telemetry(u,now){
    const p=this.sim.objects().get(u.id);
    if(!p||p.onGround!==true||!position(p)||!finite(p.at,now-LIVE_AGE,now+1000))return null;
    if(u.motion)return finite(p.gs,0,u.motion.kind==='pushback'?6:16)&&withinMotion(p,u.motion)?p:null;
    return finite(p.gs,0,8)&&meters(p,u.c)<=150?p:null;
  }
  aircraft(now=this.clock()){
    return [...this.units.values()].flatMap(u=>{
      if(u.bad||u.c.airport!==this.airportIcao||now-u.c.seenAt>(u.held?PARKED_HOLD_AGE:MAX_SAMPLE_AGE))return [];
      const p=this.telemetry(u,now);
      return p?[{...p,objectId:u.id,callsign:u.c.callsign,type:u.c.type,source:'adsb-ground',airport:u.c.airport,isLat:false,
        seenAt:p.at,lastObservedAt:u.c.seenAt,held:!!u.held,observedGs:u.c.gs,motionKind:u.motion?.verified?u.motion.kind:null}]:[];
    });
  }
  rows(now=this.clock()){return this.aircraft(now).map(a=>({id:'ground-'+a.callsign,callsign:a.callsign,to:a.airport,type:a.type,
    source:'adsb-ground',kind:'ai',status:a.held?'Sol ADS-B · dernier écho parking, actualisation attendue':a.motionKind==='pushback'?'Sol ADS-B · repoussage observé, déplacement confirmé':a.motionKind==='taxi'?'Sol ADS-B · roulage observé, déplacement confirmé':a.observedGs>3?'Sol ADS-B · roulage observé, position confirmée (statique)':'Sol ADS-B · position confirmée'}));}
  diagnostics(user,now=this.clock()){
    const current=[...this.units.values()].filter(u=>!u.bad).map(u=>{
      const state=positionState(this.telemetry(u,now),user,now,u.created,u.lastSeen,LIVE_AGE);
      if(u.held&&state.status==='confirmed')state.reason='Parking : dernier écho ADS-B il y a '+Math.max(0,Math.round((now-u.c.seenAt)/1000))+' s ; actualisation attendue';
      if(u.motion&&state.status==='confirmed')state.reason=u.motion.verified?
        (u.motion.kind==='pushback'?'Repoussage':'Roulage')+' : déplacement SimConnect confirmé':
        'Déplacement demandé à MSFS ; mouvement encore non confirmé';
      return {id:u.c.callsign,callsign:u.c.callsign,airport:u.c.airport,source:'adsb-ground',...state};
    });
    for(const c of this.contacts.values())if(!this.units.has(c.callsign)&&now-c.seenAt<=MAX_SAMPLE_AGE)
      current.push({id:c.callsign,callsign:c.callsign,airport:c.airport,source:'adsb-ground',status:'detected',reason:'Position réelle au sol, sans objet MSFS confirmé',at:c.seenAt});
    return this.diagnosticsLog.view(current,now);
  }
  async tick({user,airport,geometry=()=>null,enabled,now=this.clock(),maxAi,scheduled=0,blocked=new Set(),contacts=[],
    density=100,isCurrent=()=>true,currentUser=()=>user}) {
    const ready=enabled&&this.validUser(user,airport,now)&&isCurrent();
    const cap=Math.max(0,Math.min(CAP,Math.ceil(CAP*density/100),maxAi-scheduled));
    if(!ready||!cap){
      // A few paused/stale samples do not erase an entire apron. No new creation until fresh.
      if(enabled&&cap&&airport?.icao===this.airportIcao&&isCurrent()&&finite(user?.at,now-20000,now+1000)&&this.validUser({...user,at:now},airport,now)){this.status='waiting';return;}
      if(this.units.size||this.contacts.size)await this.clear();
      this.status=enabled?(ready?'cap':'waiting'):'off';
      return;
    }
    if(this.airportIcao!==airport.icao){
      await this.clear();this.diagnosticsLog.clear();this.airportIcao=airport.icao;this.airportStarted=now;
      if(!isCurrent())return;
    }
    const epoch=this.epoch;
    if(now>=this.next) {
      this.next=now+45000;this.status='search';
      const sample=await this.source.sampleGround(airport);
      if(this.epoch!==epoch||!isCurrent())return;
      this.status=sample.status;
      if(sample.status==='cooldown')this.next=now+5000;
      if(sample.status==='unavailable'&&sample.shared)this.next=now+15000;
      if(sample.status==='ok'){
        const g=geometry(), t=this.clock();
        if(!g||!((g.paths||[]).length||(g.stands||[]).length))this.status='map-missing';
        this.contacts=new Map();
        const seenHex=new Set(), rejected={}, rejectedByHex=new Map();
        const present=new Set(sample.presentHex||sample.aircraft.map(a=>a.hex));
        for(const row of sample.aircraft){
          const c=groundCandidate(row,sample.observedAt,t,airport,g,why=>{rejected[why]=(rejected[why]||0)+1;rejectedByHex.set(row.hex,why);});
          if(c&&!this.contacts.has(c.callsign)&&!seenHex.has(c.hex)){this.contacts.set(c.callsign,c);seenHex.add(c.hex);}
        }
        // A missing receiver echo is not evidence that a parked aircraft moved.
        // A present-but-rejected echo, a changed identity or airborne report is
        // contrary evidence: do not extend that object's life.
        for(const u of this.units.values()){
          const c=this.contacts.get(u.c.callsign);
          if(c&&c.hex===u.c.hex){u.missing=null;u.held=false;}
          else {const rejectedReason=rejectedByHex.get(u.c.hex);u.missing=c||present.has(u.c.hex)&&!['ancien','precision','cap'].includes(rejectedReason)?'incompatible':'absent';}
          if(u.missing==='incompatible')u.rejectReason=rejectedByHex.get(u.c.hex)||null;
        }
        this.observed=this.contacts.size;
        this.sampleStats={airport:airport.icao,received:sample.groundReceived??sample.aircraft.length,usable:sample.aircraft.length,eligible:this.observed,parked:[...this.contacts.values()].filter(c=>c.parked).length,sceneStands:(g?.stands||[]).length,scenePaths:(g?.paths||[]).length,headingScene:[...this.contacts.values()].filter(c=>c.headingSource==='scene').length,capacity:cap,rejected,provider:sample.provider||'adsb.lol',shared:sample.shared===true,reused:sample.reused===true,observedAt:sample.observedAt,at:t};
      }
    }
    if(this.sampleStats)this.sampleStats.capacity=cap;
    const t=this.clock(),own=currentUser();
    if(epoch!==this.epoch||!isCurrent()){await this.clear();return;}
    if(!this.validUser(own,airport,t)){if(finite(own?.at,t-20000,t+1000)&&this.validUser({...own,at:t},airport,t))return;await this.clear();return;}
    const unsafe=c=>blocked.has(c.callsign)||meters(own,c)<ownMargin(c)||
      contacts.some(a=>a.callsign===c.callsign||(a.onGround&&position(a)&&meters(a,c)<110));
    const retainUnsafe=(c,u,a)=>{
      if(!a||u.motion||!c.parked||c.gs>1||a.gs>1||!confirmedStand(c,geometry()))return unsafe(c);
      // Once physically confirmed on its stand, use the actual MSFS position,
      // not the large ADS-B uncertainty margin used for creating a new model.
      return blocked.has(c.callsign)||own.onGround&&meters(own,a)<occupiedMargin(c)||
        contacts.some(p=>p.callsign===c.callsign||p.onGround&&position(p)&&meters(p,a)<(p.gs<=2?Math.max(52,(parkingRadius(p.type)||22)+(parkingRadius(c.type)||22)+12):110));
    };
    const corridorClear=(m,c,u,p=currentUser())=>{
      if(!position(p)||distanceToSegment(p,m.from,m.to)<motionMargin(c))return false;
      const others=[...contacts,...[...this.units.values()].filter(x=>x!==u&&!x.bad).flatMap(x=>{
        const live=this.telemetry(x,this.clock());
        return live?[live,x.c]:[x.c];
      }),...[...this.contacts.values()].filter(x=>x.callsign!==c.callsign)];
      return !others.some(a=>position(a)&&a.onGround!==false&&distanceToSegment(a,m.from,m.to)<110);
    };
    for(const u of [...this.units.values()].sort((a,b)=>meters(own,b.c)-meters(own,a.c))){
      let c=this.contacts.get(u.c.callsign);const a=this.telemetry(u,t);
      if(a)u.lastSeen=a.at;
      // Only a previously observed, physically confirmed stationary aircraft
      // on a unique validated stand may wait briefly for a missing echo.
      // Never create a new object from this retained record or extend seenAt.
      const canHold=()=>!u.motion&&u.c.parked&&u.c.gs<=1&&a&&a.gs<=1&&
        t-u.c.seenAt<=PARKED_HOLD_AGE&&confirmedStand(u.c,geometry())&&
        meters(a,u.c)<=25&&![...this.contacts.values()].some(q=>q.hex!==u.c.hex&&meters(q,u.c)<45);
      let reason=null;
      if(u.bad)reason='Retrait précédent à réessayer';
      else if(u.c.airport!==airport.icao)reason='Aéroport changé';
      else if(this.units.size>cap)reason='Capacité trafic atteinte';
      else if(u.missing==='incompatible'||(c&&c.hex!==u.c.hex))reason='Nouveau relevé incompatible'+(u.rejectReason?' ('+u.rejectReason+')':'');
      else if(!c){
        if(u.missing==='absent'&&canHold()){c=u.c;u.held=true;}
        else reason=u.held?'Dernier écho parking expiré ou position non confirmée':'Écho absent du nouveau relevé ADS-B';
      }else if(t-c.seenAt>MAX_SAMPLE_AGE){
        if(canHold()){c=u.c;u.held=true;}
        else reason='Dernier relevé ADS-B expiré';
      }
      if(!reason&&c&&retainUnsafe(c,u,a))reason='Proximité joueur ou conflit avec un autre trafic';
      if(!reason&&!a&&t-(u.lastSeen||u.created)>18000)reason='Position SimConnect non confirmée';
      if(reason){this.failed.set(u.c.hex,t+120000);await this.remove(u,reason,t);continue;}
      if(u.held)continue;
      if(u.motion){
        const m=u.motion, progress=a?motionProgress(a,m):null;
        const raw=this.sim.objects().get(u.id);
        const fresh=raw&&finite(raw.at,t-LIVE_AGE,t+1000);
        if(c.seenAt>u.c.seenAt && meters(c,m.to)>15 ||
           !corridorClear(m,c,u)||t>m.deadline||
           (fresh&&!a)||(!m.verified&&t-m.started>14000)){
          await this.remove(u,'Déplacement ADS-B non confirmé, terminé ou hors couloir',t);continue;
        }
        if(progress!=null&&progress>8&&a.gs>0.5)m.verified=true;
        if(progress!=null&&progress>=m.distance-10&&a.gs<=2){
          u.motion=null;u.c={...c};u.observed=c;
        }else {
          u.c={...u.c,seenAt:c.seenAt};u.observed=c;continue;
        }
      }
      // Animate only a new pair of genuine observations, and only from a
      // confirmed MSFS position close to the previous observation.
      const prev=u.observed||u.c;
      if(c.seenAt>prev.seenAt){
        u.observed=c;
        const m=observedMove(prev,c,geometry(),airport);
        if(m&&a&&a.gs<=2&&meters(a,m.from)<=25&&t-c.seenAt<=CREATE_AGE&&
           corridorClear(m,c,u)&&typeof this.sim.setGroundObservedWaypoint==='function'){
          try{
            await this.sim.setGroundObservedWaypoint(u.id,m.to,m.kt,m.kind==='pushback');
            const started=this.clock();
            if(epoch!==this.epoch||!isCurrent()||!this.validUser(currentUser(),airport,started)||!corridorClear(m,c,u)){
              await this.remove(u,'Déplacement interrompu : contexte changé',started);continue;
            }
            u.motion={...m,started,deadline:started+m.durationMs,verified:false};
            u.c={...c};
            continue;
          } catch(e) {
            this.log('ADS-B sol : déplacement natif indisponible ('+c.callsign+')');
            await this.remove(u,'Déplacement natif refusé',t);continue;
          }
        }
      }
      const stableStand=u.c.parked&&c.parked&&meters(u.c,c)<=15&&u.c.gs<=1&&c.gs<=1&&
        confirmedStand(c,geometry())!=null;
      if(meters(u.c,c)>65||(!stableStand&&geo.angle(u.c.track,c.track)>20)){
        await this.remove(u,'Relevé déplacé sans mouvement confirmé',t);continue;
      }
      // Un relevé sans trajet compatible reste un objet statique.
      u.c={...u.c,seenAt:c.seenAt,gs:c.gs,rc:c.rc,parked:c.parked};
    }
    for(const [id,until] of this.failed)if(t>=until)this.failed.delete(id);
    let admitted=0;
    const queue=[...this.contacts.values()].sort((a,b)=>meters(own,a)-meters(own,b));
    const funnel={seen:queue.length,existing:0,cap:0,perPass:0,context:0,age:0,identity:0,player:0,traffic:0,cooldown:0,model:0,created:0,refused:0};
    for(const [index,c] of queue.entries()){
      const n=this.clock(),p=currentUser();
      if(epoch!==this.epoch||!isCurrent()||!this.validUser(p,airport,n)){funnel.context=queue.length-index;break;}
      if(this.units.size>=cap){funnel.cap=queue.length-index;break;}
      if(admitted>=3){funnel.perPass=queue.length-index;break;}
      const spawnMargin=n-this.airportStarted<45000?ownMargin(c):Math.max(450,ownMargin(c));
      if(this.units.has(c.callsign)){funnel.existing++;continue;}
      if(n-c.seenAt>createAge(c)){funnel.age++;continue;}
      if(blocked.has(c.callsign)){funnel.identity++;continue;}
      if(meters(own,c)<ownMargin(c)||meters(p,c)<spawnMargin){funnel.player++;continue;}
      if(contacts.some(a=>a.callsign===c.callsign||(a.onGround&&position(a)&&meters(a,c)<110))){funnel.traffic++;continue;}
      if(this.failed.has(c.hex)){funnel.cooldown++;continue;}
      if([...this.units.values()].some(u=>u.c.hex===c.hex||meters(u.c,c)<110)){funnel.traffic++;continue;}
      const model=this.model(c);
      if(!model||model.type!==c.type){funnel.model++;
        this.failed.set(c.hex,n+90000);
        this.diagnosticsLog.record({id:c.callsign,callsign:c.callsign,airport:c.airport,source:'adsb-ground',status:'missing_model',reason:'Aucun modèle correspondant au type ADS-B',at:n});
        continue;
      }
      admitted++;
      try{
        const id=await this.sim.createGroundObserved(model.title,c);
        const u={id,c,observed:c,created:this.clock(),bad:false};
        // Une réponse tardive après changement de vol ne doit jamais laisser un objet orphelin.
        if(epoch!==this.epoch||!isCurrent()||!this.validUser(currentUser(),airport,this.clock())||meters(currentUser(),c)<spawnMargin||this.clock()-c.seenAt>createAge(c)){
          try{await this.sim.remove(id);}catch{u.bad=true;if(epoch===this.epoch)this.units.set(c.callsign,u);}
          funnel.context++;continue;
        }
        this.units.set(c.callsign,u);funnel.created++;
        this.diagnosticsLog.forget(c.callsign);
      }catch(e){
        funnel.refused++;this.failed.set(c.hex,n+90000);
        this.diagnosticsLog.record({id:c.callsign,callsign:c.callsign,airport:c.airport,source:'adsb-ground',status:/pas de réponse/i.test(e.message)?'no_telemetry':'refused',reason:e.message,at:n});
      }
    }
    if(this.sampleStats)Object.assign(this.sampleStats,{admission:funnel,units:this.units.size,confirmed:this.aircraft(this.clock()).length,admissionAt:this.clock()});
  }
}
module.exports={GroundTraffic,groundCandidate,supportsGroundAirport};
