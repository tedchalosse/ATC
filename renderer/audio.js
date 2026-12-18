'use strict';
// Son de la radio : lecture des messages l'un après l'autre avec l'effet radio
// (son de casque, léger grésillement, clic au début et à la fin), et enregistrement du micro en WAV 16 kHz.
window.Radio = (() => {
  let ctx = null;
  const ac = () => { if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); return ctx; };
  let effect = true;
  const queue = [];
  let generation = 0;
  const ambient = item => item.kind === 'ai' || item.kind === 'atc-ai';
  let playing = false, currentItem = null;
  let pttCapture = false, pttPriority = false;
  function cancelAmbient() {
    generation++;
    for (let i=queue.length-1;i>=0;i--) if (ambient(queue[i])) queue.splice(i,1);
    if (currentItem && ambient(currentItem)) {
      currentItem.cancelled=true;
      currentItem.abort?.();
    }
  }
  let onStart = null;
  // pause entre deux messages, comme en vrai : celui qui répond prend une seconde ou deux avant d'appuyer sur l'alternat
  let lastEnd = 0, lastWho = null;
  const who = (item) => (item.kind === 'atc' || item.kind === 'atc-ai') ? 'ctl' : (item.kind === 'me' ? 'me' : 'ai:' + (item.from || ''));
  function gapFor(prev, next) {
    if (!prev) return 0;
    if (prev === next) return 300 + Math.random() * 300;            // même personne qui enchaîne
    if (next === 'ctl') return 900 + Math.random() * 900;            // le contrôleur répond à un pilote
    return 1100 + Math.random() * 1300;                              // un pilote répond au contrôleur
  }

  function noiseBuffer(c, sec) {
    const b = c.createBuffer(1, Math.ceil(c.sampleRate * sec), c.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }
  function click(c, t, gain) {
    const src = c.createBufferSource(); src.buffer = noiseBuffer(c, 0.035);
    const g = c.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.035);
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800;
    src.connect(bp).connect(g).connect(window.OutputVolume.output(c)); src.start(t); return src;
  }
  function curve(amount) {
    const n = 1024, k = amount, out = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i * 2) / n - 1; out[i] = ((1 + k) * x) / (1 + k * Math.abs(x)); }
    return out;
  }

  async function playOne(item) {
    const c = ac();
    const bytes = Uint8Array.from(atob(item.audio), (ch) => ch.charCodeAt(0));
    const buf = await c.decodeAudioData(bytes.buffer.slice(0));
    if (item.cancelled) return;
    const t0 = c.currentTime + 0.05;
    const src = c.createBufferSource(); src.buffer = buf;
    if (!effect) {
      src.connect(window.OutputVolume.output(c));
      return new Promise(r=> {
        src.onended=r;
        item.abort=()=>{try { src.stop(); } catch (_) {} r();};
        src.start(t0);
      });
    }
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 380;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3000;
    const sh = c.createWaveShaper(); sh.curve = curve(item.kind === 'ai' ? 14 : 8);
    const out = c.createGain(); out.gain.value = item.kind === 'ai' ? 0.55 : 0.75;
    src.connect(hp).connect(lp).connect(sh).connect(out).connect(window.OutputVolume.output(c));
    // souffle radio pendant le message
    const n = c.createBufferSource(); n.buffer = noiseBuffer(c, buf.duration + 0.25);
    const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 2200; nf.Q.value = 0.6;
    const ng = c.createGain(); ng.gain.value = item.kind === 'ai' ? 0.05 : 0.03;
    n.connect(nf).connect(ng).connect(window.OutputVolume.output(c));
    const startClick=click(c, t0 - 0.03, 0.25); n.start(t0); src.start(t0 + 0.08);
    const endClick=click(c, t0 + 0.1 + buf.duration, 0.3);
    return new Promise(r=>{
      item.abort=()=>{for(const sound of [src,n,startClick,endClick]){try { sound.stop(); } catch (_) {}} r();};
      src.onended=()=>{try { n.stop(); } catch (_) {} setTimeout(r,350);};
    });
  }

  async function pump() {
    if (playing || pttCapture) return;
    playing = true;
    while (queue.length && !pttCapture) {
      const item = queue.shift();
      currentItem=item;
      const w = who(item);
      // on n'attend que si le message arrive juste après le précédent (s'il arrive plus tard, la pause a déjà eu lieu)
      const wait = gapFor(lastWho, w) - (Date.now() - lastEnd);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (ambient(item) && (pttPriority || item.cancelled || item.generation!==generation)) {
        currentItem=null; continue;
      }
      if (pttCapture) { queue.unshift(item); currentItem=null; break; }
      let result = 'failed';
      try {
        if (onStart) onStart(item);
        duck(true);
        if (item.audio) { await playOne(item); result = 'audio'; }
        else { await new Promise(r => setTimeout(r, 400)); result = 'text'; }
      } catch (e) { console.log('[radio]', e.message); }
      if (item.done) item.done(item.cancelled?'failed':result);
      if (!item.cancelled) { lastEnd=Date.now(); lastWho=w; }
      currentItem=null;
    }
    duck(pttCapture);
    playing = false;
  }

  // ---------- micro ----------
  let stream = null, recNode = null, recSrc = null, chunks = [], recRate = 48000;
  async function startRec() {
    const c = ac();
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    recSrc = c.createMediaStreamSource(stream);
    recNode = c.createScriptProcessor(4096, 1, 1);
    recRate = c.sampleRate; chunks = [];
    recNode.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    recSrc.connect(recNode); recNode.connect(c.destination);
    click(c, c.currentTime, 0.15);
  }
  function stopRec() {
    if (!recNode) return null;
    recNode.disconnect(); recSrc.disconnect(); stream.getTracks().forEach((t) => t.stop());
    recNode = null;
    const len = chunks.reduce((a, b) => a + b.length, 0);
    if (len < recRate * 0.3) return null; // trop court
    const all = new Float32Array(len); let o = 0; for (const ch of chunks) { all.set(ch, o); o += ch.length; }
    // rééchantillonnage simple vers 16 kHz
    const ratio = recRate / 16000, outLen = Math.floor(len / ratio), pcm = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) { const s = all[Math.floor(i * ratio)]; pcm[i] = Math.max(-1, Math.min(1, s)) * 0x7fff; }
    const wav = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(wav);
    const w = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
    new Int16Array(wav, 44).set(pcm);
    return new Uint8Array(wav);
  }

  // ATIS : joué en boucle sur son propre canal (comme une deuxième radio), jusqu'à l'arrêt
  let atisSrc = null, atisGain = null;
  async function atisStart(b64, onEnd) {
    atisStop();
    const c = ac();
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const buf = await c.decodeAudioData(bytes.buffer.slice(0));
    const gap = c.createBuffer(1, Math.ceil(c.sampleRate * (buf.duration + 2.5)), c.sampleRate);
    gap.getChannelData(0).set(buf.getChannelData(0)); // message + 2,5 s de silence, puis on recommence
    atisSrc = c.createBufferSource(); atisSrc.buffer = gap; atisSrc.loop = true;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 300;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
    atisGain = c.createGain(); atisGain.gain.value = 0.55;
    atisSrc.connect(effect ? hp : atisGain); if (effect) hp.connect(lp).connect(atisGain);
    atisGain.connect(window.OutputVolume.output(c));
    atisSrc.onended = () => { if (onEnd) onEnd(); };
    atisSrc.start();
  }
  function atisStop() { if (atisSrc) { try { atisSrc.stop(); } catch (e) { /* rien */ } atisSrc = null; } }
  // le contrôleur passe devant l'ATIS : on baisse l'ATIS pendant ses messages
  function duck(on) { if (atisGain) atisGain.gain.value = on ? 0.12 : 0.55; }

  return {
    atisStart, atisStop, duck, get atisOn() { return !!atisSrc; },
    setEffect: (on) => { effect = !!on; },
    play: (item) => {
      if (ambient(item) && pttPriority) return;
      // Un message du pilote ou du contrôleur passe devant le trafic radio ambiant.
      if (!ambient(item)) {
        generation++;
        for (let i = queue.length - 1; i >= 0; i--) if (ambient(queue[i])) queue.splice(i, 1);
      }
      item.generation = generation;
      queue.push(item);
      pump();
    },
    clear: () => { generation++; for (const item of queue.splice(0)) item.done?.('failed'); },
    onStart: (cb) => { onStart = cb; },
    playRaw: (b64) => playOne({ audio: b64, kind: 'atc' }),
    unlock: () => ac(),
    beginPtt:()=>{pttPriority=true;pttCapture=true;cancelAmbient();duck(true);},
    endPttCapture:()=>{pttCapture=false;if(!playing)duck(false);pump();},
    releasePtt:()=>{pttPriority=false;pttCapture=false;if(!playing)duck(false);pump();},
    startRec, stopRec,
    get busy() { return playing; }
  };
})();
