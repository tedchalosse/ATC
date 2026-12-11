'use strict';
// Météo réelle d'un aéroport (METAR, service gratuit aviationweather.gov, sans compte).
// Sert pour l'aéroport d'arrivée : en vol, le simulateur ne donne que la météo autour de l'avion.
const URL = 'https://aviationweather.gov/api/data/metar';

// une ligne du service → { wind, temp, dew, qnh, visKm, cavok, clouds, raw, at }
function parse(m) {
  if (!m || !m.icaoId) return null;
  const vrb = m.wdir === 'VRB';
  const dir = vrb ? null : Number(m.wdir);
  const kt = Number(m.wspd) || 0;
  const visRaw = String(m.visib == null ? '' : m.visib);
  const sm = parseFloat(visRaw);
  const visKm = /\+/.test(visRaw) || sm >= 6 ? 10 : Number.isFinite(sm) ? Math.round(sm * 1.609 * 10) / 10 : null;
  const clouds = [].concat(m.clouds || []).filter((c) => c && c.cover && c.base != null).map((c) => ({ cover: c.cover, baseFt: Number(c.base) }));
  const low = clouds.filter((c) => ['BKN', 'OVC'].includes(c.cover)).sort((a, b) => a.baseFt - b.baseFt)[0];
  return {
    icao: m.icaoId, raw: m.rawOb || '', at: m.reportTime ? Date.parse(m.reportTime.replace(' ', 'T') + (/Z$/.test(m.reportTime) ? '' : 'Z')) : null,
    wind: { dir: Number.isFinite(dir) ? dir : null, kt, gust: Number(m.wgst) || null, vrb },
    temp: m.temp != null ? Math.round(Number(m.temp)) : null, dew: m.dewp != null ? Math.round(Number(m.dewp)) : null,
    qnh: m.altim != null ? Math.round(Number(m.altim)) : null, visKm, clouds,
    cavok: /CAVOK/.test(m.rawOb || '') || (visKm >= 10 && !clouds.some((c) => c.baseFt < 5000 && c.cover !== 'FEW' && c.cover !== 'SKC'))
  };
}

class Metar {
  constructor(opts) { this.fetch = (opts && opts.fetch) || globalThis.fetch; this.cache = new Map(); }
  async get(icao) {
    const k = String(icao || '').toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(k)) return null;
    const c = this.cache.get(k);
    if (c && Date.now() - c.t < 10 * 60000) return c.v;
    try {
      const r = await this.fetch(`${URL}?ids=${k}&format=json`);
      if (!r.ok) throw new Error('METAR ' + r.status);
      const t = await r.text();
      const v = parse((t ? JSON.parse(t) : [])[0]);
      this.cache.set(k, { t: Date.now(), v });
      return v;
    } catch (e) {
      this.cache.set(k, { t: Date.now() - 8 * 60000, v: c ? c.v : null }); // nouvel essai dans 2 min
      return c ? c.v : null;
    }
  }
}

module.exports = { Metar, parse };
