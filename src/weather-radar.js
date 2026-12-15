'use strict';
// Radar de précipitations observées au niveau du sol (RainViewer).\n// Tuiles non lissées : la palette est interprétée sans interpolation des couleurs.
// API gratuite réservée à l'utilisation personnelle/éducative et aux petites communautés.
// Ne crée jamais de précipitations artificielles en absence de données.
const API='https://api.rainviewer.com/public/weather-maps.json';
const HOST='https://tilecache.rainviewer.com';
const NM=1852;
const manifestCache={until:0,frame:null};
const images=new Map();
let busy=null;
function validFrame(f) {
  return f && Number.isFinite(f.time) && typeof f.path==='string'
    && /^\/v2\/radar\/[0-9a-f]{6,32}$/i.test(f.path);
}
function zoomFor(lat,range) {
  // 512 pixels EPSG:3857 ; conserver toute la portée dans la tuile.
  const cos=Math.max(.12,Math.cos(lat*Math.PI/180));
  for(let z=7;z>=1;z--) {
    const nmWidth=512*156543.03392804097*cos/(2**z*NM);
    if(nmWidth>=2.35*range) return z;
  }
  return 1;
}
function status(text){return {ok:false,status:text,source:'RainViewer',kind:'radar-sol'};}
async function get(url) {
  const ctrl=new AbortController(),timeout=setTimeout(()=>ctrl.abort(),10000);
  try{
    const r=await fetch(url,{signal:ctrl.signal,redirect:'error',headers:{'Accept':'image/png, application/json'}});
    if(!r.ok)throw Error('HTTP '+r.status);
    return r;
  }finally{clearTimeout(timeout);}
}
async function load(lat,lon,range=20,now=Date.now()){
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>85||Math.abs(lon)>180)return status('Position avion indisponible');
  if(![5,10,20,40,80,160,200].includes(range))return status('Portée radar invalide');
  // Quantification spatiale pour éviter les requêtes à chaque rafraîchissement SimConnect.
  const centerLat=+(Math.round(lat*20)/20).toFixed(2);
  const centerLon=+(Math.round(lon*20)/20).toFixed(2);
  const zoom=zoomFor(centerLat,range);
  const key=[centerLat,centerLon,zoom].join(':');
  const cached=images.get(key);
  if(cached && cached.until>now)return cached.payload;
  if(busy)return busy; // Ne pas empiler des requêtes API.
  busy=(async()=>{
    try{
      let frame=manifestCache.frame;
      if(!frame||manifestCache.until<now){
        const manifest=await (await get(API)).json();
        const frames=manifest?.radar?.past;
        if(!Array.isArray(frames)||!frames.length)throw Error('aucune image radar publiée');
        frame=frames[frames.length-1];
        if(!validFrame(frame))throw Error('identifiant de trame radar invalide');
        manifestCache.frame=frame;manifestCache.until=now+5*60*1000;
      }
      const age=Math.round(now/1000-frame.time);
      if(age< -600||age>75*60)throw Error('données radar trop anciennes');
      const url=HOST+frame.path+'/512/'+zoom+'/'+centerLat.toFixed(2)+'/'+centerLon.toFixed(2)+'/2/0_0.png';
      const response=await get(url);
      const ct=response.headers.get('content-type')||'';
      if(!ct.includes('image/png'))throw Error('image radar non PNG');
      const bytes=Buffer.from(await response.arrayBuffer());
      if(bytes.length<60||bytes.length>2*1024*1024)throw Error('taille image radar incorrecte');
      const payload={ok:true,source:'RainViewer',kind:'radar-sol',status:'Radar pluie observée',image:'data:image/png;base64,'+bytes.toString('base64'),frameTime:frame.time,ageMin:Math.round(age/60),lat:centerLat,lon:centerLon,zoom,range,metresParPixel:156543.03392804097*Math.cos(centerLat*Math.PI/180)/(2**zoom)};
      images.set(key,{until:now+4*60*1000,payload});
      if(images.size>8)images.delete(images.keys().next().value);
      return payload;
    }catch(e){return status('WX indisponible : '+String(e.message||e).slice(0,95));}
  })();
  try{return await busy;}finally{busy=null;}
}
module.exports={load,zoomFor,validFrame};
