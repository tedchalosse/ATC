'use strict';
// Roulage : réseau de taxiways de l'aéroport (lu dans le simulateur) et itinéraire « via » comme au vrai.
// Données brutes du simulateur : points (BIAS_X / BIAS_Z en mètres depuis le point de référence),
// places de parking, chemins (début, fin, nom) et noms de taxiways.

const geo = require('./geo');
const P = require('./phrases');
const { crossings } = require('./taxi-crossing');

// types de chemins (BGL) : 1 taxiway, 2 piste, 3 vers un parking, 4 chemin ; 5 fermé, 6 véhicules… : ignorés
const {distanceToSegment,runwayClear}=require('./ground-motion');
const PATH_TAXI = 1, PATH_RUNWAY = 2, PATH_PARKING = 3, PATH_PATH = 4;
const HOLD_TYPES = new Set([2, 4, 5, 6]); // 2 HOLD_SHORT, 4 ILS_HOLD_SHORT, 5 et 6 : les mêmes sans marquage
// types de parkings « porte » (petite, moyenne, grande) et grandes aires
const GATE_TYPES = new Set([8, 9, 10, 4, 15]);

const ALPHA = { A: ['Alpha', 'Alpha'], B: ['Bravo', 'Bravo'], C: ['Charlie', 'Charlie'], D: ['Delta', 'Delta'], E: ['Écho', 'Echo'], F: ['Fox-trot', 'Foxtrot'],
  G: ['Golf', 'Golf'], H: ['Hôtel', 'Hotel'], I: ['India', 'India'], J: ['Juliett', 'Juliett'], K: ['Kilo', 'Kilo'], L: ['Lima', 'Lima'], M: ['Mike', 'Mike'],
  N: ['Novembre', 'November'], O: ['Oscar', 'Oscar'], P: ['Papa', 'Papa'], Q: ['Québec', 'Quebec'], R: ['Roméo', 'Romeo'], S: ['Sierra', 'Sierra'],
  T: ['Tango', 'Tango'], U: ['Uniform', 'Uniform'], V: ['Victor', 'Victor'], W: ['Whisky', 'Whiskey'], X: ['X-ray', 'X-ray'], Y: ['Yankee', 'Yankee'], Z: ['Zoulou', 'Zulu'] };
const EN_DIG = ['zero', 'one', 'two', 'tree', 'four', 'fife', 'six', 'seven', 'eight', 'niner'];

// « S4 » → « Sierra 4 » (fr) / « Sierra four » (en)
function sayName(name, lang) {
  const fr = lang === 'fr';
  return String(name).toUpperCase().replace(/[A-Z]|\d+/g, (m) => (/\d/.test(m) ? (fr ? ` ${+m} ` : ' ' + m.split('').map((d) => EN_DIG[+d]).join(' ') + ' ') : ` ${ALPHA[m] ? ALPHA[m][fr ? 0 : 1] : m} `)).replace(/\s+/g, ' ').trim();
}

// nom affiché d'une place de parking : « B12 », « 12 »
function standName(p) {
  const letter = p.name >= 12 && p.name <= 37 ? String.fromCharCode(65 + p.name - 12) : '';
  return letter + (p.number || '');
}

