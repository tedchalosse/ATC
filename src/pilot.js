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
    .replace(/œ/g, 'oe').replace(/[’']/g, ' ').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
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

const RUNWAY_DESIGNATOR = '(0?[1-9]|[12]\\d|3[0-6])(?: *(left|right|centre|center|gauche|droite|lima|romeo|charlie|[lcr]))?(?=\\b)';
const RUNWAY_SIDE = {left:'L',right:'R',centre:'C',center:'C',gauche:'L',droite:'R',lima:'L',romeo:'R',charlie:'C',l:'L',c:'C',r:'R'};

function runwayDesignators(text, context = 'piste|runway|ils(?: z| y| x)?') {
  const pattern = new RegExp('\\b(?:' + context + ') (?:la |the )?(?:piste |runway )?' + RUNWAY_DESIGNATOR, 'g');
  return [...text.matchAll(pattern)].map(([, number, side])=>String(+number).padStart(2,'0')+(RUNWAY_SIDE[side]||''));
}

function shortRunwayRequests(t) {
  const pattern = new RegExp('\\b(?:prefer\\w*|souhait\\w*|aimer\\w*|would like|d like|voudr\\w*|request\\w*|demand\\w*|(?:can|could) we (?:get|take|have)) (?:plutot |rather )?(la |the )?' + RUNWAY_DESIGNATOR, 'g');
  return [...t.matchAll(pattern)].filter(([,article,,side])=>article || side)
    .map(([,,number,side])=>String(+number).padStart(2,'0')+(RUNWAY_SIDE[side]||''));
}
function runwayRequested(t) {
  const paired = new RegExp('\\b(?:ou|or) (?:la |the )?' + RUNWAY_DESIGNATOR);
  if (paired.test(t) || /\b(?:ou|or) (?:left|right|centre|center|gauche|droite|lima|romeo|charlie)\b/.test(t)) return null;
  const named = runwayDesignators(t,'piste|runway');
  if (named.length) return named.every(r=>r===named[0]) ? named[0] : null;
  // « on préfère la 34L » / « we'd prefer 34 left ». Short forms must be
  // attached to the request, so a spoken callsign or level is never the runway.
  if (/\b(?:piste|runway)\b/.test(t)) return null;
  const preferred=shortRunwayRequests(t);
  return preferred.length===1 ? preferred[0] : null;
}

// Un champ piste abrégé est autorisé après l'action collationnée, mais
// jamais déduit du transpondeur, d'un indicatif ou d'un niveau identique.
function readbackRunways(t) {
  return runwayDesignators(t,'piste|runway|ils(?: z| y| x)?|(?:point d arret|holding point)|maintenons avant|hold short|autorise (?:au )?(?:decollage|atterrissage)|cleared (?:for takeoff|to land)');
}
function squawks(text) {
  return [...text.matchAll(/\b(?:squawk|transpondeur|code transpondeur) (\d{4})\b/g)].map(([,value])=>value);
}

function headings(text) {
  return [...text.matchAll(/\b(?:cap|heading) (\d{1,3})\b/g)].map(([,value])=>Number(value));
}

function speedUnable(t) {
  if (!/\b(?:unable|cannot|can t|can not|impossible|incapable|(?:ne )?(?:pouvons|peux|peut) pas|trop (?:vite|rapide|lent))\b/.test(t)) return false;
  if (/\b(?:speed|vitesse|knots?|noeuds?|kts?|kias|ias)\b/.test(t)) return true;
  return /\b(?:unable|cannot|can t|can not|impossible|incapable)(?: de| to)?(?: maintenir| maintain)? (?:les |the )?(?:[12]\d{2}|3[0-4]\d|350)\b/.test(t) &&
    !/\b(?:niveau|fl|level|altitude|pieds|feet|ft|heading|cap|runway|piste)\b/.test(t);
}

function directRequested(t) {
  // Accepte un identifiant écrit par le pilote ou épelé (lettres seules ou OACI).
  const m=/\b(?:direct(?:e|ement)?|dct)(?: vers| to| sur)?(?: le point| the waypoint| le waypoint| point| waypoint)?[ ,]+(.+)$/.exec(t);
  if (!m || /\b(?:ou|or)\b/.test(m[1])) return null;
  // Seul le début de la requête est un identifiant ; jamais le reste de la phrase.
  const nato='alpha bravo charlie delta echo foxtrot golf hotel india juliet juliett kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey whisky xray yankee zulu'.split(' ');
  const words=m[1].split(' '), letters=[];
  for(const word of words){
    if(nato.includes(word) || /^[a-z0-9]$/.test(word)) letters.push(word[0]);
    else if (letters.length && /^\d{2,4}$/.test(word)) { letters.push(...word); break; }
    else break;
  }
  if(letters.length>=2 && letters.length<=7) return letters.join('').toUpperCase();
  const word=words[0] + (/^[a-z]{1,3}$/.test(words[0]) && /^\d{1,4}$/.test(words[1]||'') ? words[1] : '');
  return /^[a-z][a-z0-9]{1,6}$/.test(word) && !/^(?:merci|please|autorise|cleared|tricolore|air|airport|point|waypoint|possible|maintenir|maintain|vers|to|sur|if|si|now|ici|ahead|route)$/.test(word)
    ? word.toUpperCase() : null;
}

const REQUEST = /\b(?:demand\w*|request\w*|est il possible|est ce que|possible d avoir|peut on|pouvons nous|on peut|can (?:we|i|you)|could (?:we|i|you)|would like|d like|vou(?:dr|l)\w*|prefer\w*|aimer\w*|souhait\w*|if possible|si possible)\b/;
const NEGATED_REQUEST = /\b(?:not requesting|no request|do not request|don t request|request cancelled|cancel request|(?:ne )?demand\w* pas|pas de demande|annul\w* (?:la|notre) demande)\b/;
const MISSED_REPORT = /\b(?:remise (?:des? )?gaz|go ?around|going around|(?:remettons|remets|remet|remis|remettre|remettez) les gaz|executing (?:the )?missed approach|missed approach in progress|aborting (?:the )?approach|interromp\w* l approche|on interrompt l approche)\b/;
const NON_REPORT = /\b(?:negatif|annul\w*|not going around|not executing|no go ?around|pas de remise de gaz|ne remet\w* pas les gaz|if|si|en cas (?:de|d)|in case|expect\w*|attend\w*|what is|quell\w*|(?:request\w*|demand\w*) (?:the |la )?(?:published |publiee? )?(?:missed approach|procedure de remise de gaz)|(?:may|can|could) we go ?around)\b/;

function parse(raw) {
  const t0 = norm(raw);
  const t = wordsToDigits(t0);
  const out = { text: raw, norm: t, intent: 'readback', level: requestedLevel(t), numbers: (t.match(/\d+/g) || []) };
  if (!t) { out.intent = 'none'; return out; }
  if (has(t, 'repetez', 'repeter', 'redis(?:ez)?', 'say again', 'repeat', 'pardon')) out.intent = 'sayagain';
  else if (/\b(confirm(?:ez|er)?|confirmation)\b/.test(t) && /\b(niveau|altitude|level)\b/.test(t)) out.intent = 'confirmlevel';
  else if (has(t, 'radio check', 'essai radio')) out.intent = 'radiocheck';
  else if (MISSED_REPORT.test(t) && !NON_REPORT.test(t)) out.intent = 'goaround';
  else if (MISSED_REPORT.test(t) || /\bmissed approach\b/.test(t)) out.intent = 'none';
  else if (speedUnable(t)) out.intent='unablespeed';
  else if (NEGATED_REQUEST.test(t)) out.intent='none';
  else if (REQUEST.test(t) && /\b(?:direct|directe|directement|dct)\b/.test(t)) {
    out.intent='requestdirect'; out.fix=directRequested(t);
  } else if (REQUEST.test(t) &&
    (/\b(?:piste|runway)\b/.test(t) || shortRunwayRequests(t).length)) {
    out.intent='requestrunway';
    const negative = /\b(?:unable|cannot|can t|impossible|negatif|negative|(?:ne )?(?:pouvons|peux|peut) pas)\b/.exec(t);
    const wanted = negative ? t.slice(negative.index).match(/\b(?:request\w*|demand\w*|prefer\w*|voudr\w*|would like)\b.*$/)?.[0] : t;
    out.runway=wanted ? runwayRequested(wanted) : null;
  }
  else if (/\b(?:unable|cannot|can t|can not|impossible|incapable|negatif|negative|(?:ne )?(?:pouvons|peux|peut) pas)\b/.test(t) &&
    /\b(?:runway|piste|level|niveau|fl|altitude|ft|feet|pieds|cap|heading|transpondeur|squawk|direct|clearance|clairance|ils)\b/.test(t)) out.intent='unableclearance';
  else if (/(clearance|clairance|autorisation|ifr|plan de vol)/.test(t) && has(t, 'demand\\w*', 'request\\w*', 'pret a copier', 'ready to copy', 'pour', 'to')) out.intent = 'clearance';
  else if (/(repouss|push ?back|mise en route|start ?up|startup|demarr)/.test(t) && !has(t, 'approved', 'approuve', 'autorise')) out.intent = 'pushback';
  else if (/(rouler|roulage|taxi)/.test(t) && has(t, 'demand\\w*', 'request\\w*', 'pret\\w*', 'ready', 'pour rouler', 'for taxi')) out.intent = 'taxi';
  else if (/(pret au depart|pret pour le depart|pret au decollage|ready for departure|ready for take ?off|ready to go|pret pour decoller)/.test(t)) out.intent = 'ready';
  else if (/(demand\w*|request\w*) (la |une )?(descente|descent|descendre)|(prets? (a|pour) (la )?descen)|ready for descent|request (?:further )?descent|demand\w* (?:la )?poursuite de (?:la )?descente/.test(t)) out.intent = 'descent';
  else if (out.level && has(t, 'demand\\w*', 'request\\w*', 'requesting', 'souhait\\w*', 'aimerions')) out.intent = 'level';
  else if (/(avec vous|with you|bonjour|hello|good (morning|afternoon|evening)|bonsoir)/.test(t) && !/(roulons|taxi to|monte|climb|descend)/.test(t)) out.intent = 'checkin';
  else if (/(degageons|piste degagee|runway vacated|vacated)/.test(t)) out.intent = 'vacated';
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

// Le collationnement vertical doit nommer le niveau (ou l'altitude), pas un
// nombre du transpondeur, de la piste ou de l'indicatif qui lui ressemble.
function verticalReadbackOk(parsed, vertical, allowTerseLevel=false) {
  if (!vertical) return true;
  const t = parsed.norm;
  const levels = [...t.matchAll(/\b(?:flight level|fl|niveau|level) ?(\d{1,3})\b/g)].map(m=>Number(m[1]));
  if (allowTerseLevel) for (const m of t.matchAll(/\b(?:montons|descendons|maintenons|climbing|descending|maintaining|climb|descend|maintain)(?: vers| to| au| at)? (\d{2,3})\b(?! (?:pieds|feet|foot|ft|knots?|noeuds?|kts?|kias|ias)\b)/g)) levels.push(Number(m[1]));
  const alts = [...t.matchAll(/\b(?:(?:(\d{1,2}) )?(?:mille|thousand)(?: (\d) (?:cent|cents|hundred))?|(\d{1,2}) 000|(\d{3,5})) (?:pieds|feet|foot|ft)\b/g)]
    .map(m => m[3] ? Number(m[3])*1000 : m[4] ? Number(m[4]) : (m[1] ? Number(m[1]) : 1)*1000 + Number(m[2]||0)*100);
  const values = vertical.kind==='fl' ? levels : alts;
  const expected = vertical.kind==='fl' ? vertical.fl : vertical.ft;
  return values.length>0 && values.every(value=>value===expected) && (vertical.kind==='fl' ? !alts.length : !levels.length);
}
const initialClimbReadbackOk = verticalReadbackOk;

module.exports = { parse, directRequested, readbackRunways, squawks, readbackOk, initialClimbReadbackOk, verticalReadbackOk, runwayDesignators, headings, norm, wordsToDigits, requestedLevel };
