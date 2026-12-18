'use strict';
const P=require('./phrases');
const {pressureAlt}=require('./traffic-level');

// Le premier appel reflète le dernier état mesuré, jamais le niveau du plan.
function checkinLevel(user, clearedLevel, clearedFt, lang, now) {
  if(!user || user.onGround || (Number.isFinite(user.at) &&
      (user.at>now+1000 || now-user.at>6000)))return '';
  const fr=lang==='fr';
  const p=pressureAlt(user.pressureAlt);
  const ownAlt=Number.isFinite(user.ialt)&&user.ialt>=-1500&&user.ialt<=65000?user.ialt:null;
  const targetFl=Number.isInteger(clearedLevel)&&clearedLevel>=10&&clearedLevel<=650?clearedLevel:null;
  const targetFt=targetFl!==null?targetFl*100:Number.isFinite(clearedFt)&&clearedFt>=0&&clearedFt<=65000?clearedFt:null;
  // Une clairance en niveau utilise 1013.25 hPa. Ne jamais substituer le QNH.
  const currentFl=targetFl!==null || (p!==null && p>=18000);
  const current=currentFl?p:ownAlt;
  if(current===null || (currentFl&&current<1000))return '';
  const rounded=Math.round(current/100)*100;
  const cur=currentFl?P.level(rounded/100,lang).text:P.altitude(rounded,lang).text;
  if(targetFt===null || (currentFl===(targetFl!==null)&&Math.abs(current-targetFt)<50))return cur;
  const assigned=targetFl!==null?P.level(targetFl,lang).text:P.altitude(targetFt,lang).text;
  if(currentFl!==(targetFl!==null) && Math.abs(current-targetFt)<150)
    return cur+', '+(fr?'autorisé':'cleared')+' '+assigned;
  if(Number.isFinite(user.vs)&&Math.abs(user.vs)<=10000) {
    if(user.vs>=300&&targetFt>current)return (fr?'passons ':'passing ')+cur+', '+(fr?'montons ':'climbing to ')+assigned;
    if(user.vs<=-300&&targetFt<current)return (fr?'passons ':'passing ')+cur+', '+(fr?'descendons ':'descending to ')+assigned;
  }
  return cur+', '+(fr?'autorisé':'cleared')+' '+assigned;
}
module.exports={checkinLevel};
