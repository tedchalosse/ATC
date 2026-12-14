'use strict';
const fs = require('node:fs');
const path = require('node:path');
const data = require('./data/fir.json');
const folder = path.join(__dirname, 'data', 'fir-world');
const world = Object.assign({}, ...fs.readdirSync(folder).filter(file => file.endsWith('.json')).map(file => require(path.join(folder, file))));

function ringContains(ring, lon, lat) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x, y] = ring[i], [prevX, prevY] = ring[j];
    if ((y > lat) !== (prevY > lat) && lon < x + (prevX - x) * (lat - y) / (prevY - y)) inside = !inside;
  }
  return inside;
}

function contains(polygons, {lon, lat}) {
  return polygons.some(([outer, ...holes]) =>
    ringContains(outer, lon, lat) && !holes.some(ring => ringContains(ring, lon, lat)));
}

function bound(polygon) {
  let west = 180, east = -180, south = 90, north = -90;
  for (const [lon,lat] of polygon[0]) {
    west = Math.min(west,lon);
    east = Math.max(east,lon);
    south = Math.min(south,lat);
    north = Math.max(north,lat);
  }
  return {polygon,west,east,south,north};
}

const oceanic = new Set(['EGGX','LPPO']);
const centers = Object.entries({...data, ...world}).filter(([,item]) => item.name)
  .map(([id,item]) => ({
    id, name:item.name, oceanic: item.oceanic || oceanic.has(id),
    parts:item.polygons.map(bound), regional:Object.hasOwn(data,id)
  }))
  .sort((a,b) => Number(a.oceanic) - Number(b.oceanic) || Number(b.regional) - Number(a.regional));
const byName = new Map(centers.map(({id,name}) => [name,id]));
const madridNorthwest = [[[[ -13,45],[-8,45],[-7.23028,44.88361],[-9.25,43.25],[-10,42],[-13,43],[-13,45]]]];

// Zone BOTA 1 publiée, déléguée à Brest au sein de l’espace de Shanwick.
const bota1 = [[[[ -8,48.5],[-8.75,48+34/60],[-8.75,45],[-8,45],[-8,48.5]]]];
// SOTA, AIP Irlande ENR 2.2, table 2.
const sota = [[[[-15,51],[-8,51],[-8,48.5],[-15,49],[-15,51]]]];
function centerAt(pos) {
  if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return null;
  const altitude = pos.ialt ?? pos.alt;
  if (altitude >= 5500 && altitude <= 66000 && contains(bota1,pos)) return 'Brest';
  if (altitude >= 5500 && altitude <= 66000 && contains(sota,pos)) return 'Shannon';
  return centers.find(({parts}) => parts.some(({polygon,west,east,south,north}) =>
    pos.lon >= west && pos.lon <= east && pos.lat >= south && pos.lat <= north
    && contains([polygon],pos)))?.name ?? null;
}

// Positions principales groupées IVAO France, canaux ACS figurant dans le GEN 3.4.
const franceCombined = new Map([
  ['Paris', 120.955], ['Bordeaux', 130.230], ['Brest', 132.830], ['Reims', 135.505], ['Marseille', 128.850]
]);

function frequency(name, pos) {
  if (!pos) return null;
  const level = pos.ialt ?? pos.alt;
  if (name === 'Shannon' && level >= 5500 && level <= 66000 && contains(sota,pos)) return 135.6;
  if (name === 'Shanwick Oceanic' && pos.lon > -20) return 127.9;
  if (name === 'Canarias' && Number.isFinite(level) && level >= 19500) {
    if (contains(data['GCCC-RW3'].polygons,pos)) return 126.5;
    if (contains(data['GCCC-RCW'].polygons,pos)) return 130.95;
  }
  if (name === 'Madrid' && level >= 29000 && level <= 41000 && contains(madridNorthwest,pos)) return 135.7;
  if (name === 'Lisboa' && contains(data['LPPC-I'].polygons,pos)) return 132.255;
  if (name === 'Lisboa' && level > 0 && level < 33500 && contains(data['LPPC-W'].polygons,pos)) return 131.325;
  if (franceCombined.has(name) && centerAt(pos) === name) return franceCombined.get(name);
  return null;
}

module.exports = { centerAt, frequency, centerId: name => byName.get(name) };
