'use strict';
// Phraséologie : ce que disent les contrôleurs et les pilotes, en français et en anglais.
// Chaque message a deux formes : « text » (affiché, chiffres compacts) et « say » (prononcé, chiffres un par un).

// Annuaire FAA embarqué ; les indicatifs locaux/confirmés priment sur les graphies du registre.
const FAA_TELEPHONY = require('./data/faa-telephony.json').designators;
const TELEPHONY = {
  LAT: 'Tricolore', AFR: 'Air France', HOP: 'Air Hop', TVF: 'France Soleil', TRA: 'Transavia', EZY: 'Easy', EJU: 'Alpine', EZS: 'Topswiss',
  RYR: 'Ryanair', VLG: 'Vueling', IBE: 'Iberia', BAW: 'Speedbird', SHT: 'Shuttle', VIR: 'Virgin', DLH: 'Lufthansa', EWG: 'Eurowings',
  SWR: 'Swiss', AUA: 'Austrian', BEL: 'Beeline', KLM: 'KLM', SAS: 'Scandinavian', FIN: 'Finnair', TAP: 'Air Portugal', ITY: 'Itarrow',
  LOT: 'Lot', TOM: 'Tomson', CFG: 'Condor', WZZ: 'Wizz Air', NAX: 'Nor Shuttle', NOZ: 'Nordic', AEA: 'Europa', AEE: 'Aegean', THY: 'Turkish', PGT: 'Sunturk', SXS: 'SunExpress',
  UAE: 'Emirates', QTR: 'Qatari', ETD: 'Etihad', RAM: 'Royal Air Maroc', DAH: 'Air Algérie', TAR: 'Tunair', AAL: 'American', DAL: 'Delta',
  UAL: 'United', ACA: 'Air Canada', TSC: 'Air Transat', FDX: 'FedEx', UPS: 'UPS', DHK: 'World Express', CLX: 'Cargolux', FWI: 'French West',
  CRL: 'Corsair', FBU: 'French Bee', VOE: 'Volotea', CCM: 'Corse', EXS: 'Channex'
};

const FR_DIGITS = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf'];
const EN_DIGITS = ['zero', 'one', 'two', 'tree', 'four', 'fife', 'six', 'seven', 'eight', 'niner'];
const digits = (s, lang) => String(s).replace(/\D/g, '').split('').map((d) => (lang === 'fr' ? FR_DIGITS : EN_DIGITS)[+d]).join(' ');

// « 1204 » → français « douze zéro quatre », anglais « one two zero four »
function flightNumber(n, lang) {
  const raw = String(n || '0');
  // Respecter les zéros significatifs transmis dans l’indicatif ADS-B (ex. GFA003).
  if (raw.length > 1 && raw.startsWith('0')) return lang === 'fr' ? digits(raw,'fr') : digits(raw,'en').replace(/tree/g,'three').replace(/fife/g,'five').replace(/niner/g,'nine');
  const s = raw;
  if (lang !== 'fr') return digits(s, 'en').replace(/tree/g, 'three').replace(/fife/g, 'five').replace(/niner/g, 'nine');
  if (s.length === 4 && s[2] !== '0') return `${+s.slice(0, 2)} ${+s.slice(2)}`;
  if (s.length === 4) return `${+s.slice(0, 2)} ${digits(s.slice(2), 'fr')}`;
  if (s.length === 3) return `${digits(s[0], 'fr')} ${+s.slice(1) < 10 ? digits(s.slice(1), 'fr') : +s.slice(1)}`;
  return s;
}

function callsign(cs, lang) {
  const code = String(cs || '').toUpperCase();
  const m = /^([A-Z]{3})([0-9][A-Z0-9]{0,5})$/.exec(code);
  if (!m) return { text: cs, say: String(cs || '').split('').join(' ') };
  const company = TELEPHONY[m[1]] || FAA_TELEPHONY[m[1]];
  const name = company || m[1].split('').join(' ');
  const spokenName = company || m[1].split('').map(letter=>ICAO_ALPHABET[letter]).join(' ');
  const plain = /^(\d{1,4})([A-Z]{0,2})$/.exec(m[2]);
  const spoken = plain ? flightNumber(plain[1],lang)+(plain[2] ? ' '+plain[2].split('').map(letter=>ICAO_ALPHABET[letter]).join(' ') : '') :
    m[2].split('').map(ch=>/\d/.test(ch)?digits(ch,lang):ICAO_ALPHABET[ch]).join(' ');
  return { text: `${name} ${m[2]}`, say: `${spokenName} ${spoken}` };
}

