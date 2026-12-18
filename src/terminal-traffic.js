'use strict';
// Reconstitution locale pour MSFS, pas un guidage des avions réels.
const geo=require('./geo');
const RW=require('./runways');
const {separated}=require('./cruise-traffic');
const CAP=2, MIN_NM=13, MAX_NM=25, RELEASE_NM=7, LIVE_MS=8500;
const finite=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
const position=p=>finite(p?.lat,-90,90)&&finite(p?.lon,-180,180);
function distance(end,p){return -RW.project(end,p).along/geo.M_PER_NM;}
function candidate(a,observedAt,now,airport,end) {
  if(!position(a)||!position(end?.threshold)||!finite(airport?.alt,-500,1500)||!/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(a.flight||'')||
    !finite(a.gs,135,245)||!finite(a.track,0,360)||!finite(a.seen_pos,0,10)||!finite(observedAt,now-17000,now+3000)||
    !finite(a.alt_geom,3000,9500)||!finite(a.alt_baro,2600,10000)||Math.abs(a.alt_geom-a.alt_baro)>1200||
    !finite(a.geom_rate??a.baro_rate,-1800,-250))return null;
  const age=Math.max(0,(now-observedAt)/1000)+a.seen_pos;
  if(age>18)return null;
  const p=geo.dest(a,a.track,a.gs*age/3600), n=distance(end,p), off=Math.abs(RW.project(end,p).cross);
  const alt=a.alt_geom+(a.geom_rate??a.baro_rate)*age/60;
  if(!finite(n,MIN_NM,MAX_NM)||off>350||geo.angle(end.hdg,a.track)>12||
      Math.abs((alt-airport.alt)-n*320)>1150||alt<airport.alt+3000)return null;
  const others=RW.ends(airport.runways).filter(r=>r.name!==end.name&&geo.angle(end.hdg,r.hdg)<15);
  if(others.some(r=>Math.abs(RW.project(r,p).cross)<off+180))return null;
  return {...p,hex:a.hex,alt,track:a.track,gs:a.gs,callsign:a.flight,airline:a.flight.slice(0,3),type:a.t,to:airport.icao,n};
}
function route(c,airport,end){
  return [c.n-2,c.n-5,RELEASE_NM-1].map(n=>({...geo.dest(end.threshold,(end.hdg+180)%360,n),
    alt:Math.min(c.alt,airport.alt+Math.max(2300,n*320)),kt:Math.round(Math.max(150,Math.min(210,c.gs)))}));
}
function near(user,p){
  return geo.nm(user,p)<(user.onGround?5:6)||(!user.onGround&&!separated(user,p,4));
}
class TerminalTraffic {
  constructor({sim,source,model,log=()=>{},clock=Date.now}){Object.assign(this,{sim,source,model,log,clock});this.units=new Map();this.tried=new Map();this.epoch=0;this.next=0;this.key=null;this.status='off';this.observed=0;}
  count(){return this.units.size;}
  claimed(){return new Set(this.units.keys());}
  reset(){this.epoch++;this.units.clear();this.tried.clear();this.next=0;this.status='off';this.observed=0;}
  live(u,now){const a=this.sim.objects().get(u.id);return position(a)&&a.onGround===false&&finite(a.alt,1800,12000)&&finite(a.gs,90,330)&&finite(a.at,now-LIVE_MS,now+1000)?a:null;}
  aircraft(now=Date.now()){return [...this.units.values()].flatMap(u=>{
    const a=this.live(u,now);
    return u.ready&&a&&distance(u.end,a)>RELEASE_NM&&Math.abs(RW.project(u.end,a).cross)<800&&
      finite(a.track??a.hdg,0,360)&&geo.angle(u.end.hdg,a.track??a.hdg)<24 ? [{...a,objectId:u.id,callsign:u.c.callsign,type:u.c.type,to:u.c.to,source:'adsb-terminal',isLat:false,seenAt:a.at}]:[];
  });}
  rows(now=Date.now()){return this.aircraft(now).map(a=>({id:'terminal-'+a.callsign,callsign:a.callsign,to:a.to,type:a.type,lat:false,source:'adsb-terminal',kind:'ai',status:'ADS-B injecté · '+Math.round(a.alt)+' ft géom.'}));}
  async remove(u){try{await this.sim.remove(u.id);if(this.units.get(u.c.callsign)===u)this.units.delete(u.c.callsign);}
    catch(e){this.log('Approche ADS-B : retrait non confirmé ('+e.message+')');}}
  async clear(){this.epoch++;this.status='off';this.observed=0;for(const u of this.units.values())await this.remove(u);}
  async tick({user,airport,end,enabled,now,maxAi,scheduled=0,blocked=new Set(),contacts=[],density,radiusNm=25,isCurrent=()=>true,currentUser=()=>user}) {
    const ready=enabled&&airport?.icao==='LFPG'&&position(airport)&&position(end?.threshold)&&position(user)&&
      finite(user.at,now-9000,now+1000)&&finite(user.simTime,now-900000,now+900000)&&geo.nm(user,airport)<=32&&
      (user.onGround||finite(user.alt,0,12000));
    const key=ready?airport.icao+'/'+end.name:null;
    if(this.key!==key){this.key=key;this.observed=0;this.next=0;}
    const cap=Math.max(0,Math.min(CAP,Math.ceil(CAP*density/100),maxAi-scheduled));
    for(const u of this.units.values()){
      const a=this.live(u,now);
      if(!ready||u.key!==key||this.units.size>cap||blocked.has(u.c.callsign)||now-u.created>260000||
        (!a&&now-(u.lastSeen||u.created)>22000)||(a&&(distance(end,a)<=RELEASE_NM||near(user,a)||geo.nm(user,a)>radiusNm*1.35))) {
        await this.remove(u);continue;
      }
      if(a&&!u.lastSeen)this.log('Approche ADS-B : '+u.c.callsign+' confirmé dans MSFS');
      if(a)u.lastSeen=now;
    }
    if(!ready){this.status=enabled?'waiting':'off';return;}
    if(!cap){this.status='cap';return;}
    if(now<this.next||!isCurrent())return;
    this.next=now+90000;
    this.status='search';
    const epoch=this.epoch, sample=await this.source.sampleTerminal(airport);
    if(epoch!==this.epoch||!isCurrent())return;
    this.status=sample.status;
    if(sample.status!=='ok'){this.observed=0;if(sample.status==='cooldown')this.next=now+15000;return;}
    const t=this.clock(), own=currentUser();
    if(!position(own)||!finite(own.at,t-9000,t+1000))return;
    const inbound=sample.aircraft.map(a=>candidate(a,sample.observedAt,t,airport,end)).filter(Boolean);
    this.observed=new Set(inbound.map(c=>c.hex)).size;
    for(const [hex,until] of this.tried)if(t>=until)this.tried.delete(hex);
    for(const c of inbound.sort((a,b)=>a.n-b.n)){
      if(!isCurrent()||this.units.size>=cap)break;
      if(blocked.has(c.callsign)||this.units.has(c.callsign)||this.tried.has(c.hex)||near(own,c)||geo.nm(own,c)>radiusNm||
        contacts.some(a=>position(a)&&!a.onGround&&Math.abs(a.alt-c.alt)<1400&&geo.nm(a,c)<4)||
        this.aircraft(t).some(a=>geo.nm(a,c)<6))continue;
      this.tried.set(c.hex,t+8*60000);
      const model=this.model(c);
      if(!model){this.log('Approche ADS-B : '+c.callsign+' sans modèle disponible');continue;}
      let id;
      try{
        id=await this.sim.createGuidedTerminal(model.title,c);
        const unit={id,c,end,key,created:t,ready:false};
        this.units.set(c.callsign,unit);
        if(epoch!==this.epoch||!isCurrent()){unit.created=t-260001;await this.remove(unit);return;}
        await this.sim.setTerminalWaypoints(id,route(c,airport,end));
        if(epoch!==this.epoch||!isCurrent()){await this.remove(unit);return;}
        unit.ready=true;
        this.log('Approche ADS-B : '+c.callsign+' créé, télémétrie en attente');
        break; // une seule introduction par lecture pour conserver une marge
      }catch(e){
        const u=this.units.get(c.callsign);
        if(u){u.created=t-260001;await this.remove(u);}
        this.log('Approche ADS-B : '+c.callsign+' non injecté ('+e.message+')');
      }
    }
  }
}
module.exports={TerminalTraffic,candidate,route};
