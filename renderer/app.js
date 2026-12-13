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

  Radio.play({ slot, audio, kind: msg.kind, from: msg.from, done: () => slot.el && slot.el.classList.remove('playing') });
});
Radio.onStart(item => {
  const p = item.slot;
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
let sidKey = '';
async function submitSid(reset) {
  const value = reset ? '' : $('sidInput').value.trim().toUpperCase();
  if (!reset && !value) { $('sidResult').textContent = 'Saisissez la SID ou choisissez Auto.'; return; }
  const ok = await window.api.setSid(value, $('sidPanel').dataset.rwy);
  $('sidResult').textContent = ok ? 'Choix enregistré. Demandez la clairance au Prévol.' : 'Vérifiez le code SID et la piste affichée.';
  if (ok) $('sidInput').value = '';
}
$('sidSet').onclick = () => submitSid(false);
$('sidReset').onclick = () => submitSid(true);
$('mapResend').onclick = async () => {
  $('mapResult').textContent = await window.api.resendMap() ? 'Instruction renvoyée. Vérifiez le plan et la synchronisation de Max.' : 'Envoi impossible. Vérifiez le journal ATC.';
};
function render(s) {
  $('mapTools').hidden = !s.mapAvailable;
  if (!s.mapAvailable) $('mapResult').textContent = '';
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

  const dep = a.departureInfo || {};
  const key = [p?.callsign,p?.origin.icao,p?.dest.icao,dep.rwy].join('/');
  if (key !== sidKey) { sidKey = key; $('sidInput').value = ''; $('sidResult').textContent = ''; }
  $('sidPanel').hidden = !p || !dep.rwy || !['gate','cleared'].includes(a.phase);
  $('sidPanel').dataset.rwy = dep.rwy || '';
  $('sidInfo').textContent = 'Piste ' + dep.rwy + ' · ' + (dep.sid ? 'SID ' + dep.sid + (dep.manual ? ' (manuelle)' : ' (SimBrief)') : 'Départ radar. Saisissez la SID vérifiée dans le FMS pour cette piste.');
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

  const showGsx = s.settings.gsxPushback && ['gate','cleared','push'].includes(a.phase);
  $('gsxStatus').hidden = !showGsx;
  $('gsxStatus').textContent = 'GSX · ' + (s.pushStatus || (s.gsxConnected ? 'Connecté' : 'En attente du serveur local'));
  const ia = a.initialAlt;
  $('clr').textContent = a.squawk && a.phase !== 'gate' && a.phase !== 'noplan'
    ? `${p.callsign} autorisé ${p.dest.icao} · ${a.clearanceDeparture?.sid || 'départ radar'} · piste ${a.clearanceDeparture?.rwy || a.depRwy || '—'} · montée ${ia ? (ia.kind === 'fl' ? 'FL' + String(ia.fl).padStart(3, '0') : ia.ft + ' ft') : a.clearanceDeparture?.sid ? 'voir la SID' : '—'} · transpondeur ${a.squawk}`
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
  const schedule = s.traffic.schedule;
  $('scheduleSummary').textContent = 'Horaires réels · ' + schedule.eligible + ' vols affichés autour de ta session · ' +
    schedule.base + ' lignes incluses · ' + schedule.imported + ' lignes importées';
  $('cLat').textContent = s.traffic.counts.lat + ' avion(s) LAT'; $('cOth').textContent = s.traffic.counts.others + ' autre(s) compagnie(s)';
  $('tTraffic').innerHTML = fl.length ? fl.slice(0, 120).map((f) => `<tr><td class="cs">${esc(f.callsign)}</td><td>${esc(f.from)} → ${esc(f.to)}</td><td>${hm(f.dep)}</td><td>${hm(f.arr)}</td><td>${esc(f.typeName || f.type || '…')}</td><td><span class="s-${esc(f.kind)}">${esc(f.status)}</span></td></tr>`).join('')
    : `<tr class="empty"><td colspan="6">${s.traffic.enabled ? 'Aucun vol pour le moment.' : 'Trafic désactivé (Réglages).'}</td></tr>`;
  $('tFoot').textContent = `Programme LAT ${s.traffic.program === 'serveur' ? 'synchronisé' : 'intégré'}. ` +
    (s.traffic.othersOn ? 'Les horaires des autres compagnies suivent l’heure du simulateur.' : 'Autres compagnies désactivées.');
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

// ---------- carte (sol et en route) ----------
// Une seule carte : molette = zoom, glisser = déplacer, boutons + / − / Suivre l'avion / Vue d'ensemble / Auto.
// « Auto » : vue du sol près d'un aéroport, vue en route ailleurs, centrée sur votre avion.
const view = { follow: true, auto: true, ppn: 4, lat: null, lon: null, w: 0, h: 0 };
const NM_M = 1852;
function mapApts() {
  const ap = (S && S.airports) || {}, pa = (S && S.planApts) || {};
  const one = (a, b) => (a && a.lat != null ? a : b && b.lat != null ? b : null);
  return { dep: one(ap.dep, pa.dep), arr: one(ap.arr, pa.arr) };
}
function routePts() {
  const ap = mapApts();
  return [ap.dep, ...((S && S.route) || []).filter((p) => !/^(TOC|TOD)$/.test(p.ident)), ap.arr].filter((p) => p && p.lat != null);
}
// rayon (NM) qui montre tout l'aéroport
function aptSpanNm(apt) {
  let span = 1500;
  const k = Math.cos(apt.lat * Math.PI / 180);
  for (const r of apt.runways || []) {
    const x = (r.lon - apt.lon) * 111320 * k, y = (r.lat - apt.lat) * 110540;
    span = Math.max(span, Math.abs(x) + r.lengthM / 2, Math.abs(y) + r.lengthM / 2);
  }
  return span * 1.15 / NM_M;
}
function nearestApt(u) {
  const ap = mapApts();
  return [ap.dep, ap.arr].filter(Boolean).sort((x, y) => (u ? dist(u, x) - dist(u, y) : 0))[0] || null;
}
function autoView(w, h) {
  const u = S.sim.user, apt = nearestApt(u);
  const half = Math.min(w, h) / 2 - 22;
  const ground = apt && (!u || u.onGround || dist(u, apt) * 60 <= 15);
  if (ground) { view.ppn = half / aptSpanNm(apt); if (!u || !view.follow) { view.lat = apt.lat; view.lon = apt.lon; } }
  else { view.ppn = half / ((S.settings && S.settings.radiusNm) || 80); }
  if (!u && !apt) { const pts = routePts(); if (pts.length) fitPoints(pts, w, h); }
}
function fitPoints(pts, w, h) {
  let la0 = 90, la1 = -90, lo0 = 180, lo1 = -180;
  for (const p of pts) { la0 = Math.min(la0, p.lat); la1 = Math.max(la1, p.lat); lo0 = Math.min(lo0, p.lon); lo1 = Math.max(lo1, p.lon); }
  view.lat = (la0 + la1) / 2; view.lon = (lo0 + lo1) / 2;
  const k = Math.cos(view.lat * Math.PI / 180);
  const wNm = Math.max(5, (lo1 - lo0) * 60 * k), hNm = Math.max(5, (la1 - la0) * 60);
  view.ppn = Math.min((w - 60) / wNm, (h - 60) / hNm);
}
const clampPpn = (v) => Math.max(0.15, Math.min(2500, v));
function toPx(p) { const k = Math.cos(view.lat * Math.PI / 180); return [view.w / 2 + (p.lon - view.lon) * 60 * k * view.ppn, view.h / 2 - (p.lat - view.lat) * 60 * view.ppn]; }
function toGeo(x, y) { const k = Math.cos(view.lat * Math.PI / 180); return { lon: view.lon + (x - view.w / 2) / (60 * k * view.ppn), lat: view.lat - (y - view.h / 2) / (60 * view.ppn) }; }
const fmtAlt = (ft) => (ft >= 10000 ? 'FL' + String(Math.round(ft / 100)).padStart(3, '0') : Math.round(ft) + ' ft');

function drawGround() {
  const cv = $('ground'); const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !S) return;
  const dpr = window.devicePixelRatio || 1; cv.width = w * dpr; cv.height = h * dpr;
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  view.w = w; view.h = h;
  const u = S.sim.user, ap = mapApts(), apt = nearestApt(u);
  if (view.auto) autoView(w, h);
  if (view.follow && u) { view.lat = u.lat; view.lon = u.lon; }
  if (view.lat == null) { const p = apt || routePts()[0]; if (p) { view.lat = p.lat; view.lon = p.lon; } }
  updMapBtns();
  c.font = '13px Segoe UI'; c.textAlign = 'center';
  if (view.lat == null) { c.fillStyle = '#C9D6EE'; c.fillText('Chargez votre plan SimBrief.', w / 2, h / 2); $('gTitle').textContent = 'Carte'; return; }
  const inView = (x, y, m) => x > -m && y > -m && x < w + m && y < h + m;
  const ppn = view.ppn;

  // titre : au sol / en route + distance jusqu'au T/D
  const tod = S.tod;
  let title = 'Carte';
  if (u && apt && (u.onGround || dist(u, apt) * 60 <= 15)) title = `${apt.icao} · ${u.onGround ? 'au sol' : 'proche de l’aéroport'}`;
  else if (u) title = `En route · ${fmtAlt(u.ialt || 0)}`;
  else if (S.atc && S.atc.plan) title = `${S.atc.plan.origin.icao} → ${S.atc.plan.dest.icao}`;
  if (u && tod && ap.arr && !u.onGround && dist(u, ap.arr) > dist(tod, ap.arr)) title += ` · T/D dans ${Math.round(dist(u, tod) * 60)} NM`;
  $('gTitle').textContent = title;

  // pistes des aéroports du plan
  for (const a of [ap.dep, ap.arr].filter(Boolean)) {
    for (const r of a.runways || []) {
      const [cx, cy] = toPx(r); const len = r.lengthM / NM_M * ppn;
      if (len < 3 || !inView(cx, cy, len)) continue;
      const wid = Math.max(len > 60 ? 5 : 2, (r.widthM || 45) / NM_M * ppn);
      c.save(); c.translate(cx, cy); c.rotate(r.hdg * Math.PI / 180);
      c.fillStyle = (S.atc.closed || []).includes(r.primary) ? '#6B2A36' : '#3B4F72'; c.fillRect(-wid / 2, -len / 2, wid, len);
      c.restore();
      if (len > 50) {
        c.fillStyle = '#C9D6EE'; c.font = '11px Consolas'; c.textAlign = 'center';
        const lab = (name, brg) => { const a2 = brg * Math.PI / 180; c.fillText(name, cx - Math.sin(a2) * (len / 2 + 12), cy + Math.cos(a2) * (len / 2 + 12)); };
        if (r.primary) lab(r.primary, r.hdg); if (r.secondary) lab(r.secondary, r.hdg + 180);
      }
    }
  }

  // itinéraire de roulage donné par le sol
  const tx = S.atc && S.atc.taxi;
  if (tx && tx.points && tx.points.length > 1) {
    c.strokeStyle = '#FFE08A'; c.lineWidth = 3; c.lineJoin = 'round'; c.beginPath();
    tx.points.forEach((p, i) => { const [x, y] = toPx(p); if (i) c.lineTo(x, y); else c.moveTo(x, y); }); c.stroke();
    const [ex, ey] = toPx(tx.points[tx.points.length - 1]);
    if (inView(ex, ey, 20)) {
      c.fillStyle = '#FFE08A'; c.beginPath(); c.arc(ex, ey, 5, 0, Math.PI * 2); c.fill();
      const lab = (tx.to || '') + (tx.via && tx.via.length ? ' · via ' + tx.via.map((v) => v.twy || ('piste ' + v.rwy)).join(', ') : '');
      c.font = '700 12px Segoe UI'; c.textAlign = 'left'; const tw = c.measureText(lab).width;
      c.fillStyle = 'rgba(15,37,71,.92)'; c.fillRect(ex + 8, ey - 9, tw + 10, 18); c.fillStyle = '#FFE08A'; c.fillText(lab, ex + 13, ey + 4);
    }
  }

  // cercles de distance autour de l'avion en vol
  if (u && !u.onGround) {
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500];
    const st = steps.find((s) => s * ppn >= 90) || 500;
    const [ux, uy] = toPx(u);
    c.strokeStyle = 'rgba(201,214,238,.16)'; c.lineWidth = 1; c.fillStyle = 'rgba(201,214,238,.5)'; c.font = '11px Consolas'; c.textAlign = 'left';
    for (const nm of [st, st * 2]) { c.beginPath(); c.arc(ux, uy, nm * ppn, 0, Math.PI * 2); c.stroke(); c.fillText(nm + ' NM', ux + 4, uy - nm * ppn + 12); }
  }

  // route SimBrief avec ses points
  const placed = [];
  const free = (x, y, tw) => { const r = [x, y - 11, tw, 14]; if (placed.some((q) => r[0] < q[0] + q[2] && q[0] < r[0] + r[2] && r[1] < q[1] + q[3] && q[1] < r[1] + r[3])) return false; placed.push(r); return true; };
  const pts = routePts();
  if (pts.length > 1) {
    c.strokeStyle = '#E94B8A'; c.lineWidth = 2; c.setLineDash([6, 4]); c.beginPath();
    pts.forEach((p, i) => { const [x, y] = toPx(p); if (i) c.lineTo(x, y); else c.moveTo(x, y); }); c.stroke(); c.setLineDash([]);
    c.font = '10px Consolas'; c.textAlign = 'left';
    for (const p of (S.route || [])) {
      if (/^(TOC|TOD)$/.test(p.ident)) continue;
      const [x, y] = toPx(p); if (!inView(x, y, 10)) continue;
      c.fillStyle = '#F2B6CE'; c.fillRect(x - 2.5, y - 2.5, 5, 5);
      const tw = c.measureText(p.ident).width + 4;
      if (free(x + 5, y - 4, tw)) c.fillText(p.ident, x + 6, y - 4);
    }
  }
  // T/D (début de descente)
  if (tod) {
    const [x, y] = toPx(tod);
    if (inView(x, y, 20)) {
      c.fillStyle = '#FFC24D'; c.strokeStyle = '#0F2547'; c.lineWidth = 2;
      c.beginPath(); c.moveTo(x, y - 8); c.lineTo(x + 8, y); c.lineTo(x, y + 8); c.lineTo(x - 8, y); c.closePath(); c.fill(); c.stroke();
      const lab = 'T/D' + (tod.estimated ? ' (estimé)' : '') + (tod.alt ? ' · ' + fmtAlt(tod.alt) : '');
      c.font = '700 12px Segoe UI'; c.textAlign = 'left';
      const tw = c.measureText(lab).width;
      c.fillStyle = '#FFC24D'; c.fillRect(x + 11, y - 9, tw + 10, 18);
      c.fillStyle = '#0F2547'; c.fillText(lab, x + 16, y + 4);
      placed.push([x + 11, y - 9, tw + 10, 18]);
    }
  }
  // aéroports
  for (const a of [ap.dep, ap.arr].filter(Boolean)) {
    const [x, y] = toPx(a); if (!inView(x, y, 40)) continue;
    if (aptSpanNm(a) * ppn > 120) continue; // assez zoomé : les pistes suffisent
    c.fillStyle = '#C9D6EE'; c.beginPath(); c.arc(x, y, 4, 0, Math.PI * 2); c.fill(); c.font = '700 12px Segoe UI'; c.textAlign = 'left'; c.fillText(a.icao, x + 7, y + 4);
  }

  const dot = (p, col, label, me) => {
    const [x, y] = toPx(p); if (!inView(x, y, 30)) return;
    c.fillStyle = col; c.beginPath(); c.arc(x, y, me ? 7 : 5, 0, Math.PI * 2); c.fill();
    c.font = (me ? '700 ' : '600 ') + '12px Segoe UI'; c.textAlign = 'left';
    const tw = c.measureText(label).width;
    c.fillStyle = me ? '#FFC24D' : 'rgba(15,37,71,.88)'; c.fillRect(x + 8, y - 9, tw + 10, 18);
    c.fillStyle = me ? '#0F2547' : '#FFFFFF'; c.fillText(label, x + 13, y + 4);
  };
  // trafic : les avions au sol seulement quand on est assez près
  for (const a of S.aircraft || []) {
    if (a.onGround && ppn < 25) continue;
    dot(a, a.isLat ? '#FF5A6B' : '#7FB0FF', a.callsign + (a.onGround ? (a.gs > 3 ? ' · roule' : '') : ' · ' + fmtAlt(a.alt)), false);
  }
  if (u) {
    const [ux, uy] = toPx(u); const hd = (u.hdg || 0) * Math.PI / 180;
    if (!u.onGround) { c.strokeStyle = '#FFC24D'; c.lineWidth = 2; c.beginPath(); c.moveTo(ux, uy); c.lineTo(ux + Math.sin(hd) * 26, uy - Math.cos(hd) * 26); c.stroke(); }
    dot(u, '#FFC24D', 'Vous', true);
  }
  // échelle
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500];
  const sNm = steps.find((s) => s * ppn >= 60) || 500;
  c.strokeStyle = '#C9D6EE'; c.lineWidth = 2; c.beginPath(); c.moveTo(14, h - 14); c.lineTo(14 + sNm * ppn, h - 14); c.stroke();
  c.fillStyle = '#C9D6EE'; c.font = '11px Consolas'; c.textAlign = 'left'; c.fillText(sNm + ' NM', 14, h - 20);
}
function updMapBtns() {
  $('mFollow').classList.toggle('on', view.follow);
  $('mFollow').disabled = !(S && S.sim.user);
  $('mAuto').classList.toggle('on', view.auto && view.follow);
}
function zoomAt(f, x, y) {
  const before = view.follow ? null : toGeo(x, y);
  view.ppn = clampPpn(view.ppn * f); view.auto = false;
  if (before) { const after = toGeo(x, y); view.lat += before.lat - after.lat; view.lon += before.lon - after.lon; }
  drawGround();
}
(() => {
  const cv = $('ground');
  cv.addEventListener('wheel', (e) => { e.preventDefault(); const r = cv.getBoundingClientRect(); zoomAt(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  let drag = null;
  cv.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, moved: false }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true; drag.x = e.clientX; drag.y = e.clientY;
    view.follow = false; view.auto = false;
    const k = Math.cos(view.lat * Math.PI / 180);
    view.lon -= dx / (60 * k * view.ppn); view.lat += dy / (60 * view.ppn);
    cv.classList.add('dragging'); drawGround();
  });
  const end = () => { drag = null; cv.classList.remove('dragging'); };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  cv.addEventListener('dblclick', (e) => { const r = cv.getBoundingClientRect(); zoomAt(2, e.clientX - r.left, e.clientY - r.top); });
  $('mIn').addEventListener('click', () => zoomAt(1.5, view.w / 2, view.h / 2));
  $('mOut').addEventListener('click', () => zoomAt(1 / 1.5, view.w / 2, view.h / 2));
  $('mFollow').addEventListener('click', () => { view.follow = !view.follow; drawGround(); });
  $('mAll').addEventListener('click', () => { const p = routePts(); if (!p.length) return; view.follow = false; view.auto = false; fitPoints(p, view.w, view.h); drawGround(); });
  $('mAuto').addEventListener('click', () => { view.follow = true; view.auto = true; drawGround(); });
})();
const dist = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos(a.lat * Math.PI / 180));
window.addEventListener('resize', () => { if (!$('trafic').hidden) drawGround(); });

