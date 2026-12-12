'use strict';
// Interface d'ATC : radio, trafic contrôlé, réglages.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hm = (t) => (t ? new Date(t).toISOString().slice(11, 16) : '--:--');
let S = null;
let formLoaded = false;
let lastSugg = '';
let ptt = { kind: 'key', code: 'Space', pad: -1, button: -1 };

// ---------- onglets ----------
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.page').forEach((p) => { p.hidden = p.id !== b.dataset.tab; });
  if (b.dataset.tab === 'trafic') drawGround();
}));
document.addEventListener('pointerdown', () => Radio.unlock(), { once: true });

// ---------- radio ----------
function bubble(m) {
  $('chatEmpty') && $('chatEmpty').remove();
  const d = document.createElement('div');
  const cls = m.kind === 'me' ? 'me' : m.kind === 'atc' ? 'tome' : 'other';
  const who = m.kind === 'me' ? `${m.byCopilot ? 'Copilote' : 'Vous'} → ${m.station}` : m.kind === 'atc' ? `${m.station} → vous` : m.kind === 'atc-ai' ? `${m.station} → ${m.to}` : `${m.from} → ${m.station}`;
  d.className = 'bub ' + cls;
  d.innerHTML = `<div class="who">${esc(who)} · ${hm(m.at)}</div><div>${esc(m.text)}</div>`;
  const chat = $('chat');
  const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 60;
  chat.appendChild(d);
  while (chat.children.length > 120) chat.removeChild(chat.firstChild);
  if (atBottom || m.kind === 'me' || m.kind === 'atc') chat.scrollTop = chat.scrollHeight;
  return d;
}
window.api.onTx(({ msg, audio }) => {
  // la bulle apparaît quand le message commence à passer (on l'inscrit avant de lancer la lecture)
  const slot = { msg, el: null };
  pendingBubbles.push(slot);
  Radio.play({ audio, kind: msg.kind, from: msg.from, done: () => slot.el && slot.el.classList.remove('playing') });
});
const pendingBubbles = [];
Radio.onStart(() => {
  const p = pendingBubbles.shift();
  if (!p) return;
  p.el = bubble(p.msg);
  p.el.classList.add('playing');
});

async function say(text, intent, byVoice) {
  const t = String(text || '').trim();
  if (!t) return;
  const r = await window.api.say(t, intent, byVoice);
  if (r && r.error) $('pttHint').textContent = r.error;
}
$('sendForm').addEventListener('submit', (e) => { e.preventDefault(); say($('msg').value); $('msg').value = ''; });

// ---------- bouton « Parler » ----------
let recording = false;
async function pttDown() {
  if (recording) return;
  recording = true; $('ptt').classList.add('rec'); $('ptt').textContent = 'Je vous écoute…';
  try { await Radio.startRec(); } catch (e) { recording = false; $('ptt').classList.remove('rec'); $('ptt').textContent = 'Parler'; $('pttHint').textContent = 'Micro inaccessible : ' + e.message; }
}
async function pttUp() {
  if (!recording) return;
  recording = false; $('ptt').classList.remove('rec'); $('ptt').textContent = 'Parler';
  const wav = Radio.stopRec();
  if (!wav) { $('pttHint').textContent = 'Message trop court : maintenez le bouton pendant que vous parlez.'; return; }
  $('pttHint').textContent = 'Transcription…';
  const r = await window.api.listen(wav);
  if (r.error) { $('pttHint').textContent = r.error; return; }
  if (!r.text) { $('pttHint').textContent = 'Je n’ai pas compris, recommencez.'; return; }
  $('pttHint').textContent = '';
  say(r.text, null, true);
}
$('ptt').addEventListener('pointerdown', pttDown);
$('ptt').addEventListener('pointerup', pttUp);
$('ptt').addEventListener('pointerleave', pttUp);
const typing = () => { const a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'SELECT' || a.tagName === 'TEXTAREA'); };
let learning = false;
document.addEventListener('keydown', (e) => {
  if (learning) { e.preventDefault(); learnDone({ kind: 'key', code: e.code, pad: -1, button: -1 }); return; }
  if (ptt.kind === 'key' && e.code === ptt.code && !typing() && !e.repeat) { e.preventDefault(); pttDown(); }
});
document.addEventListener('keyup', (e) => { if (ptt.kind === 'key' && e.code === ptt.code && !typing()) { e.preventDefault(); pttUp(); } });
// bouton du joystick (lu quand la fenêtre d'ATC est au premier plan)
let padPrev = {};
function pollPads() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) {
    if (!p) continue;
    p.buttons.forEach((b, i) => {
      const k = p.index + ':' + i, was = padPrev[k];
      if (b.pressed && !was && learning) learnDone({ kind: 'pad', code: '', pad: p.index, button: i });
      if (ptt.kind === 'pad' && p.index === ptt.pad && i === ptt.button) { if (b.pressed && !was) pttDown(); if (!b.pressed && was) pttUp(); }
      padPrev[k] = b.pressed;
    });
  }
  requestAnimationFrame(pollPads);
}
requestAnimationFrame(pollPads);
const pttLabel = (p) => (p.kind === 'pad' ? `Joystick ${p.pad + 1}, bouton ${p.button + 1}` : (p.code === 'Space' ? 'Espace' : p.code.replace(/^Key/, '').replace(/^Digit/, '')));
$('pttLearn').addEventListener('click', () => { learning = true; $('pttName').textContent = 'Appuyez sur une touche ou un bouton…'; });
async function learnDone(p) {
  learning = false; ptt = p; $('pttName').textContent = pttLabel(p);
  render(await window.api.save({ ptt: p }));
}

