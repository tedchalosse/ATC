'use strict';

const AvionicsND = (() => {
  const RAD = Math.PI / 180;
  const good = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
  const wrap = degrees => ((degrees + 180) % 360 + 360) % 360 - 180;
  const heading = degrees => (Math.round(degrees) % 360 + 360) % 360;
  const pad = (n, size = 3) => String(n).padStart(size, '0');

  function project(p, own, trueHeading) {
    if (!good(p) || !good(own) || !Number.isFinite(trueHeading)) return null;
    const north = (p.lat - own.lat) * 60;
    const east = wrap(p.lon - own.lon) * 60 * Math.cos(own.lat * RAD);
    const sin = Math.sin(trueHeading * RAD), cos = Math.cos(trueHeading * RAD);
    return { right: east * cos - north * sin, forward: north * cos + east * sin, nm: Math.hypot(north, east) };
  }

  function relativeAlt(targetAlt, ownAlt) {
    if (!Number.isFinite(targetAlt) || !Number.isFinite(ownAlt)) return '';
    const delta = Math.round((targetAlt - ownAlt) / 100);
    return (delta < 0 ? '−' : '+') + pad(Math.abs(delta), 2);
  }

  const arcHalf = 60 * RAD;
  const inArc = (p, range) => p && p.forward > 0 && p.nm <= range && Math.abs(Math.atan2(p.right, p.forward)) < arcHalf;
  const info = 'WX indisponible · aucune source météo connectée';
  // RainViewer public fournit uniquement la palette Universal Blue (schéma 2).
  // Les couleurs exactes de la palette (dBZ 15 à 60) permettent de reclasser
  // les échos mesurés sans inventer des précipitations à partir du fond.
  // Les signaux faibles (< 15 dBZ), gris/beige sur l'image native, sont masqués.
  const RADAR_GREEN = '88ddee 6cd1eb 51c5e8 36bae5 1baee2 00a3e0 009ad5 0091ca 0088bf 007fb4 0077aa 0070a3 00699c 006295 005b8e 005588 005180 004e78 004a70 004768'.split(' ');
  const RADAR_YELLOW = 'ffee00 ffe000 ffd200 ffc500 ffb700 ffaa00 ff9f00 ff9500 ff8b00 ff8100'.split(' ');
  const RADAR_RED = 'ff4400 f23600 e62800 d91b00 cd0d00 c10000 a80000 8f0000 760000 5d0000 ffaaff ff9fff ff95ff ff8bff ff81ff ff77ff'.split(' ');
  const RADAR_PALETTE = new Map();
  for (const [colors, band] of [[RADAR_GREEN,1],[RADAR_YELLOW,2],[RADAR_RED,3]]) {
    for (const hex of colors) RADAR_PALETTE.set(parseInt(hex,16),band);
  }
  const RADAR_DISPLAY = { 1:[37,205,97,225], 2:[255,205,35,235], 3:[245,61,57,245] };
  const radarImages = new WeakMap();
  function radarPixel(r,g,b,a) {
    if (a < 24) return null;
    const band = RADAR_PALETTE.get((r<<16)|(g<<8)|b);
    return RADAR_DISPLAY[band] || null;
  }
  function radarOverlay(img) {
    if (radarImages.has(img)) return radarImages.get(img);
    try {
      const out = document.createElement('canvas');
      out.width = img.naturalWidth; out.height = img.naturalHeight;
      const paint = out.getContext('2d',{willReadFrequently:true});
      paint.drawImage(img,0,0);
      const frame = paint.getImageData(0,0,out.width,out.height);
      const rgba = frame.data;
      for(let i=0;i<rgba.length;i+=4) {
        const color = radarPixel(rgba[i],rgba[i+1],rgba[i+2],rgba[i+3]);
        if (!color) { rgba[i+3]=0; continue; }
        rgba[i]=color[0];rgba[i+1]=color[1];rgba[i+2]=color[2];rgba[i+3]=color[3];
      }
      paint.putImageData(frame,0,0);
      radarImages.set(img,out);
      return out;
    } catch (e) {
      // Ne jamais afficher une météo de qualité inconnue en cas d'échec.
      return null;
    }
  }


  function draw(canvas, state, range = 20, showTraffic = true, weather = null) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h || ![5, 10, 20, 40, 80, 160, 200].includes(range)) return 'Radar indisponible';
    const dpi = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
    const W = Math.round(w * dpi), H = Math.round(h * dpi);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    const ctx = canvas.getContext('2d');
    if (!ctx) return 'Radar indisponible';
    ctx.setTransform(dpi, 0, 0, dpi, 0, 0);
    ctx.fillStyle = '#080d11';
    ctx.fillRect(0, 0, w, h);
    const write = (value, x, y, color = '#dce9ec', size = 12, align = 'left') => {
      ctx.font = size + 'px Consolas, monospace'; ctx.fillStyle = color; ctx.textAlign = align;
      ctx.fillText(value, x, y);
    };
    const stroke = (points, color, width = 1) => {
      ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = width;
      for (let i = 0; i < points.length; i++) {
        const [x,y] = points[i]; if (i) ctx.lineTo(x,y); else ctx.moveTo(x,y);
      }
      ctx.stroke();
    };
    const own = state?.sim?.user;
    if (!state?.sim?.connected || !good(own) || !Number.isFinite(own.hdg)) {
      write('EN ATTENTE DU SIMULATEUR', w / 2, h / 2, '#9cb2bc', 12, 'center');
      write('SIMULATION', 12, h - 12, '#728a98', 10);
      return 'En attente du simulateur';
    }
    const full = w > 620, cx = w / 2, cy = h - 25;
    const radius = Math.max(24, Math.min(h - 58, w * .42));
    const pos = p => [cx + p.right * radius / range, cy - p.forward * radius / range];
    const polar = (r,a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
    const mag = Number.isFinite(own.magHdg), compass = mag ? own.magHdg : own.hdg;
    write('HDG ' + pad(heading(compass)) + (mag ? ' MAG' : ' TRUE'), 12, 21, '#dce9ec', 12);
    write(range + ' NM', w - 12, 21, '#74dcf0', 12, 'right');
    const arc = r => ctx.arc(cx, cy, r, -Math.PI / 2 - arcHalf, -Math.PI / 2 + arcHalf);
    ctx.beginPath(); arc(radius); ctx.strokeStyle = '#a8bac3'; ctx.lineWidth = 1; ctx.stroke();
    ctx.setLineDash([3,5]); ctx.beginPath(); arc(radius / 2); ctx.strokeStyle = '#607c8a'; ctx.stroke(); ctx.setLineDash([]);
    for (let d = -55; d <= 55; d += 5) {
      stroke([polar(radius,d*RAD),polar(radius-(d%10===0?7:4),d*RAD)], '#c1d5dd');
      if (d % 20 === 0) {
        const [x,y] = polar(radius + 11,d*RAD);
        write(pad(Math.round(heading(compass+d) / 10) % 36, 2), x, y + 3, '#dce9ec', 10, 'center');
      }
    }
    const [ix,iy] = polar(radius - 1,0);
    stroke([[ix-4,iy+7],[ix,iy+2],[ix+4,iy+7],[ix-4,iy+7]], '#74dcf0');
    // Keep the plan and all traffic inside the forward-facing scan.
    ctx.save(); ctx.beginPath(); ctx.moveTo(cx,cy); arc(radius-2); ctx.closePath(); ctx.clip();
    // RainViewer fournit une mosaïque géoréférencée au sol orientée nord.
    // On la projette à la même échelle que le trafic puis on tourne l'image
    // en sens inverse du cap vrai, pour une vue ND ARC orientée vers l'avant.
    if(weather?.enabled && weather?.payload?.ok && weather?.image?.complete &&
       weather.image.naturalWidth>0 && Number.isFinite(weather.payload.metresParPixel)) {
      const tile=weather.payload;
      const offset=project({lat:tile.lat,lon:tile.lon},own,own.hdg);
      if(offset){
        const scale=radius/range, width=512*tile.metresParPixel/1852*scale;
        if(Number.isFinite(width)&&width>1){
          const imageX=cx+offset.right*scale,imageY=cy-offset.forward*scale;
          ctx.save();ctx.translate(imageX,imageY);ctx.rotate(-own.hdg*RAD);
          const overlay=radarOverlay(weather.image);
          if(overlay){ctx.imageSmoothingEnabled=false;ctx.globalAlpha=1;ctx.drawImage(overlay,-width/2,-width/2,width,width);}
          ctx.restore();
        }
      }
    }
    const points = (state.route || []).filter(p => !/^(TOC|TOD)$/.test(p.ident || '')).map(p=>project(p,own,own.hdg)).filter(Boolean);
    if (!own.onGround && points.length > 1) {
      // Draw only the filed polyline: never imply a direct-to that ATC did not clear.
      stroke(points.map(pos),'#67e5a0',1.25);
    }
    const seen = new Set(), plotted = [], observed = [];
    const now=Date.now();
    if (showTraffic) {
      for (const target of state.aircraft || []) {
        if (target.onGround) continue;
        const p = project(target,own,own.hdg);
        if (!inArc(p,range) || p.nm < .02) continue;
        if (target.callsign && seen.has(target.callsign)) continue;
        if (target.callsign) seen.add(target.callsign);
        plotted.push({ target, p });
      }
      plotted.sort((a,b)=>a.p.nm-b.p.nm);
      // Do not mix measured external observations with confirmed local simulator traffic.
      for(const target of state.traffic?.terminal?.radarObservations||[]){
        if(target.radarOnly!==true||target.source!=='adsb-terminal-radar'||!target.callsign||seen.has(target.callsign)||
          !Number.isFinite(target.at)||now-target.at<0||now-target.at>18000)continue;
        const p=project(target,own,own.hdg);
        if(!inArc(p,range)||p.nm<.02)continue;
        seen.add(target.callsign);observed.push({target,p});
      }
      observed.sort((a,b)=>a.p.nm-b.p.nm);
      for (const {target,p} of plotted.slice(0, full ? 35 : 12)) {
        const [x,y]=pos(p), c=target.isLat ? '#74dcf0' : '#dce9ec';
        stroke([[x,y-4],[x+4,y],[x,y+4],[x-4,y],[x,y-4]],c,1.15);
        const delta = relativeAlt(target.alt,own.alt);
        if (delta) write(delta,x+7,y-4,c,10);
        if (full && target.callsign) write(String(target.callsign).slice(0,14),x+7,y+9,c,10);
      }
      for(const {target,p} of observed.slice(0,Math.max(0,(full?35:12)-plotted.length))){
        const [x,y]=pos(p),c='#8DE4DA';ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);ctx.strokeStyle=c;ctx.lineWidth=1.5;ctx.stroke();
        const delta=relativeAlt(target.alt,own.alt),age=Math.floor((now-target.at)/1000);
        if(delta)write(delta,x+7,y-4,c,10);
        write((full?String(target.callsign).slice(0,14)+' · ':'')+'ADS-B seul '+age+'s',x+7,y+9,c,10);
      }
    }
    ctx.restore();
    stroke([[cx-9,cy],[cx+9,cy]],'#eee',1.4);
    stroke([[cx,cy-7],[cx,cy+6]],'#eee',1.4);
    stroke([[cx-4,cy+5],[cx+4,cy+5]],'#eee');
    write(weather?.enabled ? (weather?.payload?.ok?'WX SOL':'WX —'):'WX OFF',12,h-29,'#e6c27b',11);
    write(showTraffic ? 'TRAFIC SIM' : 'TRAFIC MASQUÉ',12,h-12,'#74dcf0',11);
    write('ARC',w-12,h-12,'#a8bac3',11,'right');
    const count = Math.min(plotted.length, full ? 35 : 12);
    const radarCount=Math.min(observed.length,Math.max(0,(full?35:12)-count));
    const wxStatus=weather?.enabled
      ? (weather?.payload?.ok ? 'Pluie sol RainViewer · '+weather.payload.ageMin+' min' : (weather?.status||info))
      : 'WX masquée';
    return (showTraffic ? count + (count > 1 ? ' appareils' : ' appareil') + ' affiché' + (count > 1 ? 's' : '') : 'Trafic masqué') + (radarCount?' · '+radarCount+' radar ADS-B seul (non injecté)':'') + ' · ' + wxStatus;
  }

  return { draw, project, inArc, relativeAlt, radarPixel };
})();
if (typeof module !== 'undefined') module.exports = AvionicsND;
