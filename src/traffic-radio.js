'use strict';
// Échanges simulés à partir des positions des avions suivis. Aucun ordre envoyé au simulateur.
const geo = require('./geo');
const P = require('./phrases');

function nearby(c, user, now) {
  const role = c.station;
  const apt = c.aptFor(c.stationAptKey || 'dep');
  const out = [];
  for (const a of c.aircraft || []) {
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

function exchange(c, user, traffic, now) {
  const station = c.current(user);
  const role = station.role;
  const lang = station.lang, fr = lang === 'fr';
  const channel = role + '/' + station.name + '/' + station.freq;
  const key = a => channel + '/' + a.callsign;
  const recent = a => c.aiState.get(key(a)) || { at: 0, count: 0 };
  const pilots = traffic.filter(a => !recent(a).transfer && (!recent(a).count || now - recent(a).at >= 125000));
  pilots.sort((a, b) => recent(a).at - recent(b).at || geo.nm(a, user) - geo.nm(b, user));
  for (const a of pilots) {
    const prev = recent(a);
    const cs = P.callsign(a.callsign, lang);
    const pilot = (...words) => c.tx('ai', station, P.join(words), { from: a.callsign, voiceKey: 'pilot-' + a.callsign });
    const control = (...words) => c.tx('atc-ai', station, P.join([cs, ',', ...words]), { to: a.callsign });
    const request = (...words) => pilot(station.name, ',', cs, ',', ...words);
    const transfer = next => {
      if (!next?.name || (next.freq === station.freq && next.name === station.name)) return false;
      const freq = next.freq ? P.freq(next.freq, lang) : '';
      control(fr ? 'contactez' : 'contact', next.name, freq);
      pilot(next.name, freq, ',', cs);
      return true;
    };
    const alt = a.alt >= 10000 ? P.level(Math.round(a.alt / 100), lang) : P.altitude(Math.round(a.alt / 100) * 100, lang);
    const inbound = a.to && a.to === c.arr?.icao;
    const nearArrival = inbound && geo.nm(a, c.arr) < 70;
    const climbing = a.cruise && a.cruise > a.alt + 1500 && !nearArrival;
    let sent = false;
    if (role === 'clearance') {
      if (prev.count) continue;
      // Un echange IFR complet pour les avions IA : demande, autorisation et
      // collationnement. Ne pas utiliser le niveau de vol du pilote humain.
      const runway = c.depRwy?.name || c.plan?.origin?.runway || null;
      const destination = a.to && a.to !== a.from ? a.to : null;
      const airportDestination = destination ? P.airport(destination, lang) : null;
      if (!runway || !destination) continue; // ne pas inventer une clairance incomplete
      let hash = 7;
      for (const char of String(a.callsign + a.from + destination)) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
      const squawk = String(1 + hash % 7) + [3, 6, 9].map(shift => String((hash >>> shift) & 7)).join('');
      const rwy = P.runway(runway, lang);
      const code = P.squawk(squawk, lang);
      request(fr ? 'demandons clairance IFR pour' : 'request IFR clearance to', airportDestination);
      control(fr ? 'autorise vers' : 'cleared to', airportDestination, ',',
        fr ? 'depart radar' : 'radar vectors departure', ',',
        fr ? 'piste' : 'runway', rwy, ',',
        fr ? 'montee initiale 5000 pieds' : 'initial climb 5000 feet', ',',
        fr ? 'transpondeur' : 'squawk', code);
      pilot(fr ? 'autorise vers' : 'cleared to', airportDestination, ',',
        fr ? 'depart radar' : 'radar vectors departure', ',',
        fr ? 'piste' : 'runway', rwy, ',',
        fr ? 'montee initiale 5000 pieds' : 'initial climb 5000 feet', ',',
        fr ? 'transpondeur' : 'squawk', code, ',', cs);
    } else {
      if (role === 'approach' && a.alt - (c.arr?.alt || 0) < 4000 && geo.nm(a, c.arr) < 14)
        sent = transfer(c.stationInfo('tower', 'arr', a));
      if (role === 'departure' && a.alt > 10500)
        sent = transfer(c.stationInfo('center', null, a));
      if (role === 'center' && nearArrival && a.alt < 16000)
        sent = transfer(c.stationInfo('approach', 'arr', a));
      if (!sent && (nearArrival || role === 'approach') && a.alt > 7000 && !prev.descent) {
        prev.descent = true;
        request(fr ? 'prêts pour la descente' : 'ready for descent');
        control(fr ? 'reçu, prévoyez la descente dans deux minutes' : 'roger, expect descent in two minutes');
      } else if (!sent && climbing && !prev.climb) {
        prev.climb = true;
        const target = P.level(Math.round(a.cruise / 100), lang);
        request(fr ? 'demandons montée' : 'request climb', target);
        control(fr ? 'montée approuvée' : 'climb', target);
        pilot(fr ? 'montons' : 'climbing', target, ',', cs);
      } else if (!sent) {
        if (prev.count) continue;
        request(fr ? 'bonjour' : 'good day', alt);
        control(fr ? 'identifié' : 'radar contact');
      }
    }
    c.aiState.set(key(a), { ...prev, at: now, count: prev.count + 1, transfer: sent });
    return true;
  }
  return false;
}
module.exports = { nearby, exchange };
