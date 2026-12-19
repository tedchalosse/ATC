'use strict';
const P=require('./phrases');
const {introduceCenter}=require('./traffic-radio');
const {levelParts}=require('./traffic-level');
const active=ctl=>!!(ctl?.plan&&ctl.station==='center'&&ctl.phaseIs('cruise','climb')&&ctl.settings?.hearOthers&&
  !ctl.expect&&!ctl.flags?.needCheckin);
const valid=(callsign,target,current)=>/^[A-Z]{3}[0-9][A-Z0-9]{0,4}$/.test(callsign||'')&&
  Number.isFinite(target)&&target>=1000&&target<=65000&&target%100===0&&
  Number.isFinite(current)&&Math.abs(target-current)>=100;
function createCruiseRadio(getController,getUser,getRadioEpoch=()=>0){
  function sameStation(a,b){return a&&b&&a.station===b.name&&a.freq===b.freq&&a.role===b.role;}
  function announce(callsign,target,current){
    const c=getController();
    if(!active(c)||!valid(callsign,target,current))return false;
    const s=c.current(getUser()),fr=s.lang==='fr';
    const instruction=[target>current?(fr?'montez':'climb'):(fr?'descendez':'descend'),P.level(Math.round(target/100),s.lang)];
    const now=c.now();
    const contact=c.aircraft?.find(a=>a.callsign===callsign&&Number.isFinite(a.seenAt)&&now-a.seenAt>=0&&now-a.seenAt<=8000);
    const report=contact?levelParts(contact,P,s.lang):[];
    if(!introduceCenter(c,s,callsign,report.length?report:[P.level(Math.round(current/100),s.lang)],now,instruction,getUser()))
      c.tx('atc-ai',s,P.join([P.callsign(callsign,s.lang),',',...instruction]),{to:callsign,purpose:'ai-clearance'});
    return {plan:c.plan,station:s.name,freq:s.freq,role:s.role,centerAt:c.centerAt,radioEpoch:getRadioEpoch(),callsign,target};
  }
  function readback(callsign,target,initial,context){
    const c=getController();
    if(!active(c)||!context||context.plan!==c.plan||!valid(callsign,target,initial))return false;
    const s=c.current(getUser()),fr=s.lang==='fr';
    if(!sameStation(context,s)||context.centerAt!==c.centerAt||context.radioEpoch!==getRadioEpoch()||
      context.callsign!==callsign||context.target!==target||context.acknowledged)return false;
    context.acknowledged=true;
    const text=P.join([target>initial?(fr?'montons':'climbing to'):(fr?'descendons':'descending to'),
      P.level(Math.round(target/100),s.lang),',',P.callsign(callsign,s.lang)]);
    c.tx('ai',s,text,{from:callsign,voiceKey:callsign,purpose:'verified-ai-readback'});
    return true;
  }
  return {announce,readback};
}
module.exports={active,createCruiseRadio};