class TaxiNet {
  // raw : { lat, lon, points: [{type,x,z}], parkings: [{type,name,number,hdg,radius,x,z}], paths: [{type,start,end,nameIndex,rwy}], names: [] }
  // runways : pistes de l'aéroport (pour vérifier le sens des axes X / Z)
  constructor(raw, runways) {
    this.raw = raw;
    this.runways = runways || [];
    this.names = raw.names || [];
    const toLL = (swap) => (o) => {
      const east = swap ? o.z : o.x, north = swap ? o.x : o.z;
      return { lat: raw.lat + north / 110540, lon: raw.lon + east / (111320 * Math.cos(raw.lat * Math.PI / 180)) };
    };
    // X = est et Z = nord d'après la documentation ; on vérifie avec les chemins de piste (ils doivent tomber sur une piste)
    let conv = toLL(false);
    const rwyPaths = (raw.paths || []).filter((p) => p.type === PATH_RUNWAY).slice(0, 40);
    if (rwyPaths.length && runways && runways.length) {
      const score = (f) => {
        let s = 0;
        for (const p of rwyPaths) { const a = raw.points[p.start]; if (!a) continue; const ll = f(a); s += Math.min(...runways.map((r) => offAxis(r, ll))); }
        return s;
      };
      const swapped = toLL(true);
      if (score(swapped) < score(conv)) conv = swapped;
    }
    this.points = (raw.points || []).map((p, i) => Object.assign({ id: 'p' + i, type: p.type }, conv(p)));
    this.parkings = (raw.parkings || []).map((p, i) => Object.assign({ id: 'k' + i, type: p.type, name: p.name, number: p.number, hdg: p.hdg, radius: p.radius }, conv(p)));
    this.adj = new Map();
    const add = (a, b, w, e) => { if (!this.adj.has(a)) this.adj.set(a, []); this.adj.get(a).push({ to: b, w, e }); };
    for (const p of raw.paths || []) {
      if (![PATH_TAXI, PATH_RUNWAY, PATH_PARKING, PATH_PATH].includes(p.type)) continue;
      const a = this.points[p.start];
      const b = p.type === PATH_PARKING ? this.parkings[p.end] : this.points[p.end];
      if (!a || !b) continue;
      const d = geo.nm(a, b) * geo.M_PER_NM;
      const w = d * (p.type === PATH_RUNWAY ? 8 : 1); // on évite de rouler sur les pistes (on peut les traverser)
      // NAME_INDEX 0 = chemin sans nom
      const e = { type: p.type, name: p.type === PATH_RUNWAY ? (p.rwyName || '') : p.nameIndex ? (this.names[p.nameIndex] || '').trim() : '', rwy: p.rwyName || '' };
      add(a.id, b.id, w, e); add(b.id, a.id, w, e);
    }
    this.node = new Map([...this.points, ...this.parkings].map((n) => [n.id, n]));
  }

  get ok() { return this.adj.size > 10; }

  mapGeometry() {
    const paths = [];
    for (const [id, links] of this.adj) {
      for (const { to, e } of links) {
        if (id >= to || e.type === PATH_RUNWAY) continue;
        const a = this.node.get(id), b = this.node.get(to);
        paths.push({ a: { lat: a.lat, lon: a.lon }, b: { lat: b.lat, lon: b.lon },
          name: e.name, type:e.type, parking: e.type === PATH_PARKING });
      }
    }
    const stands = this.parkings.map(p => ({ lat: p.lat, lon: p.lon, name: standName(p), radius: p.radius, hdg:p.hdg, linked:(this.adj.get(p.id)||[]).some(e=>e.e.type===PATH_PARKING), commercial:GATE_TYPES.has(p.type), airlines:Array.isArray(p.airlines)?p.airlines:[] }));
    return { paths, stands };
  }

  nearest(pos, filter) {
    let best = null, bd = Infinity;
    for (const n of this.node.values()) {
      if (!this.adj.has(n.id) || (filter && !filter(n))) continue;
      const d = geo.nm(pos, n);
      if (d < bd) { bd = d; best = n; }
    }
    return best ? { n: best, m: bd * geo.M_PER_NM } : null;
  }

  // Départ à l'arrivée : projection sur un segment réellement présent dans la
  // scène MSFS, jamais un nœud lointain ni un raccord inventé. Les pistes ne
  // sont pas des points de départ de roulage, sauf leur extrémité reliée à une voie.
  startOnScene(pos) {
    if(!Number.isFinite(pos?.lat)||!Number.isFinite(pos?.lon))return null;
    const cands=[];
    for(const [id,links] of this.adj) for(const {to,e} of links) {
      if(id>=to||e.type===PATH_RUNWAY)continue;
      const a=this.node.get(id), b=this.node.get(to);
      const n=geo.nm(a,b), length=n*geo.M_PER_NM;
      if(!Number.isFinite(length)||length<0.5)continue;
      const angle=geo.angle(geo.bearing(a,b),geo.bearing(a,pos))*Math.PI/180;
      const f=Math.max(0,Math.min(1,geo.nm(a,pos)*Math.cos(angle)/n));
      const point=geo.along(a,b,f), gap=geo.nm(pos,point)*geo.M_PER_NM;
      if(gap<=35)cands.push({a,b,e,f,length,point,gap});
    }
    cands.sort((a,b)=>a.gap-b.gap);
    const best=cands[0];
    if(!best)return null;
    // Deux voies non reliées à distance quasi identique : la position seule
    // ne confirme pas la bonne branche (intersection ou voies parallèles).
    const ambiguous=cands.slice(1).some(c=>c.gap-best.gap<3&&
      ![best.a.id,best.b.id].some(id=>id===c.a.id||id===c.b.id));
    if(ambiguous)return null;
    if(best.f*best.length<0.5)return {node:best.a,gap:best.gap};
    if((1-best.f)*best.length<0.5)return {node:best.b,gap:best.gap};
    return best;
  }

