'use strict';

const mapView = { mode: 'follow', auto: true, zoom: 4, lat: null, lon: null, width: 0, height: 0 };
const miniMapView = { mode: 'follow', auto: true, zoom: 4, lat: null, lon: null, width: 0, height: 0 };
const NM_M = 1852;
const wrapLon = lon => ((lon + 180) % 360 + 360) % 360 - 180;
const validPos = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon);
const lonScale = lat => Math.max(0.001, Math.cos(lat * Math.PI / 180));
const offset = (p, origin) => [wrapLon(p.lon - origin.lon) * 60 * lonScale(origin.lat), (p.lat - origin.lat) * 60];
const distance = (a, b) => Math.hypot(...offset(a, b));
const fmtAlt = ft => ft >= 10000 ? 'FL' + String(Math.round(ft / 100)).padStart(3, '0') : Math.round(ft) + ' ft';
const clampZoom = zoom => Math.max(0.15, Math.min(2500, zoom));


let selectedTraffic = null, trafficHits = [];
const trafficKey = a => Number.isInteger(a?.objectId)
  ? 'id:' + a.objectId : [a?.callsign, a?.source || (a?.isLat ? 'lat' : 'scheduled')].join(':');
const isTrackedTraffic = (a, now) => validPos(a) && typeof a.callsign === 'string' && a.callsign.length > 0 &&
  (!Number.isFinite(a.seenAt ?? a.at) || Math.abs(now - (a.seenAt ?? a.at)) <= 12000);
const isRadarObservation=(a,now)=>a?.radarOnly===true&&a.source==='adsb-terminal-radar'&&validPos(a)&&typeof a.callsign==='string'&&Number.isFinite(a.at)&&now-a.at>=0&&now-a.at<=18000;
const radarLabel=(a,now)=>'ADS-B seul · '+Math.max(0,Math.floor((now-a.at)/1000))+' s';
const trafficNumber = new Intl.NumberFormat('fr-FR');
function relativeTraffic(user, aircraft) {
  const rad = Math.PI / 180;
  const u = user.lat * rad, a = aircraft.lat * rad, dLon = wrapLon(aircraft.lon - user.lon) * rad;
  const h = Math.sin((a - u) / 2) ** 2 + Math.cos(a) * Math.cos(u) * Math.sin(dLon / 2) ** 2;
  const nm = 3440.065 * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
  const flyHeading = user.hdg;
  const bearing = Math.atan2(Math.sin(dLon) * Math.cos(a), Math.cos(u) * Math.sin(a) -
    Math.sin(u) * Math.cos(a) * Math.cos(dLon)) / rad;
  const relative = ((bearing - flyHeading) % 360 + 360) % 360;
  const direction = nm < 0.1 ? 'tout près' : Number.isFinite(flyHeading) ?
    ['droit devant','devant à droite','à droite','derrière à droite','droit derrière','derrière à gauche','à gauche','devant à gauche'][Math.round(relative / 45) % 8] : 'direction indisponible';
  const delta = Number.isFinite(user.alt) && Number.isFinite(aircraft.alt) ?
    Math.round((aircraft.alt - user.alt) / 100) * 100 : null;
  const altitude = delta === null ? 'écart d’altitude indisponible' : delta === 0 ? 'à la même altitude'
    : (delta > 0 ? '+' : '−') + trafficNumber.format(Math.abs(delta)) + ' ft';
  return direction + ' · ' + (nm < 1 ? '< 1' : trafficNumber.format(Math.round(nm))) + ' NM · ' + altitude;
}
function updateTrafficSelection(user, contacts) {
  const a = user && contacts.find(a => trafficKey(a) === selectedTraffic);
  const panel = $('gTrafficSelection');
  if (!a) { selectedTraffic = null; panel.hidden = true; return; }
  const status = a.callsign + (a.historical ? ' · Historique observé' : a.radarOnly?' · Observé sur radar, non injecté · '+radarLabel(a,Date.now()):'') + ' · ' + relativeTraffic(user, a);
  const label = $('gTrafficSelectionText');
  if (label.textContent !== status) label.textContent = status;
  panel.hidden = false;
}