// Keep machine-readable readback constraints internal to the controller, not to the
// radio/audio payload or the existing {text, say} public shape.
function readbackPart(phrase, required) {
  return Object.defineProperty(phrase, 'readback', {value:required});
}

const DES = { L: ['gauche', 'left'], R: ['droite', 'right'], C: ['centre', 'center'] };
function runway(r, lang) {
  const m = /^(\d{2})([LRC]?)$/.exec(String(r || ''));
  if (!m) return { text: r, say: r };
  const fr = lang === 'fr';
  const say = (fr ? `${+m[1]}` : digits(m[1], 'en')) + (m[2] ? ' ' + DES[m[2]][fr ? 0 : 1] : '');
  return readbackPart({ text: m[1] + m[2], say }, { kind:'runway', runway:m[1]+m[2] });
}
function level(fl, lang) {
  const fr = lang === 'fr';
  return readbackPart({ text: (fr ? 'niveau ' : 'flight level ') + fl, say: (fr ? 'niveau ' : 'flight level ') + digits(String(fl), lang) }, {kind:'fl', fl:Number(fl)});
}
function altitude(ft, lang) {
  const fr = lang === 'fr';
  const t = ft >= 1000 ? `${ft / 1000 === Math.round(ft / 1000) ? (ft / 1000) + (fr ? ' mille' : ' thousand') : ft}` : String(ft);
  return readbackPart({ text: `${ft} ft`, say: `${t} ${fr ? 'pieds' : 'feet'}` }, {kind:'alt', ft:Number(ft)});
}
function freq(mhz, lang) {
  const full = Number(mhz).toFixed(3);
  const s = Math.round(Number(mhz) * 1000) % 25 === 0 ? full.replace(/0$/, '') : full;
  const [a, b] = s.split('.');
  const fr = lang === 'fr';
  return { text: s, say: fr ? `${+a} décimale ${digits(b, 'fr')}` : `${digits(a, 'en')} decimal ${digits(b, 'en')}` };
}
const squawk = (code, lang) => readbackPart({ text: String(code), say: digits(code, lang) }, {kind:'squawk', code:String(code)});
const wind = (w, lang) => {
  if (!w || w.kt < 3) return { text: lang === 'fr' ? 'vent calme' : 'wind calm', say: lang === 'fr' ? 'vent calme' : 'wind calm' };
  const dir = String(Math.round(w.dir / 10) * 10 || 360).padStart(3, '0');
  const kt = Math.round(w.kt);
  return lang === 'fr' ? { text: `vent ${dir}° ${kt} kt`, say: `vent ${digits(dir, 'fr')} degrés, ${kt} nœuds` }
    : { text: `wind ${dir} at ${kt}`, say: `wind ${digits(dir, 'en')} degrees, ${digits(kt, 'en')} knots` };
};

// Aéroports pour la phraséologie vocale : le code ICAO reste affiché,
// mais la voix prononce la ville. Pour un code inconnu, épeler en alphabet OACI.
const BUNDLED_AIRPORTS = require('./data/vols.json').airports;
const AIRPORT_NAMES = {
  LEBL: ['Barcelone', 'Barcelona'], LEMD: ['Madrid', 'Madrid'],
  LFPG: ['Paris Charles de Gaulle', 'Paris Charles de Gaulle'],
  LFPO: ['Paris Orly', 'Paris Orly'], LFML: ['Marseille', 'Marseille'],
  LFBD: ['Bordeaux', 'Bordeaux'], LFBO: ['Toulouse', 'Toulouse'],
  EGLL: ['Londres Heathrow', 'London Heathrow'], EGKK: ['Londres Gatwick', 'London Gatwick'],
  EHAM: ['Amsterdam', 'Amsterdam'], EDDF: ['Francfort', 'Frankfurt'],
  LSZH: ['Zurich', 'Zurich'], LSGG: ['Genève', 'Geneva'],
  KJFK: ['New York Kennedy', 'New York Kennedy'], KLAX: ['Los Angeles', 'Los Angeles'],
  KSFO: ['San Francisco', 'San Francisco'], LIRF: ['Rome Fiumicino', 'Rome Fiumicino']
};
const ICAO_ALPHABET = { A:'Alpha',B:'Bravo',C:'Charlie',D:'Delta',E:'Echo',F:'Foxtrot',G:'Golf',H:'Hotel',I:'India',J:'Juliett',K:'Kilo',L:'Lima',M:'Mike',N:'November',O:'Oscar',P:'Papa',Q:'Quebec',R:'Romeo',S:'Sierra',T:'Tango',U:'Uniform',V:'Victor',W:'Whiskey',X:'X-ray',Y:'Yankee',Z:'Zulu' };
function airport(icao, lang) {
  const code = String(icao || '').toUpperCase();
  const names = AIRPORT_NAMES[code];
  const bundled = BUNDLED_AIRPORTS[code];
  // Le programme intégré contient les noms de 119 aéroports. Utiliser la ville
  // plutôt que faire épeler quatre lettres à la synthèse vocale.
  const readable = names ? names[lang === 'fr' ? 0 : 1] :
    (bundled && (bundled.city || bundled.name));
  return { text: code, say: readable ||
    [...code].map(c => ICAO_ALPHABET[c] || c).join(' ') };
}

