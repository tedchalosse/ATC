'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const radar=require('../src/weather-radar');
// Le radar ouvre un fond net (TRAFIC). La couche WX reste facultative.
const html=fs.readFileSync(path.join(__dirname,'../renderer/index.html'),'utf8');
for(const id of ['miniRadarMode','fullRadarMode']){
  const pos=html.indexOf('id="'+id+'"');
  assert(pos>=0,id+' absent');
  const select=html.slice(pos,html.indexOf('</select>',pos));
  assert.match(select,/<option value="TRAFFIC" selected>/,'trafic par defaut : '+id);
  assert.match(select,/<option value="WX">WX<\/option>/,'mode WX conservé');
  assert.match(select,/<option value="MIXED">MIXTE<\/option>/,'mode mixte conservé');
}

const pkg=require('../package.json');
assert.equal(pkg.version,'0.1.0-test.24');
assert(radar.validFrame({time:1770000000,path:'/v2/radar/1c0e5ba64837'}));
assert(radar.validFrame({time:1770000000,path:'/v2/radar/1770000000'}));
assert(!radar.validFrame({time:1770000000,path:'https://example.org/hack'}));
assert(!radar.validFrame({time:'1770000000',path:'/v2/radar/1c0e5ba64837'}));
assert(!radar.validFrame({time:1770000000,path:'/v2/radar/../../hack'}));
assert(radar.zoomFor(45,200)<=radar.zoomFor(45,5)); // La source RainViewer plafonne à z7.

const now=Date.now();
let hits=0;
const png=Buffer.alloc(120);png.set([137,80,78,71,13,10,26,10]);
const old=global.fetch;
global.fetch=async (url)=>{
  hits++;
  if(url.endsWith('/public/weather-maps.json'))
    return {ok:true,json:async()=>({radar:{past:[{time:Math.floor(now/1000)-300,path:'/v2/radar/1c0e5ba64837'}]}})};
  assert.match(url,/^https:\/\/tilecache\.rainviewer\.com\/v2\/radar\/[0-9a-f]+\/512\/\d\/43\.\d+\/-1\.\d+\/2\/1_1\.png$/i);
  return {ok:true,headers:{get:()=> 'image/png'},arrayBuffer:async()=>png};
};
(async()=>{
 try{
  const a=await radar.load(43.6,-1.45,20,now);
  assert(a.ok,a.status);
  assert.equal(a.source,'RainViewer');
  assert(a.image.startsWith('data:image/png;base64,'));
  assert(a.ageMin>=4);
  assert(a.metresParPixel>0);
  assert.equal(hits,2);
  const b=await radar.load(43.6,-1.45,20,now+60000);
  assert(b.ok);
  assert.equal(hits,2,'le cache doit éviter les téléchargements fréquents');
  assert.equal((await radar.load(NaN,1,20)).ok,false);
  assert.equal((await radar.load(43.6,-1.45,123)).ok,false);
 }finally{global.fetch=old;}
 const html=fs.readFileSync(path.resolve(__dirname,'../renderer/index.html'),'utf8');
 const app=fs.readFileSync(path.resolve(__dirname,'../renderer/app.js'),'utf8');
 const nd=fs.readFileSync(path.resolve(__dirname,'../renderer/nd.js'),'utf8');
 for(const id of ['miniRadarMode','fullRadarMode','miniWxAge','fullWxAge','miniRange','miniZoomIn','miniZoomOut','ndRange','fullZoomIn','fullZoomOut'])
   assert(html.includes('id="'+id+'"'),'élément WX manquant : '+id);
 assert(app.includes('window.api.weatherRadar(range)'));
 assert(app.includes("RADAR_RANGES=[5,10,20,40,80,160,200]"));
 assert(app.includes("adjustRadarZoom('miniRange',1)"));
 assert(app.includes("adjustRadarZoom('ndRange',-1)"));
 for (const range of [5,10,20,40,80,160,200]) {
  assert(html.includes('value="'+range+'"'), 'Portée manquante '+range);
 }
 assert(nd.includes('[5, 10, 20, 40, 80, 160, 200]'));
 assert(nd.includes('ctx.drawImage(overlay'));
 assert(nd.includes('ctx.rotate(-own.hdg*RAD)'));\n assert(nd.includes('ctx.imageSmoothingEnabled=false'));
 assert(html.includes('https://www.rainviewer.com/'));
 console.log('ATC Test.20 : radar météo, cache, source et commandes TRAFIC/WX/MIXTE OK');
})().catch(e=>{global.fetch=old;console.error(e);process.exitCode=1;});
