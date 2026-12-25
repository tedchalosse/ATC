'use strict';
// Entirely opt-in, transient local terminal burst. No new provider and no default polling change.
const INTERVAL=15000, DURATION=20*60000, RESERVE=100, MAX_REQUESTS=80, DAILY=400;
class TerminalBurst {
  constructor(){this.session=null;this.lastReason='off';this.serial=0;}
  stop(reason='stopped'){if(this.session){this.session=null;this.lastReason=reason;this.serial++;}}
  check(now,used,limited){
    const s=this.session;if(!s)return null;
    if(limited)this.stop('limited');
    else if(now>=s.expires||now<s.started)this.stop('expired');
    else if(s.requests>=MAX_REQUESTS||used>=DAILY-RESERVE)this.stop('reserve');
    return this.session;
  }
  start(icao,key,now,used,limited){
    const current=this.check(now,used,limited);
    if(current)return {ok:current.icao===icao&&current.key===key,reason:'active'};
    if(!/^[A-Z0-9]{4}$/.test(icao||'')||key==null)return {ok:false,reason:'context'};
    if(limited)return {ok:false,reason:'limited'};
    if(!Number.isFinite(used)||used>=DAILY-RESERVE)return {ok:false,reason:'reserve'};
    this.serial++;this.session={icao,key,started:now,expires:now+DURATION,requests:0,id:this.serial};this.lastReason='active';
    return {ok:true,reason:'active'};
  }
  sync(icao,key,now,used,limited){
    const s=this.check(now,used,limited);
    if(s&&(s.icao!==icao||s.key!==key))this.stop('context');
    return this.session;
  }
  active(icao,now,used,limited){const s=this.check(now,used,limited);return s?.icao===icao?s:null;}
  reserve(icao,now,used,limited){
    const s=this.active(icao,now,used,limited);if(!s)return false;s.requests++;return true;
  }
  view(now,used,limited){
    const s=this.check(now,used,limited);
    return {active:!!s,id:s?.id??null,icao:s?.icao??null,expires:s?.expires??null,
      reason:s?'active':this.lastReason,limited:!!limited,requests:s?.requests??0,maxRequests:MAX_REQUESTS,remainingBudget:Math.max(0,DAILY-RESERVE-used),interval:INTERVAL};
  }
}
module.exports={TerminalBurst,INTERVAL,DURATION,RESERVE,MAX_REQUESTS};
