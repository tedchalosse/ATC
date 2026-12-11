'use strict';
// Voix de qualité (Microsoft Azure Speech) : les contrôleurs et les pilotes parlent,
// et votre voix est transformée en texte. La clé reste sur votre PC, dans les réglages.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Voix des contrôleurs : en France voix françaises ; ailleurs, anglais (britannique/américain).
// Les voix « Multilingual » françaises parlent anglais avec l'accent français.
const VOICES = {
  fr: ['fr-FR-HenriNeural', 'fr-FR-RemyMultilingualNeural', 'fr-FR-AlainNeural', 'fr-FR-ClaudeNeural', 'fr-FR-JeromeNeural', 'fr-FR-YvesNeural', 'fr-FR-DeniseNeural', 'fr-FR-VivienneMultilingualNeural'],
  frAccentEn: ['fr-FR-RemyMultilingualNeural', 'fr-FR-VivienneMultilingualNeural'],
  en: ['en-GB-RyanNeural', 'en-GB-ThomasNeural', 'en-US-GuyNeural', 'en-US-DavisNeural', 'en-GB-SoniaNeural', 'en-US-JennyNeural', 'en-GB-AlfieNeural', 'en-US-TonyNeural']
};

function hash(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

// Une voix stable par poste (« De Gaulle Tour ») ou par pilote (« pilot-AFR1534 »)
function voiceFor(key, lang, country) {
  if (lang === 'fr') return VOICES.fr[hash(key) % VOICES.fr.length];
  if (country === 'fr') return VOICES.frAccentEn[hash(key) % VOICES.frAccentEn.length];
  return VOICES.en[hash(key) % VOICES.en.length];
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

function ssml(text, voice, lang, rate) {
  const xmlLang = voice.slice(0, 5);
  const speak = lang === 'fr' ? 'fr-FR' : 'en-US';
  const inner = `<prosody rate="${rate || '+8%'}">${esc(text)}</prosody>`;
  // une voix multilingue garde son accent mais parle la langue demandée
  const body = /Multilingual/.test(voice) ? `<lang xml:lang="${speak}">${inner}</lang>` : inner;
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${xmlLang}"><voice name="${voice}">${body}</voice></speak>`;
}

class Voice {
  constructor(dir, opts) {
    this.dir = path.join(dir, 'voix-cache');
    this.fetch = (opts && opts.fetch) || globalThis.fetch;
    this.key = ''; this.region = 'francecentral';
    this.error = '';
  }
  setKey(key, region) { this.key = String(key || '').trim(); this.region = String(region || 'francecentral').trim().toLowerCase().replace(/\s+/g, ''); }
  get ready() { return !!this.key; }

  // → Buffer mp3 (ou null si pas de clé)
  async speak(text, voice, lang, rate) {
    if (!this.key || !text) return null;
    const body = ssml(text, voice, lang, rate);
    const id = crypto.createHash('sha1').update(body).digest('hex');
    const file = path.join(this.dir, id + '.mp3');
    try { return fs.readFileSync(file); } catch (e) { /* pas encore en cache */ }
    const r = await this.fetch(`https://${this.region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: { 'Ocp-Apim-Subscription-Key': this.key, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3', 'User-Agent': 'ATC-LAT' },
      body
    });
    if (!r.ok) { this.error = r.status === 401 ? 'Clé Azure refusée : vérifiez la clé et la région dans les Réglages.' : r.status === 429 ? 'Quota Azure atteint pour le moment.' : 'Azure a répondu ' + r.status + '.'; throw new Error(this.error); }
    this.error = '';
    const buf = Buffer.from(await r.arrayBuffer());
    try { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(file, buf); this.trim(); } catch (e) { /* cache impossible */ }
    return buf;
  }

  // garde le cache sous ~300 fichiers
  trim() {
    try {
      const files = fs.readdirSync(this.dir).map((f) => ({ f, t: fs.statSync(path.join(this.dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const x of files.slice(300)) fs.unlinkSync(path.join(this.dir, x.f));
    } catch (e) { /* rien */ }
  }

  // wav (Buffer PCM 16 bits, 16 kHz, mono) → texte
  async listen(wav, lang) {
    if (!this.key) throw new Error('Ajoutez votre clé Azure dans les Réglages pour parler au contrôle.');
    const language = lang === 'fr' ? 'fr-FR' : 'en-US';
    const r = await this.fetch(`https://${this.region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${language}&format=simple&profanity=raw`, {
      method: 'POST',
      headers: { 'Ocp-Apim-Subscription-Key': this.key, 'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000', Accept: 'application/json' },
      body: wav
    });
    if (!r.ok) throw new Error(r.status === 401 ? 'Clé Azure refusée : vérifiez la clé et la région dans les Réglages.' : 'Reconnaissance vocale indisponible (' + r.status + ').');
    const j = await r.json();
    if (j.RecognitionStatus !== 'Success') return '';
    return String(j.DisplayText || '').trim();
  }
}

module.exports = { Voice, voiceFor, ssml, VOICES };
