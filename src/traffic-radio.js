'use strict';
// Échanges simulés à partir des positions des avions suivis. Aucun ordre envoyé au simulateur.
const geo = require('./geo');
const P = require('./phrases');
const { levelParts } = require('./traffic-level');
const { radioGreeting } = require('./radio-greeting');

function historicalGroundMotion(a,apt,now){
  return a.source==='adsb-history'&&a.historical===true&&!a.nativeHistory&&a.airport===apt?.icao&&
    Number.isInteger(a.objectId)&&a.objectId>0&&a.onGround===true&&
    (a.motion==='pushback'||a.motion==='taxi')&&Number.isFinite(a.seenAt)&&now-a.seenAt>=0&&now-a.seenAt<=5000;
}

function simulatedGroundExchange(c,station,a,e,now,apt){
  // Radio reconstitution, never an actual clearance to external live traffic.
  if(station.role!=='ground'||!Number.isFinite(station.freq)||!historicalGroundMotion(a,apt,now)||!e)return false;
  const key=contactKey(c,station,a.callsign)+'/hist-'+a.objectId+'/'+a.motion;
  if(c.aiState.has(key))return false;
  c.aiState.set(key,{at:now,count:1});
  const fr=station.lang==='fr',cs=P.callsign(a.callsign,station.lang);
  const push=a.motion==='pushback';
  const instruction=push?(fr?'repoussage approuvé':'pushback approved'):(fr?'poursuivez le roulage':'continue taxi');
  const reply=push?instruction:(fr?'poursuivons le roulage':'continuing taxi');
  c.tx('atc-ai',station,P.join([cs,',',instruction]),{to:a.callsign,purpose:'simulated-ai-ground-clearance'});
  c.tx('ai',station,P.join([reply,',',cs]),{from:a.callsign,voiceKey:'pilot-'+a.callsign,purpose:'simulated-ai-ground-readback'});
  return true;
}

function nearby(c, user, now) {
  const role = c.station;
  const apt = c.aptFor(c.stationAptKey || 'dep');
  const out = [];
  for (const a of c.aircraft || []) {
    // Les positions au sol n’impliquent aucune clairance ni destination connue.
    if(a.source==='adsb-ground'||a.source==='adsb-history'&&!(role==='ground'&&historicalGroundMotion(a,apt,now)))continue;
    if (!a.callsign || a.callsign === c.plan?.callsign || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
    if (a.seenAt && now - a.seenAt > 12000) continue;
    const dist = geo.nm(user, a);
    if (role === 'center') {
      if (dist > 80 || a.onGround || !Number.isFinite(a.alt) || a.alt < 6000 || a.gs < 80) continue;
    } else {
      if (!apt || geo.nm(a, apt) > (role === 'approach' ? 50 : role === 'departure' ? 40 : 12)) continue;
      if (role === 'clearance' && (!a.onGround || a.gs > 2 || a.from !== apt.icao || a.arrived)) continue;
      if (role === 'departure' || role === 'approach') {
        if (a.onGround || !Number.isFinite(a.alt) || a.gs < 60 || a.alt - (apt.alt || 0) > 20000) continue;
        if ((role === 'departure' ? a.from : a.to) !== apt.icao) continue;
      }
    }
    out.push(a);
  }
  return out;
}

function contactKey(c, station, callsign) {
  return [station.role,station.name,station.freq,station.role==='center' ? c.centerAt ?? 0 : '',callsign].join('/');
}
function hasContact(c, station, callsign) {
  return !!c.aiState?.get(contactKey(c,station,callsign))?.count;
}
function introduceCenter(c,station,callsign,report,now,instruction=[],user=c.lastUser) {
  if (hasContact(c,station,callsign)) return false;
  const cs=P.callsign(callsign,station.lang);
  const fr=station.lang==='fr';
  c.aiState.set(contactKey(c,station,callsign),{at:now,count:1});
  const greeting=radioGreeting(user,station.lang,now);
  c.tx('ai',station,P.join([station.name,',',cs,...(greeting?[',',greeting]:[]),...(report.length?[',',...report]:[])]),
    {from:callsign,voiceKey:'pilot-'+callsign,purpose:'ai-first-contact'});
  c.tx('atc-ai',station,P.join([cs,',',fr?'identifié':'radar contact',...(instruction.length?[',',...instruction]:[])]),
    {to:callsign,purpose:instruction.length?'ai-identified-clearance':'ai-identification'});
  return true;
}

function exchange(c, user, traffic, now) {
  const station = c.current(user);
  const role = station.role;
  const lang = station.lang, fr = lang === 'fr';
  const key = a => contactKey(c,station,a.callsign);
  const pilots = traffic.filter(a => !hasContact(c,station,a.callsign));
  pilots.sort((a,b)=>geo.nm(user,a)-geo.nm(user,b));
  for (const a of pilots) {
    const cs = P.callsign(a.callsign, lang);
    const call=(...parts)=>c.tx('ai',station,P.join([station.name,',',cs,',',...parts]),{from:a.callsign,voiceKey:'pilot-'+a.callsign});
    const control=(...parts)=>c.tx('atc-ai',station,P.join([cs,',',...parts]),{to:a.callsign});
    if(role==='center') {
      if(introduceCenter(c,station,a.callsign,levelParts(a,P,lang),now,[],user))return true;
      continue;
    }
    if(role==='clearance'){
      const dest=a.to && a.to!==a.from ? P.airport(a.to,lang):null;
      if(!dest)continue;
      call(fr?'demandons clairance IFR pour':'request IFR clearance to',dest);
      control(fr?'attendez':'stand by');
    }else{
      const parts=levelParts(a,P,lang);
      const greeting=radioGreeting(user,lang,now);
      if(parts.length || greeting) call(...(greeting?[greeting,...(parts.length?[',']:[])]:[]),...parts);
      else c.tx('ai',station,P.join([station.name,',',cs]),{from:a.callsign,voiceKey:'pilot-'+a.callsign,purpose:'ai-first-contact'});
      control(fr?'identifié':'radar contact');
    }
    // A check-in is ambient radio, not an instruction to an AI aircraft.
    c.aiState.set(key(a),{at:now,count:1});
    return true;
  }
  return false;
}
module.exports = { nearby, exchange, introduceCenter, simulatedGroundExchange };