  routeFromScene(start) {
    if(start.node)return this.dijkstra(start.node.id);
    // Source virtuelle SUR le segment, pas à la position brute de l'avion.
    // Les deux directions sont confirmées par le graphe existant.
    return this.dijkstra('@scene-start',start);
  }

  // plus courts chemins depuis un nœud (Dijkstra)
  dijkstra(fromId, projection, allowed=()=>true) {
    const dist = new Map([[fromId, 0]]), prev = new Map(), done = new Set();
    const queue = [[0, fromId]];
    const origin=projection?{id:fromId,...projection.point}:null;
    if(projection) {
      done.add(fromId);queue.length=0;
      for(const [node,weight] of [[projection.a,projection.length*projection.f],[projection.b,projection.length*(1-projection.f)]]) {
        if(!allowed(origin,node,projection.e,true))continue;
        dist.set(node.id,weight);prev.set(node.id,{from:fromId,e:projection.e});queue.push([weight,node.id]);
      }
    }
    while (queue.length) {
      let bi = 0; for (let i = 1; i < queue.length; i++) if (queue[i][0] < queue[bi][0]) bi = i;
      const [d, u] = queue.splice(bi, 1)[0];
      if (done.has(u)) continue; done.add(u);
      for (const { to, w, e } of this.adj.get(u) || []) {
        if(!allowed(this.node.get(u),this.node.get(to),e,u===fromId))continue;
        const nd = d + w;
        if (nd < (dist.get(to) ?? Infinity)) { dist.set(to, nd); prev.set(to, { from: u, e }); queue.push([nd, to]); }
      }
    }
    return { dist, prev, origin };
  }

  pathTo(sp, toId) {
    if (!sp.dist.has(toId)) return null;
    const nodes = [toId], edges = [];
    let cur = toId;
    while (sp.prev.has(cur)) { const p = sp.prev.get(cur); edges.unshift(p.e); cur = p.from; nodes.unshift(cur); }
    return { nodes: nodes.map((id) => id===sp.origin?.id?sp.origin:this.node.get(id)), edges };
  }

  // points d'arrêt de la piste de départ (près du seuil, à côté de l'axe)
  holdingPoints(rwyEnd) {
    const out = [];
    for (const p of this.points) {
      if (!this.adj.has(p.id)) continue;
      const { along, cross } = project(rwyEnd, p);
      if (along < -250 || along > Math.max(600, rwyEnd.lengthM * 0.3) || Math.abs(cross) < 40 || Math.abs(cross) > 260) continue;
      out.push({ p, along, hold: HOLD_TYPES.has(p.type) });
    }
    const holds = out.filter((x) => x.hold);
    return (holds.length ? holds : out).sort((a, b) => a.along - b.along);
  }

  // itinéraire de l'avion (pos) jusqu'au point d'arrêt de la piste rwyEnd
  toRunway(pos, rwyEnd) {
    const start = this.startOnScene(pos);
    if (!start) return null;
    const sp = this.routeFromScene(start);
    const cands = this.holdingPoints(rwyEnd).filter((c) => sp.dist.has(c.p.id));
    if (!cands.length) return null;
    // le point le plus près du seuil (piste entière), sauf s'il impose un détour énorme
    const best = cands.reduce((b, c) => (c.along < b.along - 50 && sp.dist.get(c.p.id) < sp.dist.get(b.p.id) * 1.6 + 400 ? c : b), cands.sort((a, b) => sp.dist.get(a.p.id) - sp.dist.get(b.p.id))[0]);
    const path = this.pathTo(sp, best.p.id);
    return path ? { ...this.describe(path, Infinity), holdingConfirmed: best.hold === true } : null;
  }