function mapAirports() {
  const { airports = {}, planApts = {} } = S;
  const planned = planApts || {};
  const dep = !S.sim.connected&&validPos(planned.dep)?planned.dep:validPos(airports.dep) ? airports.dep : planned.dep;
  const arr = !S.sim.connected&&validPos(planned.arr)?planned.arr:validPos(airports.arr) ? airports.arr : planned.arr;
  return [dep, arr].filter(validPos).filter((a, i, all) => all.findIndex(b => a.icao === b.icao) === i);
}
function routePts() {
  const ap = S.airports || {}, plan = S.planApts || {};
  return [validPos(ap.dep) ? ap.dep : plan.dep, ...(S.route || []).filter(p => !/^(TOC|TOD)$/.test(p.ident)),
    validPos(ap.arr) ? ap.arr : plan.arr].filter(validPos);
}
function nearbyAirport(user) {
  const airports = mapAirports();
  if (!user) return airports[0] || null;
  const nearest = airports.sort((a, b) => distance(user, a) - distance(user, b))[0];
  return nearest && distance(user, nearest) <= 8 ? nearest : null;
}
function centerMap(p, view = mapView) { view.lat = p.lat; view.lon = p.lon; }
function fitRoute(points, w, h) {
  const lat = points.map(p => p.lat), lon = [points[0].lon];
  for (let i = 1; i < points.length; i++) lon.push(lon[i - 1] + wrapLon(points[i].lon - points[i - 1].lon));
  const minLat = Math.min(...lat), maxLat = Math.max(...lat), minLon = Math.min(...lon), maxLon = Math.max(...lon);
  centerMap({ lat: (minLat + maxLat) / 2, lon: wrapLon((minLon + maxLon) / 2) });
  mapView.zoom = clampZoom(Math.min((w - 64) / Math.max(1, (maxLon - minLon) * 60 * lonScale(mapView.lat)),
    (h - 64) / Math.max(1, (maxLat - minLat) * 60)));
}
function mapPixel(p, view) {
  const [x, y] = offset(p, view);
  return [view.width / 2 + x * view.zoom, view.height / 2 - y * view.zoom];
}
function mapGeo(x, y, view = mapView) {
  return { lon: view.lon + (x - view.width / 2) / (60 * lonScale(view.lat) * view.zoom),
    lat: view.lat - (y - view.height / 2) / (60 * view.zoom) };
}
// Exact inverse of mapPixel with the new centre latitude: preserve the geographic
// point under the pointer even where longitude scale changes with latitude.
function anchorMiniMap(p, x, y) {
  const v=miniMapView;
  v.lat=Math.max(-89.9,Math.min(89.9,p.lat+(y-v.height/2)/(60*v.zoom)));
  v.lon=wrapLon(p.lon-(x-v.width/2)/(60*lonScale(v.lat)*v.zoom));
}
function bindMiniMap() {
  const cv=$('groundMini'), v=miniMapView;
  const ready=()=>!cv.hidden&&validPos(v)&&v.width>0&&v.height>0;
  const point=e=>{const r=cv.getBoundingClientRect();return [e.clientX-r.left-cv.clientLeft,e.clientY-r.top-cv.clientTop];};
  const manual=()=>{v.mode='pan';v.auto=false;};
  let drag=null;
  const end=e=>{if(drag?.id===e.pointerId){drag=null;cv.classList.remove('dragging');}};
  cv.addEventListener('pointerdown',e=>{
    if(!ready()||e.button!==0||!e.isPrimary||drag)return;
    const [x,y]=point(e);drag={id:e.pointerId,x,y,anchor:mapGeo(x,y,v),moved:false};
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove',e=>{
    if(!drag||e.pointerId!==drag.id)return;
    if(!ready()){end(e);return;}
    const [x,y]=point(e);
    if(!drag.moved&&Math.hypot(x-drag.x,y-drag.y)<3)return;
    drag.moved=true;manual();anchorMiniMap(drag.anchor,x,y);
    cv.classList.add('dragging');drawGround(true);
  });
  for(const name of ['pointerup','pointercancel','lostpointercapture'])cv.addEventListener(name,end);
  cv.addEventListener('wheel',e=>{
    if(!ready()||!e.deltaY)return;
    e.preventDefault();const [x,y]=point(e), anchor=mapGeo(x,y,v);
    manual();v.zoom=clampZoom(v.zoom*(e.deltaY<0?1.25:0.8));anchorMiniMap(anchor,x,y);drawGround(true);
  },{passive:false});
}

