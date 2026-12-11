'use strict';
// ATIS : le message d'information enregistré d'un aéroport (lettre, heure, piste, vent, visibilité,
// nuages, température, QNH, pistes fermées), en français ou en anglais.
const P = require('./phrases');

const LETTERS = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo', 'Lima', 'Mike',
  'November', 'Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Whiskey', 'X-ray', 'Yankee', 'Zulu'];
const NAMES = { FEW: ['quelques nuages', 'few'], SCT: ['nuages épars', 'scattered'], BKN: ['nuages fragmentés', 'broken'], OVC: ['couvert', 'overcast'] };

function hash(s) { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; }

// La lettre change toutes les heures, et aussi quand la piste en service change
class Letters {
  constructor() { this.bump = new Map(); this.lastRwy = new Map(); }
  get(icao, now, runway) {
    const k = String(icao);
    if (runway && this.lastRwy.has(k) && this.lastRwy.get(k) !== runway) this.bump.set(k, (this.bump.get(k) || 0) + 1);
    if (runway) this.lastRwy.set(k, runway);
    const i = (hash(k) + Math.floor(now / 3600000) + (this.bump.get(k) || 0)) % 26;
    return LETTERS[i];
  }
}

// Trouve une lettre d'information dans une phrase (« information Bravo », « info B »)
function letterIn(text) {
  const t = String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const m = /\binfo(?:rmation)?\s+([a-z-]+)/.exec(t);
  if (!m) return null;
  const w = m[1];
  return LETTERS.find((L) => L.toLowerCase() === w || L.toLowerCase().replace('-', '') === w.replace('-', '') || (w.length === 1 && L[0].toLowerCase() === w)) || null;
}

// wx : { wind:{dir,kt,gust,vrb}, temp, dew, qnh, visKm, cavok, clouds }
function build(o) {
  const lang = o.lang === 'fr' ? 'fr' : 'en';
  const fr = lang === 'fr';
  const wx = o.wx || {};
  const hhmm = new Date(o.now).toISOString().slice(11, 16).replace(':', '');
  const parts = [];
  const add = (text, say) => parts.push({ text, say: say == null ? text : say });
  add(fr ? `Ici ${o.name}, information ${o.letter}` : `${o.name} information ${o.letter}`);
  add(fr ? `enregistrée à ${hhmm.slice(0, 2)} heures ${hhmm.slice(2)} UTC` : `time ${hhmm}`, fr ? `enregistrée à ${+hhmm.slice(0, 2)} heures ${+hhmm.slice(2)} UTC` : `time ${P.digits(hhmm, 'en')}`);
  if (o.depRwy && o.arrRwy && o.depRwy !== o.arrRwy) {
    add(fr ? `piste en service au départ ${o.depRwy}, à l’arrivée ${o.arrRwy}` : `departure runway ${o.depRwy}, arrival runway ${o.arrRwy}`,
      fr ? `piste en service au départ ${P.runway(o.depRwy, lang).say}, à l’arrivée ${P.runway(o.arrRwy, lang).say}` : `departure runway ${P.runway(o.depRwy, lang).say}, arrival runway ${P.runway(o.arrRwy, lang).say}`);
  } else if (o.depRwy || o.arrRwy) {
    const r = o.depRwy || o.arrRwy;
    add(fr ? `piste en service ${r}` : `runway in use ${r}`, fr ? `piste en service ${P.runway(r, lang).say}` : `runway in use ${P.runway(r, lang).say}`);
  }
  for (const c of o.closed || []) add(fr ? `piste ${c} fermée` : `runway ${c} closed`, fr ? `piste ${P.runway(c, lang).say} fermée` : `runway ${P.runway(c, lang).say} closed`);
  const w = wx.wind || {};
  if (!wx.wind) { /* météo inconnue : pas de vent annoncé */ } else if (!w.kt || w.kt < 3) add(fr ? 'vent calme' : 'wind calm');
  else {
    const kt = Math.round(w.kt);
    const dir = w.vrb || w.dir == null ? null : String(Math.round(w.dir / 10) * 10 || 360).padStart(3, '0');
    const g = w.gust ? (fr ? `, rafales ${Math.round(w.gust)} nœuds` : `, gusting ${Math.round(w.gust)} knots`) : '';
    if (dir) add(fr ? `vent ${dir} degrés, ${kt} nœuds${g}` : `wind ${dir} degrees, ${kt} knots${g}`, fr ? `vent ${P.digits(dir, 'fr')} degrés, ${kt} nœuds${g}` : `wind ${P.digits(dir, 'en')} degrees, ${kt} knots${g}`);
    else add(fr ? `vent variable, ${kt} nœuds` : `wind variable, ${kt} knots`);
  }
  if (wx.cavok) add('CAVOK', fr ? 'cavok' : 'cav o k');
  else {
    if (wx.visKm != null) add(wx.visKm >= 10 ? (fr ? 'visibilité supérieure à 10 kilomètres' : 'visibility 10 kilometres or more') : (fr ? `visibilité ${wx.visKm} kilomètres` : `visibility ${wx.visKm} kilometres`));
    for (const c of (wx.clouds || []).slice(0, 3)) {
      const n = NAMES[c.cover]; if (!n) continue;
      add(fr ? `${n[0]} à ${c.baseFt} pieds` : `${n[1]} ${c.baseFt} feet`);
    }
  }
  if (wx.temp != null) add(fr ? `température ${wx.temp}${wx.dew != null ? ', point de rosée ' + wx.dew : ''}` : `temperature ${wx.temp}${wx.dew != null ? ', dew point ' + wx.dew : ''}`,
    fr ? `température ${wx.temp < 0 ? 'moins ' + -wx.temp : wx.temp}${wx.dew != null ? ', point de rosée ' + (wx.dew < 0 ? 'moins ' + -wx.dew : wx.dew) : ''}` : `temperature ${wx.temp < 0 ? 'minus ' + -wx.temp : wx.temp}${wx.dew != null ? ', dew point ' + (wx.dew < 0 ? 'minus ' + -wx.dew : wx.dew) : ''}`);
  if (wx.qnh) add(`QNH ${wx.qnh}`, `QNH ${P.digits(String(wx.qnh), lang)}`);
  add(fr ? `accusez réception de l’information ${o.letter} au premier contact` : `advise on initial contact you have information ${o.letter}`);
  return { letter: o.letter, text: parts.map((p) => p.text).join(', ') + '.', say: parts.map((p) => p.say).join('. ') + '.' };
}

module.exports = { LETTERS, Letters, letterIn, build };