  // Pour l'IA simulée après un déplacement confirmé, partir du raccord déjà
  // commandé plutôt que d'une voie voisine. Filtrer la première branche AVANT
  // le calcul : la branche la plus courte peut exiger un demi-tour.
  historicalTaxiToRunway(pos, rwyEnd, previous, stand) {
    const anchor=previous?.to, valid=p=>Number.isFinite(p?.lat)&&Number.isFinite(p?.lon);
    const meters=(a,b)=>geo.nm(a,b)*geo.M_PER_NM;
    if(!valid(pos)||!valid(anchor)||!valid(stand)||!rwyEnd||!Number.isFinite(pos.hdg)||meters(pos,anchor)>8)return null;
    const matches=this.points.filter(n=>this.adj.has(n.id)&&meters(n,anchor)<=2);
    if(matches.length>1)return null;
    const start=matches.length===1?{node:matches[0]}:this.startOnScene(anchor);
    if(!start)return null;
    const holds=this.holdingPoints(rwyEnd).filter(h=>h.hold);
    if(start.node&&holds.some(h=>h.p.id===start.node.id))return {holdingConfirmed:true,points:[start.node],atHold:true};
    const allowed=(a,b,e,first)=>{
      if(e.type!==PATH_TAXI&&e.type!==PATH_PATH)return false;
      if(!first)return true;
      return meters(a,b)>=10&&geo.angle(geo.bearing(a,b),pos.hdg)<=100&&distanceToSegment(stand,a,b)>=25&&runwayClear(a,b,{runways:this.runways});
    };
    const sp=start.node?this.dijkstra(start.node.id,null,allowed):this.dijkstra('@scene-start',start,allowed);
    const cands=holds.filter(h=>sp.dist.has(h.p.id)).sort((a,b)=>sp.dist.get(a.p.id)-sp.dist.get(b.p.id));
    if(!cands.length)return null;
    const path=this.pathTo(sp,cands[0].p.id);
    return path?{...this.describe(path,Infinity),holdingConfirmed:true}:null;
  }

