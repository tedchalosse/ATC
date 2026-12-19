'use strict';
const P=require('./phrases');
const active=ctl=>!!(ctl?.plan&&ctl.station==='center'&&ctl.phaseIs('cruise','climb')&&ctl.settings?.hearOthers&&
  !ctl.expect&&!ctl.flags?.needCheckin);
const valid=(callsign,target,current)=>/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(callsign||'')&&
  Number.isFinite(target)&&target>=1000&&target<=65000&&target%100===0&&
  Number.isFinite(current)&&Math.abs(target-current)>=100;
function createCruiseRadio(getController,getUser){
  function sameStation(a,b){return a&&b&&a.station===b.name&&a.freq===b.freq&&a.role===b.role;}
  function announce(callsign,target,current){
    const c=getController();
    if(!active(c)||!valid(callsign,target,current))return false;
    const s=c.current(getUser()),fr=s.lang==='fr';
    const text=P.join([P.callsign(callsign,s.lang),',',target>current?(fr?'montez':'climb'):(fr?'descendez':'descend'),P.level(Math.round(target/100),s.lang)]);
    c.tx('atc-ai',s,text,{to:callsign});
    return {plan:c.plan,station:s.name,freq:s.freq,role:s.role};
  }
  function readback(callsign,target,initial,context){
    const c=getController();
    if(!active(c)||!context||context.plan!==c.plan||!valid(callsign,target,initial))return false;
    const s=c.current(getUser()),fr=s.lang==='fr';
    if(!sameStation(context,s))return false;
    const text=P.join([target>initial?(fr?'montons':'climbing to'):(fr?'descendons':'descending to'),
      P.level(Math.round(target/100),s.lang),',',P.callsign(callsign,s.lang)]);
    c.tx('ai',s,text,{from:callsign,voiceKey:callsign,purpose:'verified-ai-readback'});
    return true;
  }
  return {announce,readback};
}
module.exports={active,createCruiseRadio};