let airportLayer = null;
let photoLayer=null;
function getPhotoLayer(apt){
  if(!apt||!S.atc?.plan||!window.api.airportPhoto||typeof document==='undefined'||!document.body.classList.contains('lat-wide'))return null;
  const key=apt.icao+':'+apt.lat+':'+apt.lon;
  if(photoLayer?.key!==key){
    const layer={key,status:'Vue aérienne IGN : chargement…',image:null,bounds:null};
    photoLayer=layer;
    window.api.airportPhoto(apt.icao).then(result=>{
      if(photoLayer!==layer)return;
      const b=result?.bounds;
      if(!result?.ok||result.icao!==apt.icao||!b||![b.south,b.west,b.north,b.east].every(Number.isFinite)||b.north<=b.south||b.east<=b.west||apt.lat<b.south||apt.lat>b.north||apt.lon<b.west||apt.lon>b.east||!result.image?.startsWith('data:image/jpeg;base64,')){
        layer.status=result?.status||'Vue aérienne indisponible';return;
      }
      const im=new Image();
      im.onload=()=>{if(photoLayer!==layer)return;layer.image=im;layer.bounds=b;layer.status=result.credit||'© IGN · BD ORTHO';if(!$('radio').hidden&&!$('groundMini').hidden)drawGround(true);};
      im.onerror=()=>{layer.status='Vue aérienne indisponible';if(!$('radio').hidden&&!$('groundMini').hidden)drawGround(true);};
      im.src=result.image;
    }).catch(()=>{layer.status='Vue aérienne indisponible';}).finally(()=>{
      if(photoLayer===layer&&!$('radio').hidden&&!$('groundMini').hidden)drawGround(true);
    });
  }
  return photoLayer;
}

function getAirportLayer(apt) {
  if (!apt || S.mapAirports?.[apt.icao] !== 'ready') {
    airportLayer = null;
    return null;
  }
  if (airportLayer?.icao !== apt.icao) {
    const layer = { icao: apt.icao, geometry: null, failed: false };
    airportLayer = layer;
    window.api.airportMap(apt.icao).then(geometry => {
      layer.geometry = geometry;
      layer.failed = !geometry;
    }).catch(() => { layer.failed = true; }).finally(() => {
      if (airportLayer !== layer) return;
      if (!$('trafic').hidden) drawGround();
      if (!$('radio').hidden && !$('groundMini').hidden) drawGround(true);
    });
  }
  return airportLayer;
}

function localReference(user, geometry) {
  if (!user?.onGround || !geometry) return '';
  if (user.gs < 5) {
    let stand, best = Infinity;
    for (const p of geometry.stands) {
      if (!p.name) continue;
      const d = distance(p, user) * NM_M;
      if (d <= Math.min(55, Math.max(18, p.radius || 0)) && d < best) { stand = p; best = d; }
    }
    if (stand) return 'Près du poste ' + stand.name;
  }
  let taxiway, best = 45;
  for (const p of geometry.paths) {
    if (!p.name || p.parking) continue;
    const [ax, ay] = offset(p.a, user), [bx, by] = offset(p.b, user);
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy) * NM_M;
    if (d < best) { best = d; taxiway = p.name; }
  }
  return taxiway ? 'Près de la voie ' + taxiway : '';
}

