'use strict';
// Positions en temps réel, indépendantes de la date et de la vitesse du simulateur.
const geo = require('./geo');
const { splitCallsign } = require('./schedule');
const TTL = 120000;
function boxes(u, radius) {
  const dy = radius / 60 + 0.02;
  const min = Math.max(-90, u.lat - dy), max = Math.min(90, u.lat + dy);
  const dx = Math.min(180, dy / Math.cos(Math.max(Math.abs(min), Math.abs(max)) * Math.PI / 180));
  const l = u.lon - dx, r = u.lon + dx;
  const parts = dx === 180 ? [[-180,180]] : l < -180 ? [[l+360,180],[-180,r]] :
    r > 180 ? [[l,180],[-180,r-360]] : [[l,r]];
  return parts.map(([west,east]) => new URLSearchParams({
    lamin: Math.floor(min*10)/10, lamax: Math.ceil(max*10)/10,
    lomin: Math.floor(west*10)/10, lomax: Math.ceil(east*10)/10
  }).toString());
}

function project(f, now) {
  const seconds = Math.max(0, (now-f.stamp)/1000);
  return { ...geo.dest(f.pos, f.track, f.kt * seconds / 3600),
    alt: Math.max(6000, Math.min(55000, f.alt + f.vertical * Math.min(seconds,60))) };
}

function parse(rows, now) {
  const byId = new Map();
  for (const r of rows) {
    if (!Array.isArray(r) || r[8] !== false || !/^[0-9a-f]{6}$/i.test(r[0])) continue;
    const callsign = String(r[1] || '').trim().toUpperCase();
    const cs = splitCallsign(callsign);
    if (!cs || /^(LAT|FMY|CTM|RCH|NAF|GAF|BAF|IAM|SUI|SHL|DCM)$/.test(cs.airline)) continue;
    const lon = r[5], lat = r[6], metres = r[13] ?? r[7];
    if (![lon,lat,metres,r[3],r[9],r[10]].every(Number.isFinite) || Math.abs(lat)>90 || Math.abs(lon)>180 ||
        r[9] < 55 || r[9] > 350 || r[10] < 0 || r[10] > 360) continue;
    const alt = metres / 0.3048, stamp = r[3] * 1000;
    if (alt < 6000 || alt > 55000 || stamp < now-90000 || stamp > now+15000) continue;
    const icao24 = r[0].toLowerCase();
    if (byId.get(icao24)?.stamp >= stamp) continue;
    byId.set(icao24, { live:true, id:'live-'+icao24, icao24, callsign, airline:cs.airline, num:cs.num,
      pos:{lat,lon}, alt, track:r[10], kt:r[9]*3600/1852, stamp,
      vertical: Number.isFinite(r[11]) && Math.abs(r[11]) < 30 ? r[11]/0.3048 : 0 });
  }
  return [...byId.values()].sort((a,b)=>b.stamp-a.stamp);
}

class Sky {
  constructor(api, log) {
    this.api=api; this.log=log; this.reset();
  }
  reset(message='En attente du simulateur') {
    this.rows=[]; this.next=0; this.job=null; this.message=message; this.detected=0;
  }
  update(u, settings, now=Date.now()) {
    if (!settings.traffic || !settings.others || !settings.liveSky) return this.reset('Désactivé');
    if (!this.api.configured) return this.reset('Identifiants OpenSky requis');
    if (!u || !Number.isFinite(u.lat) || !Number.isFinite(u.lon) || (u.at && now-u.at>15000)) return this.reset();
    if (u.onGround || !(u.agl >= 5000)) return this.reset('En attente de 5 000 ft au-dessus du sol');
    if (this.job || now < this.next) return;
    this.message='Actualisation…';
    const token = {};
    this.job=token;
    return Promise.all(boxes(u,settings.radiusNm).map(q=>this.api.states(q))).then(parts=>{
      if (this.job !== token) return;
      this.rows=parse(parts.flat(),now);
      this.message='Relevé à '+new Date(now).toISOString().slice(11,19)+' UTC';
      this.next=now+60000;
      this.log('OpenSky en vol : '+this.rows.length+' positions exploitables dans la zone');
    }).catch(err=>{
      if (this.job !== token) return;
      this.next=now+(err.retryMs || 120000);
      this.message=(err.retryMs ? 'Quota atteint' : err.status === 401 || err.status === 403 ? 'Accès refusé' : 'Connexion indisponible')+
        ' · nouvel essai à '+new Date(this.next).toISOString().slice(11,19)+' UTC';
      this.log('OpenSky en vol : '+this.message);
    }).finally(()=>{ if(this.job===token) this.job=null; });
  }
  flights(u, mine, radius, now=Date.now()) {
    const seen=new Set([String(mine || '').replace(/\s/g,'').toUpperCase()]);
    const result=[];
    if (u) for (const f of this.rows) {
      if (seen.has(f.callsign) || now-f.stamp>TTL) continue;
      const pos=project(f,now), distance=geo.nm(u,pos);
      if (!(distance<=radius)) continue;
      seen.add(f.callsign);
      result.push({...f, distance, type:this.api.meta[f.icao24]?.type || ''});
    }
    this.detected=result.length;
    return result.sort((a,b)=>a.distance-b.distance);
  }
}
module.exports={Sky, boxes, parse, project};