// Préparer la voix d'un texte radio sans modifier la transcription affichée.
// Ne remplacer que les identifiants OACI connus, jamais les SID, caps ou autres groupes.
function spokenAirports(text, lang, extras = []) {
  const known = new Map(Object.keys(BUNDLED_AIRPORTS).map(code => [code, airport(code, lang).say]));
  for (const code of Object.keys(AIRPORT_NAMES)) known.set(code, airport(code, lang).say);
  for (const item of extras) {
    if (!item || !/^[A-Z]{4}$/.test(String(item.icao || '').toUpperCase())) continue;
    const code = String(item.icao).toUpperCase();
    if (known.has(code)) continue;
    const raw = String(item.city || item.name || '').trim().replace(/[-–].*$/, '').trim();
    if (raw && raw.toUpperCase() !== code && !/^[A-Z0-9]{4}$/.test(raw)) known.set(code,raw);
  }
  return String(text || '').replace(/\b[A-Z]{4}\b/g, code => known.get(code) || code);
}

// Assemble des morceaux { text, say } ou des chaînes en un message
function join(parts, sep) {
  const s = sep == null ? ' ' : sep;
  return {
    text: parts.filter((p) => p != null && p !== '').map((p) => (typeof p === 'string' ? p : p.text)).join(s).replace(/\s+,/g, ',').replace(/\s{2,}/g, ' ').trim(),
    say: parts.filter((p) => p != null && p !== '').map((p) => (typeof p === 'string' ? p : p.say)).join(s).replace(/\s+,/g, ',').replace(/\s{2,}/g, ' ').trim()
  };
}

const ROLE = {
  clearance: ['Prévol', 'Delivery'], ground: ['Sol', 'Ground'], tower: ['Tour', 'Tower'], departure: ['Départ', 'Departure'],
  approach: ['Approche', 'Approach'], center: ['Contrôle', 'Control']
};
// « DE GAULLE TOWER » / « Paris Charles de Gaulle Airport » → « De Gaulle »
function stationBase(name) {
  const s = String(name || '').replace(/\b(TOWER|TWR|GROUND|GND|SOL|TOUR|APPROACH|APP|APPROCHE|DELIVERY|DEL|CLEARANCE|CLR|PREVOL|PRÉVOL|DEPARTURE|DEP|DEPART|ATIS|INFO|RADIO|DIRECTOR|RADAR|CENTRE|CENTER|CONTROL|CONTRÔLE|AIRPORT|AÉROPORT|AEROPORT|INTERNATIONAL|INTL|INT'L|REGIONAL)\b/gi, ' ')
    .replace(/[-–/()]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = s.split(' ').filter(Boolean);
  const keep = words.length > 2 ? words.slice(-2) : words;
  return keep.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}
function station(base, role, lang) { return `${base} ${ROLE[role][lang === 'fr' ? 0 : 1]}`.trim(); }

// Le pilote confirme les actions. Les salutations et l'identification radar restent au contrôleur.
function pilotReadback(text, lang) {
  const parts = text.split(/,\s*/).filter(p => !/^(?:identifié|radar contact)$/i.test(p.trim()));
  if (lang !== 'fr') return parts.join(', ');
  return parts.map(part => part
    .replace(/^descendez à votre discrétion\b/i, 'descendons à notre discrétion')
    .replace(/^descendez\b/i, 'descendons')
    .replace(/^montez\b/i, 'montons')
    .replace(/^maintenez votre\b/i, 'maintenons notre')
    .replace(/^maintenez\b/i, 'maintenons')
    .replace(/^prenez le cap\b/i, 'cap')
    .replace(/^interceptez\b/i, 'interceptons')
    .replace(/^franchissez\b/i, 'franchissons')
    .replace(/^roulez\b/i, 'roulons')
    .replace(/^dégagez\b/i, 'dégageons')
    .replace(/^attendez\b/i, 'attendons')).join(', ');
}

module.exports = { TELEPHONY, digits, flightNumber, callsign, runway, level, altitude, freq, squawk, wind, airport, spokenAirports, join, stationBase, station, pilotReadback, ROLE };