function updateMapHeader(user, apt, surface, layer, showRoute, taxi, hasCenter) {
  let title = apt ? apt.icao : 'Carte';
  if (user?.onGround) title = apt ? apt.icao + ' · Au sol' : 'Au sol';
  if (user && !user.onGround) {
    title = 'En vol · ' + fmtAlt(user.ialt || 0);
    const arrival = S.airports?.arr || S.planApts?.arr;
    if (showRoute && validPos(S.tod) && validPos(arrival) && distance(user, arrival) > distance(S.tod, arrival)) {
      title += ' · T/D dans ' + Math.round(distance(user, S.tod)) + ' NM';
    }
  }
  $('gTitle').textContent = title;
  const coords = user && [Math.abs(user.lat).toFixed(5) + '° ' + (user.lat < 0 ? 'S' : 'N'),
    Math.abs(user.lon).toFixed(5) + '° ' + (user.lon < 0 ? 'O' : 'E')].join(' · ');
  const hdg = user?.magHdg;
  const heading = Number.isFinite(hdg) ? 'Cap ' + String((Math.round(hdg) + 360) % 360).padStart(3, '0') + '° M' : '';
  $('gLocation').textContent = user ? [localReference(user, layer?.geometry), coords, heading].filter(Boolean).join('  ·  ')
    : S.sim.connected ? 'En attente de la position de votre avion' : 'Connectez MSFS pour afficher votre position';
  const geometry = layer?.geometry;
  const info = !surface ? '' : geometry ? 'Plan au sol fourni par MSFS'
    : !S.sim.connected ? 'Connectez MSFS pour charger le plan au sol'
      : layer?.failed || S.mapAirports?.[apt.icao] === 'missing' ? 'Voies et postes indisponibles pour cet aéroport'
        : 'Chargement du plan au sol depuis MSFS…';
  $('gData').textContent = info;
  $('gData').hidden = !info;
  $('gTaxiLegend').hidden = !geometry;
  $('gClearanceLegend').hidden = !taxi;
  $('gRouteLegend').hidden = !showRoute;
  $('mFollow').disabled = !user;
  $('mAirport').disabled = !apt;
  $('mAll').disabled = routePts().length < 2;
  for (const id of ['mIn', 'mOut']) $(id).disabled = !hasCenter;
  for (const [id, mode] of [['mFollow', 'follow'], ['mAirport', 'airport'], ['mAll', 'route']]) {
    const active = mapView.mode === mode && (mode !== 'follow' || !!user);
    $(id).classList.toggle('on', active);
    $(id).setAttribute('aria-pressed', String(active));
  }
}

