'use strict';

// Détection dans MSFS seulement. Aucun bouton, aucun cap ni altitude de
// procédure ne sont déduits d'une montée. On confirme une inversion durable
// de la trajectoire après une finale établie, jamais un échantillon isolé.
const MAX_GAP=6500, MAX_AGE=5000, ARM_AGL=2200, GROUND_COOLDOWN=12000;
function observe(state = {}, user, now, establishedFinal) {
  const at=user?.at ?? user?.seenAt;
  if (!Number.isFinite(at) || !Number.isFinite(now) || at>now || now-at>MAX_AGE ||
      Number.isFinite(state.at) && at<=state.at) return {state};
  if (user.onGround===true) return {state:{at,groundAt:at}};
  const groundAt=state.groundAt;
  if (user.onGround!==false || ![user.ialt,user.agl,user.gs].every(Number.isFinite) ||
      user.agl<0 || user.gs<45 || (Number.isFinite(groundAt) && at-groundAt<GROUND_COOLDOWN))
    return {state:{at,groundAt}};
  // La distance à la piste n'est plus une condition après le début du virage.
  const prior=at-state.at<=MAX_GAP ? state : {};
  const dat=at-prior.at;
  const next={at,groundAt,alt:user.ialt};
  if (!Number.isFinite(dat) || !Number.isFinite(prior.alt) || !dat)
    return {state:next};
  const delta=user.ialt-prior.alt, fpm=delta*60000/dat;
  if (Math.abs(fpm)>8000) return {state:next}; // saut / palonnier temps / recalage altimètre
  if (establishedFinal && user.agl<=ARM_AGL && fpm<=-180) {
    const descent=(prior.descent||0)+Math.abs(delta);
    next.descent=descent;
    next.descentSince=prior.descentSince ?? prior.at;
    if (descent>=120 && at-next.descentSince>=3000) {
      next.lowAlt=user.ialt; next.lowAt=at; next.armedUntil=at+24000;
    }
  }
  if (prior.armedUntil>=at && next.armedUntil==null) {
    next.lowAlt=prior.lowAlt;next.lowAt=prior.lowAt;next.armedUntil=prior.armedUntil;
    if (user.ialt<next.lowAlt) { next.lowAlt=user.ialt;next.lowAt=at; }
    if (fpm>=300 && (!Number.isFinite(user.vs) || user.vs>=350)) {
      next.rise=(prior.rise||0)+1;
      next.riseSince=prior.riseSince ?? prior.at;
      if (next.rise>=3 && at-next.riseSince>=4000 && user.ialt-next.lowAlt>=220)
        return {state:next,detected:{startAlt:next.lowAlt,started:next.riseSince}};
    }
  }
  return {state:next};
}

module.exports={observe};