// ---------- affichage ----------
function render(s) {
  S = s;
  const on = s.sim.connected;
  $('simDot').classList.toggle('on', on);
  $('simText').textContent = on ? 'MSFS 2024 connecté' : 'MSFS 2024 : en attente du simulateur…';
  $('copPill').hidden = !s.copilote;
  const t = s.sim.user ? s.sim.user.simTime : Date.now();
  $('clock').textContent = hm(t) + ' UTC' + (s.sim.user ? '' : ' (PC)');
  const a = s.atc || {};
  const p = a.plan;
  $('planPill').textContent = p ? `Plan SimBrief · ${p.callsign} ${p.origin.icao} → ${p.dest.icao}` : 'Pas de plan SimBrief';
  $('planErr').textContent = s.planErr || '';
  $('cancelFlight').hidden = !p;
  $('atisDep').textContent = p ? 'Départ ' + p.origin.icao : 'Départ';
  $('atisArr').textContent = p ? 'Arrivée ' + p.dest.icao : 'Arrivée';
  $('planBox').innerHTML = p ? `<b>${esc(p.callsign)}</b> · ${esc(p.origin.icao)} → ${esc(p.dest.icao)}<br>${p.sid ? 'SID ' + esc(p.sid) + ' · ' : ''}${p.star ? 'STAR ' + esc(p.star) + ' · ' : ''}croisière FL${esc(p.initialFl)}` : 'Aucun plan chargé.';

  const st = a.station;
  $('fMhz').textContent = st && st.freq ? Number(st.freq).toFixed(3) : '---.---';
  $('fName').textContent = st ? st.name : '—';
  $('fNext').textContent = a.next ? `${a.next.freq ? Number(a.next.freq).toFixed(3) + ' · ' : ''}${a.next.name}` : '—';
  $('fPhase').textContent = a.phaseLabel || '—';
  const sug = a.suggestions || [];
  const sk = JSON.stringify(sug);
  if (sk !== lastSugg) {
    lastSugg = sk;
    $('sugg').innerHTML = sug.map((x, i) => `<button type="button" class="${x.intent === 'sayagain' ? 'minor' : ''}" data-i="${i}">${esc(x.text)}</button>`).join('');
    $('sugg').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { const x = sug[+b.dataset.i]; say(x.text, x.intent); }));
  }

  const ia = a.initialAlt;
  $('clr').textContent = a.squawk && a.phase !== 'gate' && a.phase !== 'noplan'
    ? `${p.callsign} autorisé ${p.dest.icao} · ${p.sid || 'départ radar'} · piste ${a.depRwy || '—'} · montée ${ia ? (ia.kind === 'fl' ? 'FL' + String(ia.fl).padStart(3, '0') : ia.ft + ' ft') : '—'} · transpondeur ${a.squawk}`
    : 'Demandez votre clearance au Prévol.';
  $('kDep').textContent = a.depRwy || '—'; $('kArr').textContent = a.arrRwy || '—';
  $('kSq').textContent = a.phase !== 'gate' && a.squawk ? a.squawk : '—'; $('kLvl').textContent = a.clearedLevel ? 'FL' + a.clearedLevel : '—';
  $('steps').innerHTML = p ? [`<div><span>Croisière initiale</span><b>FL${esc(p.initialFl)}</b></div>`].concat((p.steps || []).map((x, i) =>
    `<div><span>FL${esc(x.fl)} vers ${esc(x.fix)}</span><b style="color:${i < a.stepIdx ? '#17663A' : '#8A5A00'}">${i < a.stepIdx ? 'fait' : 'à demander'}</b></div>`)).join('') : '<div class="small">—</div>';
  $('qTitle').textContent = 'File d’attente piste ' + (['approach', 'final', 'landed'].includes(a.phase) ? (a.arrRwy || '') : (a.depRwy || ''));
  $('queue').innerHTML = (a.queue || []).length ? a.queue.map((x, i) => `<div><span><b>${i + 1}.</b> ${esc(x.callsign)}</span><span class="small">${esc(x.what)}</span></div>`).join('') : '<div class="small">Piste libre.</div>';
  const vw = !s.voice.ready ? 'Pas de clé Azure : les messages s’affichent sans voix. Ajoutez votre clé dans les Réglages.' : s.voice.error;
  $('voiceWarn').hidden = !vw; $('voiceWarn').textContent = vw || '';
  $('pttHint').textContent = $('pttHint').textContent || `Maintenez « Parler » ou ${pttLabel(s.settings.ptt)} pour parler.`;
  Radio.setEffect(s.settings.radioEffect);
  ptt = s.settings.ptt;

  // trafic
  const fl = s.traffic.flights || [];
  $('cLat').textContent = s.traffic.counts.lat + ' avion(s) LAT'; $('cOth').textContent = s.traffic.counts.others + ' autre(s) compagnie(s)';
  $('tTraffic').innerHTML = fl.length ? fl.slice(0, 120).map((f) => `<tr><td class="cs">${esc(f.callsign)}</td><td>${esc(f.from)} → ${esc(f.to)}</td><td>${hm(f.dep)}</td><td>${hm(f.arr)}</td><td>${esc(f.typeName || f.type || '…')}</td><td><span class="s-${esc(f.kind)}">${esc(f.status)}</span></td></tr>`).join('')
    : `<tr class="empty"><td colspan="6">${s.traffic.enabled ? 'Aucun vol pour le moment.' : 'Trafic désactivé (Réglages).'}</td></tr>`;
  $('tFoot').textContent = `Programme LAT : ${s.traffic.program === 'serveur' ? 'synchronisé' : 'intégré'}. ` + (s.traffic.othersOn ? (s.traffic.othersConfigured ? (s.traffic.othersErr || 'Autres compagnies : horaires réels de la semaine passée.') : 'Ajoutez votre compte OpenSky pour les autres compagnies.') : 'Autres compagnies désactivées.');
  $('rDep').textContent = a.depRwy || '—'; $('rArr').textContent = a.arrRwy || '—';
  const w = s.sim.user && s.sim.user.wind;
  $('rWind').textContent = w ? `${String(Math.round(w.dir)).padStart(3, '0')}° / ${Math.round(w.kt)} kt` : '—';
  $('rClosed').textContent = (a.closed || []).length ? a.closed.join(', ') : 'aucune';
  $('sFsltl').textContent = s.traffic.fsltl.found ? `FSLTL trouvé · ${s.traffic.fsltl.count.liveries} livrées` : 'FSLTL introuvable : choisissez le dossier Community';
  $('sFsltl').className = 'ok ' + (s.traffic.fsltl.found ? 'yes' : 'no');
  $('log').textContent = s.log.join('\n');
  if (!formLoaded) fillForm(s.settings);
  if (!$('trafic').hidden) drawGround();
}