function drawGround(mini = false) {
  const view = mini ? miniMapView : mapView;
  const pixel = p => mapPixel(p, view);
  const cv = $(mini ? 'groundMini' : 'ground'), w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h || !S) return;
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  view.width = w; view.height = h;
  const user = validPos(S.sim.user)&&(!mini||S.sim.connected) ? S.sim.user : null;
  const apt = nearbyAirport(user), route = routePts(), tod = S.tod;
  const surface = !!apt && view.mode !== 'route' && (view.mode === 'airport' || !user || user.onGround);
  const showRoute = route.length > 1 && (view.mode === 'route' || (!surface && !user?.onGround));
  const layer = surface&&(!mini||S.sim.connected) ? getAirportLayer(apt) : null;
  const photo=mini&&surface?getPhotoLayer(apt):null;
  const assigned = S.atc?.taxi;
  // Une route de départ peut encore être mémorisée si MSFS ne fournit pas
  // de trajet vers le poste à l’arrivée : ne pas la réafficher dans Radio.
  const relevant = !mini || (S.atc?.phase === 'parking'
    ? assigned?.to?.startsWith('poste ') : assigned?.to?.startsWith('piste '));
  const taxi = surface && relevant && assigned?.points?.length > 1 && (!mini||S.sim.connected) ? assigned : null;
  const zoom = Math.min(w, h);
  if (view.mode === 'follow' && user) {
    centerMap(user, view);
    if (view.auto) view.zoom = surface ? zoom / (mini ? 1.6 : 1.15) : (zoom / 2 - 25) / (S.settings?.radiusNm || 80);
  }
  if (apt && view.auto && (view.mode === 'airport' || (!user && view.mode === 'follow'))) {
    centerMap(apt, view);
    let extent = 1.2;
    for (const r of apt.runways || []) extent = Math.max(extent, distance(r, apt) + r.lengthM / (2 * NM_M));
    view.zoom = (zoom / 2 - 25) / extent;
    if(mini&&photo?.image&&photo.bounds){
      const b=photo.bounds, spanX=(b.east-b.west)*60*lonScale(apt.lat),spanY=(b.north-b.south)*60;
      if(spanX>0&&spanY>0)view.zoom=Math.max(w/spanX,h/spanY)*1.02;
    }
  }
  if (view.mode === 'route' && view.auto && route.length) fitRoute(route, w, h);
  if (view.lat == null && (apt || route[0])) centerMap(apt || route[0], view);
  const hasCenter = view.lat != null && !!(user || apt || route.length);
  if (mini) {
    const hint = !apt ? 'Plan d’aéroport indisponible' : !S.sim.connected ? 'Aperçu de l’aéroport SimBrief · MSFS non connecté'
      : layer?.geometry ? localReference(user, layer.geometry) || 'Plan au sol MSFS'
      : layer?.failed || S.mapAirports?.[apt.icao] === 'missing' ? 'Voies et postes indisponibles'
      : 'Chargement du plan au sol MSFS…';
    const status = [apt?.icao, taxi?.to, hint, photo?.status, view.mode==='pan'?'Vue libre':null].filter(Boolean).join(' · ');
    $('latGroundAirport').setAttribute('aria-pressed',String(view.mode==='airport'));
    $('latGroundFollow').setAttribute('aria-pressed',String(view.mode==='follow'));
    const el = $('miniTaxiStatus');
    if (el.textContent !== status) { el.textContent = status; el.title = status; }
  }
  const now = Date.now();
  const localCallsigns=new Set((S.aircraft||[]).filter(a=>isTrackedTraffic(a,now)).map(a=>a.callsign));
  const radarOnly=S.sim.connected&&user?(S.traffic?.terminal?.radarObservations||[]).filter(a=>isRadarObservation(a,now)&&!localCallsigns.has(a.callsign)):[];
  const tracked = !mini && S.sim.connected && user ? (S.aircraft || []).filter(a=>isTrackedTraffic(a,now)).concat(radarOnly) : [];
  if (!mini) {
    trafficHits = [];
    updateMapHeader(user, apt, surface, layer, showRoute, taxi, hasCenter);
    updateTrafficSelection(user, tracked);
  }
  if (!hasCenter) return;

  const ppn = view.zoom;
  if(photo?.image&&photo.bounds){
    const b=photo.bounds,[x,y]=pixel({lat:b.north,lon:b.west}),[x2,y2]=pixel({lat:b.south,lon:b.east});
    if(x2>x&&y2>y){c.drawImage(photo.image,x,y,x2-x,y2-y);c.fillStyle='rgba(4,17,28,.26)';c.fillRect(x,y,x2-x,y2-y);}
  }
  const visible = (x, y, margin = 0) => x >= -margin && x <= w + margin && y >= -margin && y <= h + margin;
  const own = user && pixel(user);
  const ownVisible = own && visible(...own, 8);
  const occupied = [[0, h - 40, 165, h], [w - 45, 0, w, 51]];
  const label = (text, x, y, fg, bg, font = '600 12px Segoe UI', priority = false) => {
    c.font = font;
    const ww = c.measureText(text).width + 12;
    const box = [x, y, x + ww, y + 20];
    if (x < 3 || y < 3 || box[2] > w - 3 || box[3] > h - 3 ||
        (!priority && occupied.some(b => x < b[2] + 3 && box[2] > b[0] - 3 && y < b[3] + 3 && box[3] > b[1] - 3))) return false;
    occupied.push(box);
    c.fillStyle = bg; c.fillRect(x, y, ww, 20);
    c.textAlign = 'left'; c.fillStyle = fg; c.fillText(text, x + 6, y + 14);
    return true;
  };
  if (ownVisible) {
    const [x,y] = own;
    occupied.push([x - 24, y - 25, x + 106, y + 25]);
  }
  const polyline = (pts, color, width, dashed = false) => {
    c.strokeStyle = color; c.lineWidth = width; c.lineJoin = 'round'; c.lineCap = 'round';
    c.setLineDash(dashed ? [7,5] : []);
    c.beginPath();
    pts.forEach((p, i) => { const [x,y] = pixel(p); if (i) c.lineTo(x,y); else c.moveTo(x,y); });
    c.stroke(); c.setLineDash([]);
  };

  if (ownVisible && !user.onGround && view.mode !== 'route') {
    const [x,y] = own;
    const ring = [1,2,5,10,20,50,100,200,500].find(n => n * ppn >= 100);
    if (ring) {
      c.strokeStyle = '#486475'; c.lineWidth = 1;
      for (const n of [ring, ring * 2]) {
        c.beginPath(); c.arc(x,y,n * ppn,0,Math.PI * 2); c.stroke();
        label(n + ' NM', x + 5, y - n * ppn + 4, '#B5CEDD', '#1B3041', '11px Consolas');
      }
    }
  }

  const named = new Map(), stands = [];
  if (layer?.geometry) {
    const geometry = layer.geometry;
    c.lineCap = 'round';
    for (const parking of [false, true]) {
      c.beginPath();
      for (const p of geometry.paths) {
        if (p.parking !== parking) continue;
        const [ax,ay] = pixel(p.a), [bx,by] = pixel(p.b);
        if (Math.max(ax,bx) < -10 || Math.min(ax,bx) > w + 10 || Math.max(ay,by) < -10 || Math.min(ay,by) > h + 10) continue;
        c.moveTo(ax,ay); c.lineTo(bx,by);
        const x = (ax + bx) / 2, y = (ay + by) / 2, length = Math.hypot(bx - ax, by - ay);
        if (!parking && p.name && visible(x,y) && length > (named.get(p.name)?.length || 0)) named.set(p.name, { x,y,length });
      }
      c.strokeStyle = photo?.image ? (parking?'#8aa29a':'#d7c47b') : parking ? '#56717E' : '#88A9BA';
      c.lineWidth = parking ? Math.max(1, Math.min(2, ppn / 300)) : Math.max(1.5, Math.min(8, ppn * 20 / NM_M));
      c.stroke();
    }
    if (ppn >= 100) {
      c.fillStyle = '#9FB7C3';
      for (const p of geometry.stands) {
        const [x,y] = pixel(p);
        if (!visible(x,y,4)) continue;
        c.fillRect(x - 2, y - 2, 4, 4);
        stands.push({ ...p, x,y });
      }
    }
  }

  for (const a of mapAirports()) {
    for (const r of a.runways || []) {
      const [x,y] = pixel(r), len = r.lengthM / NM_M * ppn;
      if (!Number.isFinite(len) || len < 3 || !visible(x,y,len)) continue;
      const width = Math.max(5, (r.widthM || 45) / NM_M * ppn);
      const closed = a.icao === apt?.icao && (S.atc?.closed || []).some(id => id === r.primary || id === r.secondary);
      const angle = r.hdg * Math.PI / 180;
      c.save(); c.translate(x,y); c.rotate(angle);
      c.fillStyle = closed ? '#8D4651' : '#CED9DE';
      c.fillRect(-width / 2, -len / 2, width, len);
      if (len >= 50) {
        c.strokeStyle = closed ? '#F3B1B6' : '#546D7B'; c.lineWidth = 1; c.lineCap = 'butt';
        c.setLineDash([7,5]); c.beginPath(); c.moveTo(0,-len / 2 + 5); c.lineTo(0,len / 2 - 5); c.stroke();
      }
      c.restore();
      if (len >= 40) {
        for (const [id, dir] of [[r.primary, 1], [r.secondary, -1]]) {
          if (!id) continue;
          const d = dir * (len / 2 + 15);
          label(id, x - Math.sin(angle) * d - 15, y + Math.cos(angle) * d - 10, '#112438', '#F3F7FA', '700 12px Segoe UI');
        }
      }
    }
    if (!surface) {
      const [x,y] = pixel(a);
      label(a.icao, x + 6, y - 10, '#E7EDF5', '#1A364C');
    }
  }

  if (showRoute) {
    polyline(route, '#F478AC', 2, true);
    for (const p of route) {
      if (!p.ident) continue;
      const [x,y] = pixel(p);
      if (!visible(x,y)) continue;
      c.fillStyle = '#F478AC'; c.fillRect(x - 2, y - 2, 4, 4);
      label(p.ident, x + 4, y - 10, '#F8C5DC', '#302D48', '11px Consolas');
    }
    if (validPos(tod)) {
      const [x,y] = pixel(tod);
      if (visible(x,y)) {
        c.fillStyle = '#FFCC56'; c.save(); c.translate(x,y); c.rotate(Math.PI / 4); c.fillRect(-4,-4,8,8); c.restore();
        label('T/D' + (tod.estimated ? ' estimé' : '') + (tod.alt ? ' · ' + fmtAlt(tod.alt) : ''), x + 8, y - 10, '#FFDD85', '#302D32');
      }
    }
  }

  if (taxi) {
    polyline(taxi.points, '#102C36', 8);
    polyline(taxi.points, photo?.image?'#ffd43b':'#54E9D1', 4);
    const [x,y] = pixel(taxi.points.at(-1));
    if (taxi.to) label(taxi.to, x + 8, y - 10, '#102C36', '#54E9D1');
  }
  if (ppn >= 100) for (const [id, {x,y,length}] of named) {
    if (length >= 12) label(id, x - 12, y - 10, '#E1F7FF', '#294956', '700 11px Segoe UI');
  }
  if (ppn >= 420) for (const s of stands) {
    if (s.name) label(s.name, s.x + 5, s.y - 10, '#C1D8E3', '#203744', '11px Consolas');
  }

  if(mini&&apt&&photo?.image){const [x,y]=pixel(apt);label(apt.icao,x+11,y-20,'#fff','#102a45','700 16px Segoe UI');}
  const planeSymbol=(ctx,x,y,heading,color,scale=1)=>{ctx.save();ctx.translate(x,y);ctx.rotate(heading*Math.PI/180);ctx.scale(scale,scale);ctx.fillStyle=color;ctx.beginPath();ctx.moveTo(0,-14);ctx.lineTo(3,-4);ctx.lineTo(13,2);ctx.lineTo(13,5);ctx.lineTo(3,3);ctx.lineTo(3,9);ctx.lineTo(7,12);ctx.lineTo(7,14);ctx.lineTo(0,12);ctx.lineTo(-7,14);ctx.lineTo(-7,12);ctx.lineTo(-3,9);ctx.lineTo(-3,3);ctx.lineTo(-13,5);ctx.lineTo(-13,2);ctx.lineTo(-3,-4);ctx.closePath();ctx.fill();ctx.restore();};
  for (const a of mini ? (S.sim.connected?(S.aircraft || []).concat(radarOnly):[]) : tracked) {
    if (a.onGround && ppn < 25 || !validPos(a)) continue;
    const [x,y] = pixel(a);
    if (!visible(x,y,5)) continue;
    const color = a.radarOnly ? '#8DE4DA' : a.historical ? '#E6C27B' : a.isLat ? '#FF798A' : '#8CBFFF';
    if(a.radarOnly){c.strokeStyle=color;c.lineWidth=1.5;c.beginPath();c.moveTo(x,y-5);c.lineTo(x+5,y);c.lineTo(x,y+5);c.lineTo(x-5,y);c.closePath();c.stroke();}
    else if(mini&&photo?.image&&Number.isFinite(a.hdg))planeSymbol(c,x,y,a.hdg,color,.9);else{c.fillStyle = color; c.beginPath(); c.arc(x,y,4,0,Math.PI * 2); c.fill();}
    const key = !mini ? trafficKey(a) : null;
    if (key && key === selectedTraffic) {
      c.lineWidth = 2; c.strokeStyle = '#FFCC56'; c.beginPath(); c.arc(x,y,9,0,Math.PI * 2); c.stroke();
    }
    const caption = a.callsign + (a.radarOnly ? ' · '+radarLabel(a,now) : a.historical ? ' · HIST' : '') + (a.onGround || !Number.isFinite(a.alt) ? '' : ' · ' + fmtAlt(a.alt));
    const show = label(caption, x + 7, y - 10, color, '#162A3C', '11px Segoe UI');
    if (key) trafficHits.push({key,x,y,label:show ? [x + 7,y - 10,x + 19 + c.measureText(caption).width,y + 10] : null});
  }
  if (ownVisible) {
    const [x,y] = own;
    c.save(); c.translate(x,y);
    c.fillStyle = '#14293B'; c.strokeStyle = '#FFCC56'; c.lineWidth = 2;
    c.beginPath(); c.arc(0,0,18,0,Math.PI * 2); c.fill(); c.stroke();
    c.rotate((user.hdg || 0) * Math.PI / 180);
    c.fillStyle = '#FFCC56';
    c.beginPath(); c.moveTo(0,-13); c.lineTo(9,9); c.lineTo(0,5); c.lineTo(-9,9); c.closePath(); c.fill();
    c.restore();
    if(mini&&photo?.image&&Number.isFinite(user.hdg))planeSymbol(c,x,y,user.hdg,'#36baff',1.25);
    const ownLabel=mini&&S.atc?.plan?.callsign?S.atc.plan.callsign:'Votre avion';
    if (!label(ownLabel, x + 23, y - 10, '#14293B', '#FFCC56', '700 12px Segoe UI', true)) {
      label(ownLabel, x - 99, y - 10, '#14293B', '#FFCC56', '700 12px Segoe UI', true);
    }
  }

  const scale = surface ? [25,50,100,200,500,1000,2000,5000].map(m => m / NM_M) : [1,2,5,10,20,50,100,200,500];
  const unit = scale.find(n => n * ppn >= 56) || scale.at(-1);
  c.fillStyle = '#E3EDF7'; c.font = '700 12px Segoe UI'; c.textAlign = 'left';
  c.fillText(surface ? Math.round(unit * NM_M) + ' m' : unit + ' NM', 14, h - 20);
  c.strokeStyle = '#E3EDF7'; c.lineWidth = 2;
  c.beginPath(); c.moveTo(14,h - 13); c.lineTo(14 + unit * ppn,h - 13); c.stroke();
  c.textAlign = 'center'; c.fillText('N',w - 23,18);
  c.beginPath(); c.moveTo(w - 23,24); c.lineTo(w - 18,39); c.lineTo(w - 23,36); c.lineTo(w - 28,39); c.closePath(); c.fill();
}

