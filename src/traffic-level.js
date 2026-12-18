'use strict';
// State derived from MSFS pressure altitude (1013.25 hPa), not geometric height.
// No fallback may manufacture a flight level when this SimVar is unavailable.
function pressureAlt(value) {
  return Number.isFinite(value) && value>=-2000 && value<=65000 ? value : null;
}

function trackLevel(previous, value, verticalSpeed, now) {
  const alt=pressureAlt(value);
  if(alt===null || !Number.isFinite(now))return null;
  const recent=previous && now>previous.at && now-previous.at<=4500;
  let anchor=recent ? previous.anchor : {alt,at:now};
  const elapsed=now-anchor.at;
  const trend=elapsed>=2500 ? (alt-anchor.alt)*60000/elapsed : (recent ? previous.trend : null);
  if(elapsed>=5500)anchor={alt,at:now};
  const rate=Number.isFinite(verticalSpeed) && Math.abs(verticalSpeed)<=10000 ? verticalSpeed : null;
  const corroborated=trend!==null ? trend : rate;
  let motion='unknown';
  if(Math.abs(corroborated ?? 0)>=300)motion=corroborated>0?'climb':'descend';
  else if(Math.abs(rate ?? 0)>=400)motion=rate>0?'climb':'descend';
  else if(trend!==null && Math.abs(trend)<=200 && (rate===null || Math.abs(rate)<=250))motion='holding';
  const nominal=Math.round(alt/1000)*1000;
  const stableSince=motion==='holding' && Math.abs(alt-nominal)<=120
    ? (recent && previous.nominal===nominal && previous.stableSince!=null ? previous.stableSince : now) : null;
  return {alt,at:now,anchor,trend,motion,nominal,stableSince,
    stableLevel:stableSince!==null && now-stableSince>=8000 ? nominal : null};
}

function levelParts(a,P,lang) {
  const t=a.levelState;
  const value=pressureAlt(a.pressureAlt);
  if(!t || value===null || value<18000)return [];
  const fr=lang==='fr';
  if(t.motion==='holding' && t.stableLevel!=null && Math.abs(value-t.stableLevel)<=120)
    return [P.level(Math.round(t.stableLevel/100),lang)];
  if(t.motion==='climb' || t.motion==='descend'){
    const parts=[fr?'passons':'passing',P.level(Math.round(value/100),lang)];
    const assigned=pressureAlt(a.assignedPressureAlt);
    const valid=assigned!==null && assigned>=18000 &&
      (t.motion==='climb' ? assigned-value>120 : value-assigned>120);
    if(valid)parts.push(',',t.motion==='climb' ? (fr?'en montée vers':'climbing to') : (fr?'en descente vers':'descending to'),
      P.level(Math.round(assigned/100),lang));
    return parts;
  }
  return [];
}

module.exports={pressureAlt,trackLevel,levelParts};