// ---------- vue du sol ----------
function drawGround() {
  const cv = $('ground'); const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !S) return;
  const dpr = window.devicePixelRatio || 1; cv.width = w * dpr; cv.height = h * dpr;
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  const u = S.sim.user, ap = S.airports || {};
  const apt = [ap.dep, ap.arr].filter(Boolean).sort((x, y) => (u ? dist(u, x) - dist(u, y) : 0))[0];
  c.font = '13px Segoe UI'; c.textAlign = 'center';
  if (!apt) { c.fillStyle = '#C9D6EE'; c.fillText(S.atc && S.atc.plan ? 'Lecture des pistes dans le simulateur…' : 'Chargez votre plan SimBrief.', w / 2, h / 2); return; }
  // En vol loin des aéroports (plus de 15 NM) : vue « en route » centrée sur votre avion.
  if (u && !u.onGround && dist(u, apt) * 60 > 15) return drawEnroute(c, w, h, u, ap);
  $('gTitle').textContent = `${apt.icao} · vue du sol`;
  const lat0 = apt.lat, k = Math.cos(lat0 * Math.PI / 180);
  const toM = (p) => [(p.lon - apt.lon) * 111320 * k, (p.lat - lat0) * 110540];
  let span = 1500;
  for (const r of apt.runways || []) { const [x, y] = toM(r); span = Math.max(span, Math.abs(x) + r.lengthM / 2, Math.abs(y) + r.lengthM / 2); }
  const sc = (Math.min(w, h) / 2 - 24) / (span * 1.05);
  const px = (p) => { const [x, y] = toM(p); return [w / 2 + x * sc, h / 2 - y * sc]; };
  for (const r of apt.runways || []) {
    const [cx, cy] = px(r); const len = r.lengthM * sc, wid = Math.max(5, (r.widthM || 45) * sc);
    c.save(); c.translate(cx, cy); c.rotate(r.hdg * Math.PI / 180);
    c.fillStyle = (S.atc.closed || []).includes(r.primary) ? '#6B2A36' : '#3B4F72'; c.fillRect(-wid / 2, -len / 2, wid, len);
    c.restore();
    c.fillStyle = '#C9D6EE'; c.font = '11px Consolas';
    const lab = (name, brg) => { const a = brg * Math.PI / 180; c.fillText(name, cx - Math.sin(a) * (len / 2 + 12), cy + Math.cos(a) * (len / 2 + 12)); };
    if (r.primary) lab(r.primary, r.hdg); if (r.secondary) lab(r.secondary, r.hdg + 180);
  }
  const dot = (p, col, label, me) => {
    const [x, y] = px(p); if (x < -30 || y < -30 || x > w + 30 || y > h + 30) return;
    c.fillStyle = col; c.beginPath(); c.arc(x, y, me ? 7 : 5, 0, Math.PI * 2); c.fill();
    c.font = (me ? '700 ' : '600 ') + '12px Segoe UI'; c.textAlign = 'left';
    const tw = c.measureText(label).width;
    c.fillStyle = me ? '#FFC24D' : 'rgba(15,37,71,.88)'; c.fillRect(x + 8, y - 9, tw + 10, 18);
    c.fillStyle = me ? '#0F2547' : '#FFFFFF'; c.fillText(label, x + 13, y + 4);
  };
  for (const a of S.aircraft || []) dot(a, a.isLat ? '#FF5A6B' : '#7FB0FF', a.callsign + (a.onGround ? (a.gs > 3 ? ' · roule' : '') : ' · ' + Math.round(a.alt) + ' ft'), false);
  if (u) dot(u, '#FFC24D', 'Vous', true);
}
// ---------- vue en route ----------
function drawEnroute(c, w, h, u, ap) {
  const fl = Math.round((u.ialt || 0) / 100);
  $('gTitle').textContent = `En route · ${u.ialt >= 10000 ? 'FL' + String(fl).padStart(3, '0') : Math.round(u.ialt || 0) + ' ft'}`;
  const R = (S.settings && S.settings.radiusNm) || 80; // rayon affiché (NM) = rayon du trafic
  const k = Math.cos(u.lat * Math.PI / 180);
  const sc = (Math.min(w, h) / 2 - 20) / R;
  const px = (p) => [w / 2 + (p.lon - u.lon) * 60 * k * sc, h / 2 - (p.lat - u.lat) * 60 * sc];
  // cercles de distance
  c.strokeStyle = 'rgba(201,214,238,.18)'; c.lineWidth = 1; c.fillStyle = 'rgba(201,214,238,.55)'; c.font = '11px Consolas'; c.textAlign = 'left';
  for (const nm of [R / 2, R]) { c.beginPath(); c.arc(w / 2, h / 2, nm * sc, 0, Math.PI * 2); c.stroke(); c.fillText(Math.round(nm) + ' NM', w / 2 + 4, h / 2 - nm * sc + 12); }
  // route SimBrief
  const pts = [ap.dep, ...(S.route || []), ap.arr].filter((p) => p && p.lat != null);
  if (pts.length > 1) {
    c.strokeStyle = '#E94B8A'; c.lineWidth = 2; c.setLineDash([6, 4]); c.beginPath();
    pts.forEach((p, i) => { const [x, y] = px(p); if (i) c.lineTo(x, y); else c.moveTo(x, y); }); c.stroke(); c.setLineDash([]);
    c.fillStyle = '#F2B6CE'; c.font = '10px Consolas';
    for (const p of S.route || []) { const [x, y] = px(p); if (x > 0 && y > 0 && x < w && y < h) { c.fillRect(x - 2, y - 2, 4, 4); c.fillText(p.ident, x + 5, y - 4); } }
  }
  for (const a of [ap.dep, ap.arr].filter(Boolean)) {
    const [x, y] = px(a); if (x < -40 || y < -40 || x > w + 40 || y > h + 40) continue;
    c.fillStyle = '#C9D6EE'; c.beginPath(); c.arc(x, y, 4, 0, Math.PI * 2); c.fill(); c.font = '700 12px Segoe UI'; c.fillText(a.icao, x + 7, y + 4);
  }
  const dot = (p, col, label, me) => {
    const [x, y] = px(p); if (x < -30 || y < -30 || x > w + 30 || y > h + 30) return;
    c.fillStyle = col; c.beginPath(); c.arc(x, y, me ? 7 : 5, 0, Math.PI * 2); c.fill();
    c.font = (me ? '700 ' : '600 ') + '12px Segoe UI'; c.textAlign = 'left';
    const tw = c.measureText(label).width;
    c.fillStyle = me ? '#FFC24D' : 'rgba(15,37,71,.88)'; c.fillRect(x + 8, y - 9, tw + 10, 18);
    c.fillStyle = me ? '#0F2547' : '#FFFFFF'; c.fillText(label, x + 13, y + 4);
  };
  for (const a of S.aircraft || []) if (!a.onGround) dot(a, a.isLat ? '#FF5A6B' : '#7FB0FF', `${a.callsign} · ${a.alt >= 10000 ? 'FL' + String(Math.round(a.alt / 100)).padStart(3, '0') : Math.round(a.alt) + ' ft'}`, false);
  // votre avion : point + trait de cap
  const hd = (u.hdg || 0) * Math.PI / 180;
  c.strokeStyle = '#FFC24D'; c.lineWidth = 2; c.beginPath(); c.moveTo(w / 2, h / 2); c.lineTo(w / 2 + Math.sin(hd) * 26, h / 2 - Math.cos(hd) * 26); c.stroke();
  dot(u, '#FFC24D', 'Vous', true);
}
const dist = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos(a.lat * Math.PI / 180));
window.addEventListener('resize', () => { if (!$('trafic').hidden) drawGround(); });