function bindMap() {
  bindMiniMap();
  const cv = $('ground');
  const contactAt = (clientX, clientY) => {
    const rect = cv.getBoundingClientRect(), x = clientX - rect.left, y = clientY - rect.top;
    const points = trafficHits.map(hit => [hit, Math.hypot(hit.x - x, hit.y - y)]).filter(([,d]) => d <= 11);
    if (points.length) return points.sort((a,b) => a[1] - b[1])[0][0];
    return trafficHits.find(hit => hit.label && x >= hit.label[0] && x <= hit.label[2] &&
      y >= hit.label[1] && y <= hit.label[3]);
  };
  const select = key => { selectedTraffic = key; drawGround(); };
  $('gClearTraffic').addEventListener('click', () => { select(null); cv.focus(); });
  cv.addEventListener('keydown', e => {
    if (e.key === 'Escape' && selectedTraffic) { e.preventDefault(); select(null); return; }
    if (!trafficHits.length || !['ArrowRight','ArrowLeft','Enter'].includes(e.key)) return;
    e.preventDefault();
    const i = trafficHits.findIndex(hit=>hit.key===selectedTraffic), n = trafficHits.length;
    const next = i < 0 ? (e.key === 'ArrowLeft' ? n - 1 : 0) : (i + (e.key === 'ArrowLeft' ? n - 1 : 1)) % n;
    select(trafficHits[next].key);
  });
  const zoomAt = (factor, x, y) => {
    if (mapView.lat == null) return;
    const before = mapGeo(x,y);
    mapView.zoom = clampZoom(mapView.zoom * factor); mapView.auto = false;
    if (mapView.mode !== 'follow') {
      const after = mapGeo(x,y);
      mapView.lat += before.lat - after.lat; mapView.lon = wrapLon(mapView.lon + before.lon - after.lon);
    }
    drawGround();
  };
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const r = cv.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  let drag = null;
  cv.addEventListener('pointerdown', e => {
    if (mapView.lat == null || e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false }; cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) {
      cv.classList.toggle('traffic-hit', !!contactAt(e.clientX,e.clientY));
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.hypot(dx,dy) < 3) return;
    drag = { ...drag, x: e.clientX, y: e.clientY, moved: true };
    if (mapView.mode === 'follow') mapView.mode = 'pan';
    mapView.auto = false;
    centerMap(mapGeo(mapView.width / 2 - dx, mapView.height / 2 - dy));
    mapView.lat = Math.max(-89.9, Math.min(89.9, mapView.lat)); mapView.lon = wrapLon(mapView.lon);
    cv.classList.add('dragging'); drawGround();
  });
  cv.addEventListener('pointerup', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const hit = !drag.moved && Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<3 && contactAt(e.clientX,e.clientY);
    drag = null; cv.classList.remove('dragging');
    if (hit) select(hit.key);
  });
  for (const name of ['pointercancel', 'lostpointercapture']) {
    cv.addEventListener(name, e => {
      if (drag?.id === e.pointerId) { drag = null; cv.classList.remove('dragging'); }
    });
  }
  cv.addEventListener('pointerleave', () => cv.classList.remove('traffic-hit'));
  cv.addEventListener('dblclick', e => {
    const r = cv.getBoundingClientRect();
    zoomAt(2, e.clientX - r.left, e.clientY - r.top);
  });
  $('mIn').addEventListener('click', () => zoomAt(1.5,mapView.width / 2,mapView.height / 2));
  $('mOut').addEventListener('click', () => zoomAt(1 / 1.5,mapView.width / 2,mapView.height / 2));
  for (const [id, mode] of [['mFollow', 'follow'], ['mAirport', 'airport'], ['mAll', 'route']]) {
    $(id).addEventListener('click', () => { mapView.mode = mode; mapView.auto = true; drawGround(); });
  }
  window.addEventListener('resize', () => { if (!$('trafic').hidden) drawGround(); });
}
