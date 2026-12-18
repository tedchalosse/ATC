'use strict';
// Comprend ce que dit le pilote (au clavier ou à la voix), en français ou en anglais,
// et le range dans une intention : demande de clearance, repoussage, roulage, prêt au départ,
// demande de niveau, de descente, « répétez », ou collationnement (on répète l'instruction).

const WORD_NUM = {
  zero: 0, zéro: 0, one: 1, un: 1, une: 1, two: 2, deux: 2, three: 3, tree: 3, trois: 3, four: 4, quatre: 4, five: 5, fife: 5, cinq: 5,
  six: 6, seven: 7, sept: 7, eight: 8, huit: 8, nine: 9, niner: 9, neuf: 9
};

function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[’']/g, ' ').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

// « trois cinq zéro » → « 350 » (chiffres dits un par un, collés)
function wordsToDigits(s) {
  return s.split(' ').map((w) => (w in WORD_NUM ? String(WORD_NUM[w]) : w)).join(' ').replace(/\b(\d) (?=\d\b)/g, '$1');
}

// niveau demandé : « FL370 », « niveau 370 », « flight level three seven zero », « 37 000 pieds »
function requestedLevel(t) {
  let m = /\b(?:fl|niveau|level|flight level) ?(\d{2,3})\b/.exec(t);
  if (m) return +m[1];
  m = /\b(\d{2})(?: ?000| mille| thousand)\b/.exec(t);
  if (m && +m[1] >= 10) return +m[1] * 10;
  return null;
}

const has = (t, ...words) => words.some((w) => new RegExp('\\b' + w + '\\b').test(t));

function runwayRequested(t) {
  const match=/\b(?:piste|runway) (?:la )?(0?[1-9]|[12]\d|3[0-6])(?: *(left|right|centre|center|gauche|droite|[lcr]))?(?=\b)/.exec(t);
  if (!match) return null;
  const side={left:'L',right:'R',centre:'C',center:'C',gauche:'L',droite:'R',l:'L',c:'C',r:'R'}[match[2]] || '';
  return String(+match[1]).padStart(2,'0')+side;
}

function directRequested(t) {
  // Accepte un identifiant écrit par le pilote ou épelé (lettres seules ou OACI).
  const m=/\b(?:direct(?:e|ement)?(?: vers| to| sur)?)[ ,]+(.+)$/.exec(t);
  if (!m) return null;
  // Seul le début de la requête est un identifiant ; jamais le reste de la phrase.
  const nato='alpha bravo charlie delta echo foxtrot golf hotel india juliet juliett kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey whisky xray yankee zulu'.split(' ');
  const words=m[1].split(' '), letters=[];
  for(const word of words){
    if(nato.includes(word) || /^[a-z0-9]$/.test(word)) letters.push(word[0]);
    else break;
  }
  if(letters.length>=2 && letters.length<=7) return letters.join('').toUpperCase();
  const word=words[0];
  return /^[a-z][a-z0-9]{1,6}$/.test(word) && !/^(?:merci|please|autorise|cleared|tricolore|air|airport|point|waypoint)$/.test(word)
    ? word.toUpperCase() : null;
}

function parse(raw) {
  const t0 = norm(raw);
  const t = wordsToDigits(t0);
  const out = { text: raw, norm: t, intent: 'readback', level: requestedLevel(t), numbers: (t.match(/\d+/g) || []) };
  if (!t) { out.intent = 'none'; return out; }
  if (has(t, 'repetez', 'repeter', 'redis(?:ez)?', 'say again', 'repeat', 'pardon')) out.intent = 'sayagain';
  else if (/\b(confirm(?:ez|er)?|confirmation)\b/.test(t) && /\b(niveau|altitude|level)\b/.test(t)) out.intent = 'confirmlevel';
  else if (has(t, 'radio check', 'essai radio')) out.intent = 'radiocheck';
  else if (/\b(unable|cannot|can t|impossible|incapable|ne (?:pouvons|peux|peut) pas)\b/.test(t) &&
    /\b(speed|vitesse|knots?|noeuds?)\b/.test(t)) out.intent='unablespeed';
  else if (/\b(?:demand\w*|request\w*|est il possible|possible d avoir|peut on|pouvons nous|can we|could we|would like)\b/.test(t) &&
    /\b(?:direct|directe|directement)\b/.test(t)) {
    out.intent='requestdirect'; out.fix=directRequested(t);
  } else if (/\b(?:demand\w*|request\w*|est il possible|possible d avoir|peut on|pouvons nous|can we|could we|would like|prefererions)\b/.test(t) &&
    /\b(?:piste|runway)\b/.test(t) && (runwayRequested(t) || /\b(?:autre|different|another|alternate|changer|change)\b/.test(t))) {
    out.intent='requestrunway'; out.runway=runwayRequested(t);
  }
  else if (/(clearance|clairance|autorisation|ifr|plan de vol)/.test(t) && has(t, 'demand\\w*', 'request\\w*', 'pret a copier', 'ready to copy', 'pour', 'to')) out.intent = 'clearance';
  else if (/(repouss|push ?back|mise en route|start ?up|startup|demarr)/.test(t) && !has(t, 'approved', 'approuve', 'autorise')) out.intent = 'pushback';
  else if (/(rouler|roulage|taxi)/.test(t) && has(t, 'demand\\w*', 'request\\w*', 'pret\\w*', 'ready', 'pour rouler', 'for taxi')) out.intent = 'taxi';
  else if (/(pret au depart|pret pour le depart|pret au decollage|ready for departure|ready for take ?off|ready to go|pret pour decoller)/.test(t)) out.intent = 'ready';
  else if (/(demand\w*|request\w*) (la |une )?(descente|descent|descendre)|(prets? (a|pour) (la )?descen)|ready for descent|request (?:further )?descent|demand\w* (?:la )?poursuite de (?:la )?descente/.test(t)) out.intent = 'descent';
  else if (out.level && has(t, 'demand\\w*', 'request\\w*', 'requesting', 'souhait\\w*', 'aimerions')) out.intent = 'level';
  else if (/(avec vous|with you|bonjour|hello|good (morning|afternoon|evening)|bonsoir)/.test(t) && !/(roulons|taxi to|monte|climb|descend)/.test(t)) out.intent = 'checkin';
  else if (/(degageons|piste degagee|runway vacated|vacated)/.test(t)) out.intent = 'vacated';
  else if (/(remise de gaz|go ?around|remettons les gaz)/.test(t)) out.intent = 'goaround';
  return out;
}

// Le collationnement contient-il les éléments importants ? (chiffres de piste, niveau, transpondeur, fréquence)
function readbackOk(parsed, required) {
  if (!required || !required.length) return true;
  // « trois mille pieds » devient « 3000 pieds » pour collationner une altitude chiffrée.
  const normalized = parsed.norm.replace(/\b(\d+) (?:mille|thousand)\b/g, (_, n) => String(+n * 1000))
    .replace(/\bmille (?:pieds|ft)\b/g, '1000 pieds');
  const t = normalized.replace(/\s/g, '');
  if (!/\d/.test(t)) return true; // « bien reçu » sans chiffres : on accepte
  return required.every((r) => {
    const k = String(r).toLowerCase().replace(/[^0-9a-z]/g, '');
    const d = k.replace(/\D/g, '');
    if (/^\d{4,5}$/.test(k)) return (normalized.match(/\d+/g) || []).includes(k);
    return t.includes(k) || (d && t.includes(d)) || (k.endsWith('l') && t.includes(d + 'gauche')) || (k.endsWith('r') && t.includes(d + 'droite')) ||
      (k.endsWith('l') && t.includes(d + 'left')) || (k.endsWith('r') && t.includes(d + 'right'));
  });
}

// Une montée initiale collationnée doit nommer le niveau (ou l'altitude), pas un
// nombre du transpondeur, de la piste ou de l'indicatif qui lui ressemble.
function initialClimbReadbackOk(parsed, climb) {
  if (!climb) return true;
  const t = parsed.norm;
  const levels = [...t.matchAll(/\b(?:flight level|fl|niveau|level) ?(\d{1,3})\b/g)].map(m=>Number(m[1]));
  const alts = [...t.matchAll(/\b(?:(\d{1,2}) (?:mille|thousand|000)|(\d{4,5})|(mille)) (?:pieds|feet|foot|ft)\b/g)]
    .map(m => m[1] ? Number(m[1])*1000 : m[2] ? Number(m[2]) : 1000);
  const values = climb.kind==='fl' ? levels : alts;
  const expected = climb.kind==='fl' ? climb.fl : climb.ft;
  return values.length>0 && values.every(value=>value===expected) && (climb.kind==='fl' ? !alts.length : !levels.length);
}

module.exports = { parse, readbackOk, initialClimbReadbackOk, norm, wordsToDigits, requestedLevel };