// ---------- réglages ----------
function fillForm(st) {
  formLoaded = true;
  $('sSimbrief').value = st.simbriefUser || ''; $('sLang').value = st.lang || 'auto'; $('sClosed').value = st.closed || ''; $('sHear').checked = st.hearOthers; $('sMyVoice').checked = st.myVoice !== false; $('sCopilot').checked = !!st.copilotMode; $('sLowMem').checked = st.lowMemory === true;
  $('sKey').value = st.azureKey || ''; $('sRegion').value = st.azureRegion || 'francecentral'; $('sRadio').checked = st.radioEffect;
  $('pttName').textContent = pttLabel(st.ptt);
  $('sTraffic').checked = st.traffic; $('sOthers').checked = st.others; $('sRadius').value = st.radiusNm; $('sMax').value = st.maxAi; $('sDensity').value = st.density; $('sBooked').checked = st.skipBooked;
  $('sOsId').value = st.openskyId || ''; $('sOsSecret').value = st.openskySecret || ''; $('sCommunity').value = st.community || '';
}
$('save').addEventListener('click', async () => {
  const s = await window.api.save({
    simbriefUser: $('sSimbrief').value, lang: $('sLang').value, closed: $('sClosed').value, hearOthers: $('sHear').checked, myVoice: $('sMyVoice').checked, copilotMode: $('sCopilot').checked, lowMemory: $('sLowMem').checked,
    azureKey: $('sKey').value, azureRegion: $('sRegion').value, radioEffect: $('sRadio').checked,
    traffic: $('sTraffic').checked, others: $('sOthers').checked, radiusNm: +$('sRadius').value, maxAi: +$('sMax').value, density: +$('sDensity').value,
    skipBooked: $('sBooked').checked, openskyId: $('sOsId').value, openskySecret: $('sOsSecret').value
  });
  formLoaded = false; render(s);
  $('saved').textContent = 'Réglages enregistrés.'; setTimeout(() => { $('saved').textContent = ''; }, 3000);
});
$('browse').addEventListener('click', async () => { const d = await window.api.browse(); if (d) { $('sCommunity').value = d; render(await window.api.state()); } });
$('vTest').addEventListener('click', async () => {
  $('vTestMsg').textContent = 'Écoute…';
  const r = await window.api.voiceTest();
  if (r.error) { $('vTestMsg').textContent = r.error; return; }
  $('vTestMsg').textContent = '';
  Radio.unlock(); Radio.setEffect($('sRadio').checked); Radio.playRaw(r.audio);
});
// ---------- ATIS ----------
async function playAtis(which) {
  Radio.unlock();
  $('atisHead').textContent = 'Réception de l’ATIS…';
  const r = await window.api.atis(which);
  if (r.error) { $('atisHead').textContent = r.error; return; }
  const a = r.atis;
  $('atisHead').innerHTML = `<b>${esc(a.station)}</b>${a.freq ? ' · ' + Number(a.freq).toFixed(3) : ''} · information <b>${esc(a.letter)}</b>` +
    (a.source === 'metar' ? ' · météo réelle (METAR)' : a.source === 'simu' ? ' · météo du simu' : ' · météo indisponible');
  $('atisText').hidden = false; $('atisText').textContent = a.text;
  if (r.audio) { await Radio.atisStart(r.audio, () => { $('atisStop').hidden = true; }); $('atisStop').hidden = false; }
}
$('atisDep').addEventListener('click', () => playAtis('dep'));
$('atisArr').addEventListener('click', () => playAtis('arr'));
$('atisStop').addEventListener('click', () => { Radio.atisStop(); $('atisStop').hidden = true; });

$('loadPlan').addEventListener('click', async () => { $('planErr').textContent = 'Chargement…'; render(await window.api.loadPlan()); });
// annuler le vol : deux clics (le premier demande confirmation pendant 4 s)
let cancelArmed = null;
$('cancelFlight').addEventListener('click', async () => {
  const b = $('cancelFlight');
  if (!cancelArmed) {
    b.textContent = 'Confirmer l’annulation ?'; b.classList.add('danger');
    cancelArmed = setTimeout(() => { cancelArmed = null; b.textContent = 'Annuler le vol'; b.classList.remove('danger'); }, 4000);
    return;
  }
  clearTimeout(cancelArmed); cancelArmed = null; b.textContent = 'Annuler le vol'; b.classList.remove('danger');
  Radio.clear(); Radio.atisStop(); $('atisStop').hidden = true; pendingBubbles.length = 0; $('chat').innerHTML = '';
  render(await window.api.cancelFlight());
});
$('resync').addEventListener('click', async () => render(await window.api.resync()));

window.api.onState(render);
window.api.onUpdate(() => { $('update').hidden = false; });
$('updBtn').addEventListener('click', () => window.api.installUpdate());
window.api.state().then(render);

$('openLog').addEventListener('click', () => window.api.openLog());
