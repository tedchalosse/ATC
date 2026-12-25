'use strict';
// Reconstitution locale pour MSFS, pas un guidage des avions réels.
const geo=require('./geo');
const { Diagnostics, positionState } = require('./traffic-diagnostics');
const RW=require('./runways');
const {supportsNativeRunway}=require('./native-arrival-runway');
const {separated}=require('./cruise-traffic');
const {TerminalObservation}=require('./terminal-observation');
const {TerminalVectorTraffic}=require('./terminal-vector');
const supportsTerminalTraffic = airport => /^[A-Z0-9]{4}$/.test(airport?.icao||'') && position(airport) &&
  finite(airport?.alt,-500,15000) && Array.isArray(airport.runways) && RW.ends(airport.runways).some(validEnd);
const CAP=2, MIN_NM=10.5, MAX_NM=25, RELEASE_NM=7, GUIDED_RELEASE_NM=5.5, LIVE_MS=8500;
const finite=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
const position=p=>finite(p?.lat,-90,90)&&finite(p?.lon,-180,180);
const validEnd=e=>position(e?.threshold)&&position(e?.end)&&/^\d{2}[LRC]?$/.test(e?.name||'')&&finite(e.hdg,0,360)&&finite(e.lengthM,1000,7000);
function distance(end,p){return -RW.project(end,p).along/geo.M_PER_NM;}
// Strict reconstruction conditions are unchanged; optional reject code explains why
// a single measured contact did not qualify for simulator injection.
function candidate(a,observedAt,now,airport,end,onReject=()=>{}) {
  const fail=reason=>{onReject(reason);return null;};
  if(!position(a)||!position(end?.threshold)||!finite(airport?.alt,-500,15000)||!finite(a.track,0,360))return fail('termData');
  if(!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(a.flight||''))return fail('termIdentity');
  if(!finite(a.gs,135,245))return fail('termSpeed');
  if(!finite(a.seen_pos,0,10)||!finite(observedAt,now-17000,now+3000))return fail('termAge');
  if(!finite(a.alt_geom-airport.alt,3000,9500)||!finite(a.alt_baro-airport.alt,2600,10000)||Math.abs(a.alt_geom-a.alt_baro)>1200)return fail('termAlt');
  if(!finite(a.geom_rate??a.baro_rate,-1800,-250))return fail('termVertical');
  const age=Math.max(0,(now-observedAt)/1000)+a.seen_pos;
  if(age>18)return fail('termAge');
  const p=geo.dest(a,a.track,a.gs*age/3600), n=distance(end,p), off=Math.abs(RW.project(end,p).cross);
  const alt=a.alt_geom+(a.geom_rate??a.baro_rate)*age/60;
  if(!finite(n,MIN_NM,MAX_NM))return fail('termRange');
  if(geo.angle(end.hdg,a.track)>12)return fail('termHeading');
  if(off>350)return fail('termAxis');
  if(Math.abs((alt-airport.alt)-n*320)>1150||alt<airport.alt+3000)return fail('termSlope');
  const others=RW.ends(airport.runways).filter(r=>r.name!==end.name&&geo.angle(end.hdg,r.hdg)<15);
  if(others.some(r=>Math.abs(RW.project(r,p).cross)<off+180))return fail('ambiguous');
  return {...p,hex:a.hex,alt,track:a.track,gs:a.gs,callsign:a.flight,airline:a.flight.slice(0,3),type:a.t,to:airport.icao,n};
}
// Every source row contributes one diagnostic bucket, not one bucket per runway.
const strictReasonOrder=['termData','termIdentity','termSpeed','termAge','termAlt','termVertical','termRange','termHeading','termAxis','termSlope','ambiguous'];
function strictMatches(a,observedAt,now,airport,ends) {
  const reasons=[];
  const matches=ends.map(runway=>({runway,c:candidate(a,observedAt,now,airport,runway,why=>reasons.push(why))})).filter(x=>x.c);
  if(matches.length===1)return {match:matches[0],reason:null};
  return {match:null,reason:matches.length>1?'ambiguous':reasons.sort((a,b)=>strictReasonOrder.indexOf(b)-strictReasonOrder.indexOf(a))[0]||'termData'};
}
function route(c,airport,end){
  const last=GUIDED_RELEASE_NM-.5, span=c.n-last;
  return [c.n-span*.22,c.n-span*.56,last].map(n=>({...geo.dest(end.threshold,(end.hdg+180)%360,n),
    alt:Math.min(c.alt,airport.alt+Math.max(2300,n*320)),kt:Math.round(Math.max(150,Math.min(210,c.gs)))}));
}
function near(user,p){
  return geo.nm(user,p)<(user.onGround?5:6)||(!user.onGround&&!separated(user,p,4));
}
// Uniquement l'origine univoque sur les horaires du simulateur, jamais affichée comme donnée ADS-B.
// Un horaire ne crée jamais un avion : ce code exige un contact ADS-B déjà sélectionné.
function scheduledOrigin(c, airport, end, scheduled, airports, now) {
  if(c.to!==airport?.icao||!supportsNativeRunway(airport,end)||
     !finite(c.n,17,25)||!finite(c.alt,4500,8900))return null;
  const origins=new Set(scheduled.filter(f=>f.callsign===c.callsign&&f.to===airport.icao&&
    f.from!==f.to&&finite(f.arr,now-30*60000,now+55*60000)).map(f=>f.from));
  if(origins.size!==1)return null;
  const a=airports[[...origins][0]];
  return position(a)&&geo.nm(a,airport)>=75 ? a : null;
}
function nativeConflict(user,a,end,elev){
  if(!user.onGround)return !a.onGround&&near(user,a);
  const gap=geo.nm(user,a);
  if(a.onGround)return gap<0.06;
  return (RW.onRunway(end,user)&&gap<7)||(gap<0.12&&a.alt-elev<200);
}
function aligned(end,a,offset=600,angle=21) {
  return Math.abs(RW.project(end,a).cross)<=offset&&finite(a.track??a.hdg,0,360)&&geo.angle(end.hdg,a.track??a.hdg)<=angle;
}
class TerminalTraffic {
  constructor({sim,source,model,vectorModel=model,nativePlan=()=>null,log=()=>{},clock=Date.now}){Object.assign(this,{sim,source,model,nativePlan,log,clock});this.units=new Map();this.tried=new Map();this.epoch=0;this.next=0;this.key=null;this.status='off';this.observed=0;this.sampleStats=null;this.diagnosticLog=new Diagnostics();this.diagnosticDetected=[];this.radar=new TerminalObservation();this.vectors=new TerminalVectorTraffic({sim,model:vectorModel,log,clock});this.burstSession=null;}
  count(){return this.units.size+this.vectors.count();}
  claimed(){return new Set([...this.units.keys(),...this.vectors.claimed()]);}
  reset(){this.epoch++;this.units.clear();this.tried.clear();this.next=0;this.status='off';this.observed=0;this.sampleStats=null;this.diagnosticLog.clear();this.diagnosticDetected=[];this.radar.clear();this.vectors.reset();this.burstSession=null;}
  diagnostics(user, now=this.clock()) {
    const current=this.diagnosticDetected.slice();
    const live=this.sim.objects?.()||new Map();
    for(const u of this.units.values()) {
      const o=live.get(u.id);
      current.push({id:u.c.callsign,callsign:u.c.callsign,source:'adsb-terminal',
        ...positionState(o,user,now,u.created,u.diagnosticSeenAt,LIVE_MS),
        ...(u.bad ? {status:'stale',reason:u.bad,distanceNm:null}: {})});
    }
    return this.diagnosticLog.view(current, now).concat(this.vectors.diagnostics(user,now));
  }
  diagnose(c,status,reason,at=this.clock()){
    this.diagnosticLog.record({id:c.callsign,callsign:c.callsign,source:'adsb-terminal',status,reason,at});
  }
  live(u,now){
    const a=this.sim.objects().get(u.id);
    return position(a)&&typeof a.onGround==='boolean'&&finite(a.alt,u.native?0:1800,Math.max(12000,u.elev+10000))&&
      finite(a.gs,u.native?0:90,330)&&finite(a.at,now-LIVE_MS,now+1000)&&(!a.onGround||u.native)?a:null;
  }
  nativeProgress(u,a,now) {
    if(!u.native||!u.ready||!a||a.at<= (u.progressAt??-Infinity))return;
    u.progressAt=a.at;
    const state=this.sim.terminalNativeState?.(u.id);
    const fresh=state && finite(state.at,now-7000,now+1000) ? state : null;
    const freshState=fresh?.value;
    if(fresh?.runway && fresh.runway!==u.end.name){u.bad='MSFS a assigné une autre piste';return;}
    const n=distance(u.end,a), g=RW.project(u.end,a);
    const label='Approche ATS '+u.c.to+' : '+u.c.callsign+' ', runway=u.end.name;
    if(!u.start){
      if(a.onGround||geo.nm(a,u.c)>3.5||Math.abs(a.alt-u.c.alt)>2200||!aligned(u.end,a,1100,35)){u.bad='position initiale non confirmée';return;}
      u.start=true;
    }
    if(!a.onGround){
      if(u.touched){u.bad='nouveau mouvement en vol après le toucher';return;}
      if(freshState==='go around'){u.bad='remise de gaz de l’IA';return;}
      // Ni la position de départ, ni l'acceptation du PLN ne prouvent une approche native.
      if(finite(n,2,13)&&aligned(u.end,a)&&finite(a.alt-u.elev,300,4800)&&
        Math.abs(a.alt-u.elev-n*320)<950&&fresh?.runway===u.end.name&&(freshState==='pattern'||freshState==='landing')&&
        (!u.lastApproach||n<=u.lastApproach.n+0.12)){
        u.approachSamples=(u.lastApproach&&a.at-u.lastApproach.at<=LIVE_MS?u.approachSamples:0)+1;
        u.lastApproach={n,at:a.at};
      }
      if(!u.committed && n<=RELEASE_NM) {
        if(u.approachSamples>=2&&u.lastApproach&&a.at-u.lastApproach.at<=2500) {
          u.committed=true;this.log(label+'finale '+runway+' confirmée dans MSFS');
        }else u.bad='piste ou phase ATS non confirmée avant finale';
      }
      if(u.committed && (n< -0.5||n>RELEASE_NM+1||Math.abs(g.cross)>620))
        u.bad='sortie de la trajectoire finale '+runway;
      return;
    }
    // Seule la transition observée en vol → au sol sur la bande prouve un toucher.
    if(!u.touched){
      if(u.committed&&u.lastAirAt&&a.at-u.lastAirAt<=LIVE_MS&&
         g.along>=0&&g.along<=u.end.lengthM&&Math.abs(g.cross)<u.end.widthM/2+8&&
         (freshState==='landing'||freshState==='rollout')&&a.gs>=40){
        u.touched=true;this.log(label+'toucher '+runway+' confirmé dans MSFS');
      }else u.bad='toucher '+runway+' non confirmé';
    }else if(!u.vacated&&freshState==='taxi in'&&a.gs<=40&&!RW.onRunway(u.end,a)&&Math.abs(g.cross)>=u.end.widthM/2+45){
      if(u.vacateAt&&a.at-u.vacateAt<=LIVE_MS){
        u.vacated=true;this.log(label+'piste '+runway+' dégagée, roulage confirmé dans MSFS');
      }
      u.vacateAt=a.at;
    }else if(!u.vacated)u.vacateAt=null;
  }
  check(u,now) {
    const a=this.live(u,now);
    this.nativeProgress(u,a,now);
    if(a&&!a.onGround)u.lastAirAt=a.at;
    return a;
  }
  strictSafety(now=this.clock()){return [...this.units.values()].map(u=>this.live(u,now)||{...u.c,objectId:u.id,onGround:false});}
  aircraft(now=Date.now()){return this.strictAircraft(now).concat(this.vectors.aircraft(now));}
  strictAircraft(now=Date.now()){return [...this.units.values()].flatMap(u=>{
    const a=this.check(u,now);
    const outer=a&&!a.onGround&&distance(u.end,a)>(u.native?RELEASE_NM:GUIDED_RELEASE_NM)&&aligned(u.end,a,800,24);
    const inner=a&&u.native&&u.committed&&(a.onGround?u.touched:true);
    return u.ready&&!u.bad&&(outer||inner) ? [{...a,objectId:u.id,callsign:u.c.callsign,type:u.c.type,to:u.c.to,source:'adsb-terminal',
      isLat:false,seenAt:a.at,nativeRunway:u.native?u.end.name:null,nativeStrip:u.native?u.end.pair:null,nativeStage:u.vacated?'vacated':u.touched?'rollout':u.committed?'final':u.native?'native':'outer'}]:[];
  });}
  rows(now=Date.now()){return this.aircraft(now).map(a=>({id:'terminal-'+a.callsign,callsign:a.callsign,to:a.to,type:a.type,lat:false,source:'adsb-terminal',kind:'ai',
    status:({vector:'Terminal observé · déplacement MSFS confirmé',vacated:'Dégagement '+a.nativeRunway+' confirmé',rollout:'Toucher '+a.nativeRunway+' confirmé',final:'Finale '+a.nativeRunway+' confirmée',native:'Approche ATS expérimentale'})[a.nativeStage]||
      'ADS-B injecté · '+Math.round(a.alt)+' ft géom.'}));}
  async remove(u, why, at=this.clock(), record=true){
    try{await this.sim.remove(u.id);if(this.units.get(u.c.callsign)===u)this.units.delete(u.c.callsign);
      if(record)this.diagnose(u.c,'removed',why || 'Suivi terminé',at);
      if(why&&u.native)this.log('Approche ATS '+u.c.to+' : '+u.c.callsign+' retiré ('+why+')');
    }catch(e){this.log('Approche ADS-B : retrait non confirmé ('+e.message+')');}
  }
  async clear(){await this.vectors.clear();this.burstSession=null;this.radar.clear();this.epoch++;this.status='off';this.observed=0;this.sampleStats=null;for(const u of this.units.values())await this.remove(u);this.diagnosticDetected=[];}
  async tick({user,airport,end,ends,enabled,now,maxAi,scheduled=0,blocked=new Set(),contacts=[],density,radiusNm=25,nativeEnabled=false,scheduledFlights=[],airportDb={},nativeAllowed=()=>nativeEnabled,isCurrent=()=>true,currentUser=()=>user,currentContacts=()=>contacts,continuityKey=null,burstSession=null,burstCurrent=()=>!!burstSession}) {
    const runwayEnds=(Array.isArray(ends)?ends:[end]).filter(validEnd);
    const ready=enabled&&supportsTerminalTraffic(airport)&&runwayEnds.length>0&&position(user)&&
      finite(user.at,now-9000,now+1000)&&finite(user.simTime,now-900000,now+900000)&&geo.nm(user,airport)<=32&&
      (user.onGround||finite(user.alt,Math.max(-1000,airport.alt-1000),airport.alt+12000));
    const key=ready?airport.icao+'/'+runwayEnds.map(e=>e.name).sort().join(','):null;
    if(this.key!==key){await this.vectors.clear('aéroport ou pistes changés');this.radar.clear();this.key=key;this.observed=0;this.next=0;this.diagnosticDetected=[];this.sampleStats=null;}
    const cap=Math.max(0,Math.min(CAP,Math.ceil(CAP*density/100),maxAi-scheduled));
    const activeBurst=ready&&isCurrent()&&burstCurrent()?burstSession:null;
    if(this.burstSession!==activeBurst){if(activeBurst)this.next=0;else this.next=Math.max(this.next,now+90000);this.burstSession=activeBurst;}
    const vectorContext=()=>isCurrent()&&!!activeBurst&&burstCurrent();
    const vectorContacts=()=>currentContacts().concat(this.strictSafety(this.clock()));
    await this.vectors.sweep({session:activeBurst,airport,own:user,contacts:vectorContacts(),blocked,now,cap:cap>this.units.size,isCurrent:vectorContext});
    if(this.sampleStats)this.sampleStats.capacity=cap;
    for(const u of this.units.values()){
      const a=this.check(u,now);
      const timeLimit=u.native?600000:260000;
      const out=a&&(geo.nm(user,a)>radiusNm*1.35||
        (!u.native&&distance(u.end,a)<=GUIDED_RELEASE_NM)||(u.native?nativeConflict(user,a,u.end,u.elev):near(user,a)));
      const why=u.bad||(!ready||u.key!==key||this.units.size>cap||blocked.has(u.c.callsign)||u.native&&!nativeEnabled?'hors secteur ou option arrêtée':
        now-u.created>timeLimit?'fin de suivi':!a&&now-(u.lastSeen||u.created)>22000?'contact simulateur perdu':out?'hors marge de suivi':null);
      if(why){await this.remove(u,why,now);continue;}
      if(a)u.diagnosticSeenAt=a.at;
      if(a&&!u.lastSeen)this.log('Approche ADS-B : '+u.c.callsign+' confirmé dans MSFS');
      if(a)u.lastSeen=now;
    }
    if(!ready){this.radar.clear();this.status=enabled?'waiting':'off';return;}
    this.radar.context(airport,continuityKey);
    if(!cap){this.status='cap';return;}
    if(now<this.next||!isCurrent())return;
    this.next=now+(activeBurst?15000:90000);
    this.status='search';
    const epoch=this.epoch, sample=await this.source.sampleTerminal(airport);
    if(epoch!==this.epoch||!isCurrent())return;
    this.status=sample.status;
    if(sample.status!=='ok'){
      if(sample.status!=='cooldown'){this.radar.clear();if(activeBurst)await this.vectors.clear('source non disponible');}
      if(sample.status==='cooldown'){
        this.diagnosticDetected=this.diagnosticDetected.filter(c=>now-c.at>=-1000&&now-c.at<=105000);
        this.observed=new Set(this.diagnosticDetected.map(c=>c.hex)).size;
      }else{this.observed=0;this.diagnosticDetected=[];this.sampleStats=null;}
      if(sample.status==='cooldown'||sample.status==='unavailable'&&sample.shared)this.next=now+15000;return;
    }
    const t=this.clock(), own=currentUser();
    if(!position(own)||!finite(own.at,t-9000,t+1000))return;
    const rejected={},duplicateHex=new Set(sample.terminalAmbiguousHex||[]),hexCounts=new Map(),callCounts=new Map();
    for(const a of sample.aircraft){hexCounts.set(a.hex,(hexCounts.get(a.hex)||0)+1);callCounts.set(a.flight,(callCounts.get(a.flight)||0)+1);}
    const inbound=sample.aircraft.flatMap(a=>{
      if(duplicateHex.has(a.hex)||hexCounts.get(a.hex)>1||callCounts.get(a.flight)>1){rejected.termDuplicate=(rejected.termDuplicate||0)+1;return [];}
      const {match,reason}=strictMatches(a,sample.observedAt,t,airport,runwayEnds);
      if(!match){rejected[reason]=(rejected[reason]||0)+1;return [];}
      return [match];
    });
    const strictHex=new Set(inbound.map(x=>x.c.hex));
    this.radar.ingest(airport,continuityKey,sample.radarAircraft??sample.aircraft,sample.observedAt,t,strictHex);
    let vectorResult={transition:new Set(),candidates:[]};
    if(activeBurst&&vectorContext())vectorResult=await this.vectors.observe({sample,airport,session:activeBurst,own,contacts:vectorContacts(),blocked,strictHex,now:t,isCurrent:vectorContext,currentUser,currentContacts:vectorContacts});
    else if(activeBurst)await this.vectors.clear('session expirée ou quota');
    this.observed=new Set(inbound.map(x=>x.c.hex)).size;
    this.diagnosticDetected=inbound.slice(0,40).map(({c})=>({...c,id:c.callsign,source:'adsb-terminal',
      status:'detected',reason:'Écho ADS-B, sans position confirmée dans MSFS',at:sample.observedAt}));
    for(const [hex,until] of this.tried)if(t>=until)this.tried.delete(hex);
    const funnel={existing:0,cap:0,perPass:0,context:0,identity:0,cooldown:0,player:0,radius:0,traffic:0,model:0,created:0,refused:0};
    this.sampleStats={airport:airport.icao,received:sample.aircraft.length,eligible:this.observed,capacity:cap,
      rejected,radarReceived:this.radar.count(),admission:funnel,observedAt:sample.observedAt,shared:sample.shared===true,reused:sample.reused===true};
    const queue=inbound.sort((a,b)=>a.c.n-b.c.n);
    for(const [index,{c,runway:end}] of queue.entries()){
      if(!isCurrent()){funnel.context=queue.length-index;break;}
      if(this.units.size>=cap){funnel.cap=queue.length-index;break;}
      if(blocked.has(c.callsign)||this.vectors.claimed().has(c.callsign)||vectorResult.transition.has(c.callsign)){funnel.identity++;continue;}
      if(this.units.has(c.callsign)){funnel.existing++;continue;}
      if(this.tried.has(c.hex)){funnel.cooldown++;continue;}
      if(near(own,c)){funnel.player++;continue;}
      if(geo.nm(own,c)>radiusNm){funnel.radius++;continue;}
      if(contacts.some(a=>position(a)&&!a.onGround&&Math.abs(a.alt-c.alt)<1400&&geo.nm(a,c)<4)||
        this.aircraft(t).some(a=>geo.nm(a,c)<6)||this.vectors.protection(t).some(a=>geo.nm(a,c)<6)){funnel.traffic++;continue;}
      const model=this.model(c);
      if(!model){this.tried.set(c.hex,t+8*60000);funnel.model++;this.diagnose(c,'missing_model','Aucun modèle compatible',t);this.log('Approche ADS-B : '+c.callsign+' sans modèle disponible');continue;}
      if(this.count()>=cap){for(const v of this.vectors.units.values())await this.vectors.remove(v,'priorité à la finale observée');if(this.count()>=cap){funnel.cap=queue.length-index;break;}}
      this.tried.set(c.hex,t+8*60000);
      let id;
      try{
        const origin=nativeEnabled&&![...this.units.values()].some(u=>u.native)?
          scheduledOrigin(c,airport,end,scheduledFlights,airportDb,own.simTime):null;
        const p=origin?this.nativePlan(c,origin,airport,end):null;
        const native=!!p;
        if(nativeEnabled && supportsNativeRunway(airport,end) && !native && ![...this.units.values()].some(u=>u.native))
          this.log('Approche ADS-B : '+c.callsign+' extérieur uniquement ('+(origin?'plan MSFS indisponible':'origine non confirmée dans les horaires')+')');
        id=native?await this.sim.createTerminalNative(model.title,c.callsign,Number(c.callsign.match(/[0-9]+/)?.[0])||0,p.path,p.fraction)
          :await this.sim.createGuidedTerminal(model.title,c);
        const unit={id,c,end,key,created:t,ready:false,native,elev:airport.alt};
        this.units.set(c.callsign,unit);
        if(epoch!==this.epoch||!isCurrent()||(native&&!nativeAllowed())){unit.bad='option arrêtée';await this.remove(unit,unit.bad);return;}
        if(!native)await this.sim.setTerminalWaypoints(id,route(c,airport,end));
        if(epoch!==this.epoch||!isCurrent()||(native&&!nativeAllowed())){await this.remove(unit);return;}
        unit.ready=true;funnel.created++;
        this.diagnosticLog.forget(c.callsign);
        this.log((native?'Approche ATS '+airport.icao+' : ':'Approche ADS-B : ')+c.callsign+' créé, télémétrie en attente');
        funnel.perPass=queue.length-index-1;
        break; // une seule introduction par lecture pour conserver une marge
      }catch(e){
        funnel.refused++;const u=this.units.get(c.callsign);
        if(u){u.bad='initialisation refusée';await this.remove(u,u.bad,t,false);}
        this.diagnose(c,/pas de réponse|timeout/i.test(e.message)?'no_telemetry':'refused',e.message,t);
        this.log('Approche ADS-B : '+c.callsign+' non injecté ('+e.message+')');
      }
    }
    if(!funnel.created&&vectorContext()&&this.count()<cap){
      await this.vectors.admit({candidates:vectorResult.candidates,airport,own,contacts:vectorContacts(),blocked:new Set([...blocked,...this.units.keys(),...vectorResult.transition]),radiusNm,now:t,isCurrent:vectorContext,currentUser,currentContacts:vectorContacts,cap:true});
    }
  }
}
module.exports={TerminalTraffic,supportsTerminalTraffic,candidate,route,scheduledOrigin,strictMatches};