// ---------- réglages ----------
function fillForm(st) {
  formLoaded = true;
  $('sGsxPushback').checked = st.gsxPushback !== false;
  $('sSimbrief').value = st.simbriefUser || ''; $('sLang').value = st.lang || 'auto'; $('sClosed').value = st.closed || ''; $('sHear').checked = st.hearOthers; $('sMyVoice').checked = st.myVoice !== false; $('sCopilot').checked = !!st.copilotMode; $('sGsxStand').checked = st.gsxStand !== false; $('sLowMem').checked = st.lowMemory === true; $('sTestChannel').checked = !!st.testChannel;
  $('sKey').value = st.azureKey || ''; $('sRegion').value = st.azureRegion || 'francecentral'; $('sRadio').checked = st.radioEffect;
  $('pttName').textContent = pttLabel(st.ptt);
  $('sTraffic').checked = st.traffic; $('sOthers').checked = st.others; $('sRadius').value = st.radiusNm; $('sMax').value = st.maxAi; $('sDensity').value = st.density; $('sBooked').checked = st.skipBooked;
  $('sCommunity').value = st.community || '';
}
$('save').addEventListener('click', async () => {
  const s = await window.api.save({
    gsxPushback: $('sGsxPushback').checked,
    simbriefUser: $('sSimbrief').value, lang: $('sLang').value, closed: $('sClosed').value, hearOthers: $('sHear').checked, myVoice: $('sMyVoice').checked, copilotMode: $('sCopilot').checked, gsxStand: $('sGsxStand').checked, lowMemory: $('sLowMem').checked, testChannel: $('sTestChannel').checked,
    azureKey: $('sKey').value, azureRegion: $('sRegion').value, radioEffect: $('sRadio').checked,
    traffic: $('sTraffic').checked, others: $('sOthers').checked, radiusNm: +$('sRadius').value, maxAi: +$('sMax').value, density: +$('sDensity').value,
    skipBooked: $('sBooked').checked
  });
  formLoaded = false; render(s);
  $('saved').textContent = 'Réglages enregistrés.'; setTimeout(() => { $('saved').textContent = ''; }, 3000);
});
async function loadSchedules(fetchOnline) {
  const buttons = [$('scheduleImport'), $('scheduleFetch')];
  for (const button of buttons) button.disabled = true;
  $('scheduleStatus').textContent = 'Chargement des horaires…';
  try {
    const r = fetchOnline ? await window.api.fetchSchedule({
      key:$('scheduleKey').value, icao:$('scheduleAirport').value, date:$('scheduleDate').value, direction:$('scheduleDirection').value
    }) : await window.api.importSchedule();
    $('scheduleStatus').textContent = r.canceled ? '' : r.error || (
      r.count + ' vols chargés.' + (r.partial ? ' Seule la première page a été importée.' : ''));
  } catch { $('scheduleStatus').textContent = 'Impossible de charger les horaires.'; }
  finally { for (const button of buttons) button.disabled = false; }
}
$('scheduleDate').value = new Date().toISOString().slice(0,10);
$('scheduleImport').addEventListener('click', () => loadSchedules(false));
$('scheduleFetch').addEventListener('click', () => loadSchedules(true));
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
  Radio.clear(); Radio.atisStop(); $('atisStop').hidden = true; $('chat').innerHTML = '';
  render(await window.api.cancelFlight());
});
$('resync').addEventListener('click', async () => render(await window.api.resync()));

window.api.onState(render);
window.api.onUpdate(() => { $('update').hidden = false; });
$('updBtn').addEventListener('click', () => window.api.installUpdate());
window.api.state().then(render);

$('openLog').addEventListener('click', () => window.api.openLog());
