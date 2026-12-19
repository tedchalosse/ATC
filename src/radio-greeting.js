'use strict';
// Horloge locale à la position du joueur dans MSFS, jamais UTC ni l'heure réelle du PC.
function radioGreeting(user,lang,now) {
  const local=user?.localClock;
  if (!Number.isFinite(now)||!Number.isFinite(local?.at)||!Number.isFinite(local.seconds)||
      local.seconds<0||local.seconds>=86400||now-local.at>6000||local.at-now>1000) return '';
  const h=Math.floor(local.seconds/3600), evening=h>=18||h<6;
  return lang==='fr' ? (evening?'bonsoir':'bonjour') : evening?'good evening':h<12?'good morning':'good afternoon';
}
module.exports={radioGreeting};