  // itinéraire jusqu'à une porte libre (occupied(n) : vrai si un avion y est déjà)
  toStand(pos, occupied, minRadius, preferredAirlines=[], requireRadius=false) {
    const start = this.startOnScene(pos);
    if (!start) return null;
    const sp = this.routeFromScene(start);
    // Un numéro vide ou dupliqué ne permet pas de confirmer le poste de la scène.
    const counts = new Map();
    for (const k of this.parkings) {
      const name = standName(k);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    const fits = (k) => /^[A-Z]?\d+$/.test(standName(k)) && counts.get(standName(k)) === 1 &&
      Number.isFinite(k.lat) && Number.isFinite(k.lon) &&
      (Number.isFinite(k.radius) && k.radius >= (minRadius || 16) || !requireRadius && !k.radius) && !occupied(k);
    // Sans chemin « parking », le dernier point connu reste une voie, et non le poste.
    const cost = (k) => {
      if (sp.dist.has(k.id)) return { via: k.id, d: sp.dist.get(k.id) };
      const near = this.nearest(k, (n) => n.id[0] === 'p' && sp.dist.has(n.id));
      return near && near.m < 150 ? { via: near.n.id, d: sp.dist.get(near.n.id) + near.m } : null;
    };
    const pool = (list) => list.map((k) => ({ k, c: cost(k) })).filter((x) => x.c);
    let cands = pool(this.parkings.filter((k) => GATE_TYPES.has(k.type) && fits(k)));
    if (!cands.length) cands = pool(this.parkings.filter(fits));
    if (!cands.length) return null;
    const preference=new Set(preferredAirlines);
    const airlineRank=x=>{
      if(!preference.size)return 0;
      const codes=x.k.airlines;
      if(!Number.isFinite(x.k.radius)||x.k.radius<(minRadius||16))return 5;
      if(Array.isArray(codes)&&codes.some(c=>preference.has(c))&&(x.k.radius||0)>=(minRadius||16)&&x.c.via===x.k.id)return 0;
      if(Array.isArray(codes)&&codes.some(c=>preference.has(c)))return 1;
      if(Array.isArray(codes)&&codes.length===0)return 2;
      if(!Array.isArray(codes))return 3;
      return 4;
    };
    const best = cands.sort((a,b)=>airlineRank(a)-airlineRank(b)||a.c.d-b.c.d)[0];
    const path = this.pathTo(sp, best.c.via);
    if (!path) return null;
    return Object.assign(this.describe(path, Infinity), { startGapM:Math.round(start.gap), stand: standName(best.k), standPos: { lat: best.k.lat, lon: best.k.lon },
      standLinked: best.c.via === best.k.id, gate: GATE_TYPES.has(best.k.type), airline:(best.k.radius||0)>=(minRadius||16)?(best.k.airlines?.find(c=>preference.has(c))||null):null });
  }

  // noms des taxiways dans l'ordre (sans répétition), et pistes traversées
  describe(path, maxVia=6) {
    const via = [];
    for (const e of path.edges) {
      if (e.type === PATH_PARKING) continue;
      const item = e.type === PATH_RUNWAY ? (e.rwy ? { rwy: e.rwy } : null) : (e.name ? { twy: e.name.toUpperCase() } : null);
      if (!item) continue;
      const last = via[via.length - 1];
      if (last && (last.twy === item.twy && last.rwy === item.rwy)) continue;
      via.push(item);
    }
    // Départ historique : six éléments. À l'arrivée, l'itinéraire reste complet.
    const names = path.edges.map(e => e.type === PATH_RUNWAY ? (e.rwy ? 'piste ' + e.rwy : '') : e.type === PATH_PARKING ? '' : e.name);
    const points=path.nodes.map(n=>({lat:n.lat,lon:n.lon}));
    return { via: via.slice(0, maxVia), names, points, crossings: crossings(points,this.runways), end: path.nodes[path.nodes.length - 1] };
  }
}

// distance (m) d'un point à l'axe d'une piste {lat, lon, hdg, lengthM}
function offAxis(r, p) {
  const d = geo.nm(r, p) * geo.M_PER_NM;
  const a = (geo.bearing(r, p) - r.hdg) * Math.PI / 180;
  const along = d * Math.cos(a), cross = Math.abs(d * Math.sin(a));
  return cross + Math.max(0, Math.abs(along) - (r.lengthM || 0) / 2);
}
function project(e, p) {
  const d = geo.nm(e.threshold, p) * geo.M_PER_NM;
  if (d < 1) return { along: 0, cross: 0 };
  const a = (geo.bearing(e.threshold, p) - e.hdg) * Math.PI / 180;
  return { along: d * Math.cos(a), cross: d * Math.sin(a) };
}

// texte de la clearance : { text, say } pour « via T, S4, traversez piste 14L »
function viaPhrase(via, lang, separateCrossings=false) {
  if (!via || !via.length) return null;
  const fr = lang === 'fr';
  const text = [], say = [];
  for (const v of via) {
    if (v.twy) { text.push(v.twy); say.push(sayName(v.twy, lang)); }
    else if (v.rwy) {
      const r=P.runway(v.rwy,lang);
      const phrase=separateCrossings?(fr?'attendez l’autorisation de traversée piste ':'await crossing clearance runway '):(fr?'traversez piste ':'cross runway ');
      text.push(phrase+r.text);say.push(phrase+r.say);
    }
  }
  return { text: 'via ' + text.join(', '), say: 'via ' + say.join(', ') };
}

function parkingRadius(type) {
  const t=String(type||'').trim().toUpperCase();
  if(/^(?:A388|B748)$/.test(t))return 42;
  if(/^(?:A35[9K]|A33[2389]|A34[2356]|B77[23LWFX]|B78[89X]|B744)$/.test(t))return 36;
  if(/^(?:A31[89]|A32[01]|A20N|A21N|B73[3-9]|B38M|B39M|B37M|B3XM|B753|B752|E19[05]|E29[05]|BCS[13])$/.test(t))return 18;
  return null;
}
module.exports = { TaxiNet, viaPhrase, sayName, standName, parkingRadius };
