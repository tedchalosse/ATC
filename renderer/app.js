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
  const who = m.kind === 'me' ? `Vous → ${m.station}` : m.kind === 'atc' ? `${m.station} → vous` : m.kind === 'atc-ai' ? `${m.station} → ${m.to}` : `${m.from} → ${m.station}`;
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
  Radio.play({ audio, kind: msg.kind, done: () => slot.el && slot.el.classList.remove('playing') });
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
  const t = s.sim.user ? s.sim.user.simTime : Date.now();
  $('clock').textContent = hm(t) + ' UTC' + (s.sim.user ? '' : ' (PC)');
  const a = s.atc || {};
  const p = a.plan;
  $('planPill').textContent = p ? `Plan SimBrief · ${p.callsign} ${p.origin.icao} → ${p.dest.icao}` : 'Pas de plan SimBrief';
  $('planErr').textContent = s.planErr || '';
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

// ---------- carte : aéroports, route du plan de vol avec ses points, TOD, trafic ----------
// Zoom à la molette (ou + / −), glisser pour déplacer, « Suivre l'avion » pour rester centré sur vous.
const MAP = { lat: null, lon: null, mpp: null, follow: true };
const fixesOf = () => (S && S.atc && S.atc.plan && S.atc.plan.fixes) || [];
// TOD : le point « TOD » de SimBrief, sinon le premier point de la descente
function todFix(fx) { return fx.find((f) => /^T\/?O\/?D$/i.test(f.ident)) || fx.find((f) => f.stage === 'DES') || null; }
function fitRoute() {
  const fx = fixesOf(), pl = S && S.atc && S.atc.plan;
  const pts = fx.length ? fx : [pl && pl.origin, pl && pl.dest].filter((p) => p && p.lat != null);
  if (!pts.length) return false;
  const lats = pts.map((p) => p.lat), lons = pts.map((p) => p.lon);
  const cv = $('ground'), w = cv.clientWidth || 800, h = cv.clientHeight || 480;
  MAP.lat = (Math.min(...lats) + Math.max(...lats)) / 2; MAP.lon = (Math.min(...lons) + Math.max(...lons)) / 2;
  const k = Math.cos(MAP.lat * Math.PI / 180);
  const spanX = (Math.max(...lons) - Math.min(...lons)) * 111320 * k, spanY = (Math.max(...lats) - Math.min(...lats)) * 110540;
  MAP.mpp = Math.max(30, Math.max(spanX / (w - 80), spanY / (h - 80)));
  return true;
}
function setFollow(on) { MAP.follow = on; $('mFollow').classList.toggle('on', on); $('mFollow').setAttribute('aria-pressed', String(on)); drawGround(); }
function drawGround() {
  const cv = $('ground'); const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !S) return;
  const dpr = window.devicePixelRatio || 1; cv.width = w * dpr; cv.height = h * dpr;
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  const u = S.sim.user, ap = S.airports || {}, fx = fixesOf();
  c.font = '13px Segoe UI'; c.textAlign = 'center';
  const apts = [ap.dep, ap.arr].filter(Boolean);
  if (!apts.length && !fx.length && !u) { c.fillStyle = '#C9D6EE'; c.fillText(S.atc && S.atc.plan ? 'Lecture des pistes dans le simulateur…' : 'Chargez votre plan SimBrief.', w / 2, h / 2); return; }
  // première vue : l'aéroport le plus proche de vous, comme avant
  if (MAP.mpp == null) {
    const apt = apts.sort((x, y) => (u ? dist(u, x) - dist(u, y) : 0))[0];
    const ref = apt || u || fx[0];
    MAP.lat = ref.lat; MAP.lon = ref.lon; MAP.mpp = 8;
  }
  if (MAP.follow && u) { MAP.lat = u.lat; MAP.lon = u.lon; }
  const k = Math.cos(MAP.lat * Math.PI / 180);
  const px = (p) => [w / 2 + (p.lon - MAP.lon) * 111320 * k / MAP.mpp, h / 2 - (p.lat - MAP.lat) * 110540 / MAP.mpp];
  const inView = ([x, y], m) => x > -m && y > -m && x < w + m && y < h + m;
  const nearest = apts.slice().sort((x, y) => dist(MAP, x) - dist(MAP, y))[0];
  $('gTitle').textContent = 'Carte' + (nearest && MAP.mpp < 40 ? ' · ' + nearest.icao : '');
  // pistes des deux aéroports
  for (const apt of apts) {
    for (const r of apt.runways || []) {
      const [cx, cy] = px(r); const len = r.lengthM / MAP.mpp, wid = Math.max(3, (r.widthM || 45) / MAP.mpp);
      if (!inView([cx, cy], len)) continue;
      c.save(); c.translate(cx, cy); c.rotate(r.hdg * Math.PI / 180);
      c.fillStyle = (S.atc.closed || []).includes(r.primary) ? '#6B2A36' : '#3B4F72'; c.fillRect(-wid / 2, -len / 2, wid, Math.max(len, 3));
      c.restore();
      if (len > 60) {
        c.fillStyle = '#C9D6EE'; c.font = '11px Consolas'; c.textAlign = 'center';
        const lab = (name, brg) => { const a = brg * Math.PI / 180; c.fillText(name, cx - Math.sin(a) * (len / 2 + 12), cy + Math.cos(a) * (len / 2 + 12)); };
        if (r.primary) lab(r.primary, r.hdg); if (r.secondary) lab(r.secondary, r.hdg + 180);
      }
    }
    if (MAP.mpp > 40) { const [x, y] = px(apt); if (inView([x, y], 20)) { c.fillStyle = '#C9D6EE'; c.font = '700 12px Segoe UI'; c.textAlign = 'center'; c.fillText(apt.icao, x, y - 8); c.beginPath(); c.arc(x, y, 3, 0, Math.PI * 2); c.fill(); } }
  }
  // route du plan de vol et ses points
  if (fx.length) {
    c.strokeStyle = '#FF8FA0'; c.lineWidth = 2; c.setLineDash([]); c.beginPath();
    fx.forEach((f, i) => { const [x, y] = px(f); if (i) c.lineTo(x, y); else c.moveTo(x, y); });
    c.stroke();
    const tod = todFix(fx);
    let lastX = -1e9, lastY = -1e9;
    for (const f of fx) {
      if (f === tod || /^TO[CD]$/i.test(f.ident)) continue;
      const [x, y] = px(f); if (!inView([x, y], 10)) continue;
      c.fillStyle = '#FF8FA0'; c.beginPath(); c.moveTo(x, y - 4); c.lineTo(x + 4, y + 3); c.lineTo(x - 4, y + 3); c.closePath(); c.fill();
      if (Math.hypot(x - lastX, y - lastY) > 46) { c.fillStyle = '#FFD9DF'; c.font = '600 11px Segoe UI'; c.textAlign = 'left'; c.fillText(f.ident, x + 6, y - 4); lastX = x; lastY = y; }
    }
    if (tod) {
      const [x, y] = px(tod);
      if (inView([x, y], 30)) {
        c.fillStyle = '#FFD45C'; c.beginPath(); c.moveTo(x, y - 7); c.lineTo(x + 7, y); c.lineTo(x, y + 7); c.lineTo(x - 7, y); c.closePath(); c.fill();
        c.font = '700 12px Segoe UI'; c.textAlign = 'left';
        const lab = 'TOD' + (tod.alt ? ' · FL' + Math.round(tod.alt / 100) : '');
        const tw = c.measureText(lab).width; c.fillStyle = '#FFD45C'; c.fillRect(x + 10, y - 9, tw + 10, 18); c.fillStyle = '#0F2547'; c.fillText(lab, x + 15, y + 4);
      }
    }
  }
  const dot = (p, col, label, me) => {
    const [x, y] = px(p); if (!inView([x, y], 30)) return;
    c.fillStyle = col; c.beginPath(); c.arc(x, y, me ? 7 : 5, 0, Math.PI * 2); c.fill();
    if (me && Number.isFinite(p.hdg)) { const a = p.hdg * Math.PI / 180; c.strokeStyle = col; c.lineWidth = 2.5; c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.sin(a) * 16, y - Math.cos(a) * 16); c.stroke(); }
    c.font = (me ? '700 ' : '600 ') + '12px Segoe UI'; c.textAlign = 'left';
    const tw = c.measureText(label).width;
    c.fillStyle = me ? '#FFC24D' : 'rgba(15,37,71,.88)'; c.fillRect(x + 8, y - 9, tw + 10, 18);
    c.fillStyle = me ? '#0F2547' : '#FFFFFF'; c.fillText(label, x + 13, y + 4);
  };
  for (const a of S.aircraft || []) dot(a, a.isLat ? '#FF5A6B' : '#7FB0FF', a.callsign + (a.onGround ? (a.gs > 3 ? ' · roule' : '') : ' · ' + Math.round(a.alt) + ' ft'), false);
  if (u) dot(u, '#FFC24D', 'Vous', true);
  // échelle
  const nm = MAP.mpp * 120 / 1852, lab = nm >= 1 ? nm.toFixed(nm < 10 ? 1 : 0) + ' NM' : Math.round(MAP.mpp * 120) + ' m';
  c.strokeStyle = '#C9D6EE'; c.lineWidth = 2; c.beginPath(); c.moveTo(14, h - 16); c.lineTo(134, h - 16); c.stroke();
  c.fillStyle = '#C9D6EE'; c.font = '11px Segoe UI'; c.textAlign = 'left'; c.fillText(lab, 14, h - 22);
}
const dist = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos(a.lat * Math.PI / 180));
window.addEventListener('resize', () => { if (!$('trafic').hidden) drawGround(); });
(function mapControls() {
  const cv = $('ground');
  const zoom = (f, cx, cy) => {
    if (MAP.mpp == null) return;
    const w = cv.clientWidth, h = cv.clientHeight, k = Math.cos(MAP.lat * Math.PI / 180);
    const nm = Math.min(4000, Math.max(0.5, MAP.mpp * f));
    if (!MAP.follow && cx != null) { // zoom autour du curseur
      const dx = cx - w / 2, dy = cy - h / 2;
      MAP.lon += dx * (MAP.mpp - nm) / (111320 * k); MAP.lat -= dy * (MAP.mpp - nm) / 110540;
    }
    MAP.mpp = nm; drawGround();
  };
  cv.addEventListener('wheel', (e) => { e.preventDefault(); const r = cv.getBoundingClientRect(); zoom(e.deltaY > 0 ? 1.25 : 0.8, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  let drag = null;
  cv.addEventListener('pointerdown', (e) => { if (MAP.mpp == null) return; drag = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (!dx && !dy) return;
    if (MAP.follow) setFollow(false); // déplacée à la main : on ne suit plus
    const k = Math.cos(MAP.lat * Math.PI / 180);
    MAP.lon -= dx * MAP.mpp / (111320 * k); MAP.lat += dy * MAP.mpp / 110540; drag = { x: e.clientX, y: e.clientY }; drawGround();
  });
  cv.addEventListener('pointerup', () => { drag = null; });
  $('mIn').addEventListener('click', () => zoom(0.6));
  $('mOut').addEventListener('click', () => zoom(1.6));
  $('mFollow').addEventListener('click', () => setFollow(!MAP.follow));
  $('mRoute').addEventListener('click', () => { if (fitRoute()) setFollow(false); });
})();

// ---------- réglages ----------
function fillForm(st) {
  formLoaded = true;
  $('sSimbrief').value = st.simbriefUser || ''; $('sLang').value = st.lang || 'auto'; $('sClosed').value = st.closed || ''; $('sHear').checked = st.hearOthers; $('sMyVoice').checked = st.myVoice !== false;
  $('sKey').value = st.azureKey || ''; $('sRegion').value = st.azureRegion || 'francecentral'; $('sRadio').checked = st.radioEffect;
  $('pttName').textContent = pttLabel(st.ptt);
  $('sTraffic').checked = st.traffic; $('sOthers').checked = st.others; $('sRadius').value = st.radiusNm; $('sMax').value = st.maxAi; $('sDensity').value = st.density; $('sBooked').checked = st.skipBooked;
  $('sOsId').value = st.openskyId || ''; $('sOsSecret').value = st.openskySecret || ''; $('sCommunity').value = st.community || '';
}
$('save').addEventListener('click', async () => {
  const s = await window.api.save({
    simbriefUser: $('sSimbrief').value, lang: $('sLang').value, closed: $('sClosed').value, hearOthers: $('sHear').checked, myVoice: $('sMyVoice').checked,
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
$('resync').addEventListener('click', async () => render(await window.api.resync()));

window.api.onState(render);
window.api.onUpdate(() => { $('update').hidden = false; });
$('updBtn').addEventListener('click', () => window.api.installUpdate());
window.api.state().then(render);
