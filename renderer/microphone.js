'use strict';
// Capture locale exclusivement pendant un appui PTT. Aucun stockage audio.
(function(root,factory){const v=factory();if(typeof module==='object'&&module.exports)module.exports=v;else root.PttMicrophone=v})(typeof globalThis!=='undefined'?globalThis:this,function(){
 const MAX_SECONDS=30,MIN_SECONDS=.30,TARGET=16000;
 const deviceId=id=>typeof id==='string'&&/^[A-Za-z0-9._:-]{1,256}$/.test(id)?id:'';
 const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
 function stats(samples){
  let square=0,peak=0,clipped=0;for(const raw of samples){const x=Number.isFinite(raw)?clamp(raw,-1,1):0;const a=Math.abs(x);square+=x*x;peak=Math.max(peak,a);if(a>=.99)clipped++;}
  const rms=samples.length?Math.sqrt(square/samples.length):0;
  return {rms,peak,clipped:samples.length?clipped/samples.length:0};
 }
 function classify(samples,rate){
  const duration=samples.length/rate,s=stats(samples);
  const quality=duration<MIN_SECONDS?'short':s.peak<.004&&s.rms<.0015?'silent':s.peak<.025||s.rms<.003?'low':s.clipped>.02?'clipped':'normal';
  return {...s,duration,quality};
 }
 // Weighted area average for downsampling (includes fractional samples);
 // linear interpolation for source below 16 kHz. No nearest-sample aliasing.
 function resample(samples,rate,target=TARGET){
  if(!Number.isFinite(rate)||rate<4000||rate>192000||!Number.isFinite(target)||target<4000||target>192000)throw Error('Fréquence audio invalide.');
  const ratio=rate/target,out=new Float32Array(Math.floor(samples.length/ratio));
  if(ratio===1){out.set(samples);return out;}
  if(ratio<1){for(let i=0;i<out.length;i++){const a=i*ratio,j=Math.floor(a),t=a-j;out[i]=samples[j]*(1-t)+(samples[j+1]??samples[j])*t;}return out;}
  for(let i=0;i<out.length;i++){
   const l=i*ratio,r=Math.min(samples.length,(i+1)*ratio);let sum=0;
   for(let j=Math.floor(l);j<Math.ceil(r);j++)sum+=(samples[j]||0)*Math.max(0,Math.min(r,j+1)-Math.max(l,j));
   out[i]=sum/(r-l);
  }
  return out;
 }
 function wav(samples,rate){
  const pcm=resample(samples,rate),out=new Uint8Array(44+pcm.length*2),v=new DataView(out.buffer);
  const w=(p,s)=>{for(let i=0;i<s.length;i++)v.setUint8(p+i,s.charCodeAt(i));};
  w(0,'RIFF');v.setUint32(4,out.length-8,true);w(8,'WAVE');w(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,16000,true);v.setUint32(28,32000,true);v.setUint16(32,2,true);v.setUint16(34,16,true);w(36,'data');v.setUint32(40,pcm.length*2,true);
  for(let i=0;i<pcm.length;i++){const x=clamp(Number.isFinite(pcm[i])?pcm[i]:0,-1,1);v.setInt16(44+i*2,Math.round(x*(x<0?32768:32767)),true);}return out;
 }
 const stopTracks=s=>{for(const t of s?.getTracks?.()||[])try{t.stop()}catch(_){}};
 function errorCode(e){return ({NotAllowedError:'permission',SecurityError:'permission',NotFoundError:'missing',OverconstrainedError:'missing',NotReadableError:'busy',AbortError:'busy'})[e?.name]||'unavailable';}
 function createCapture({getContext,getMedia}){
  let active=null;
  function clean(x){if(!x)return;try{if(x.node)x.node.onaudioprocess=null;x.node?.disconnect();}catch(_){}try{x.src?.disconnect();}catch(_){}try{x.gain?.disconnect();}catch(_){}stopTracks(x.stream);x.stream=null;x.node=null;x.src=null;x.gain=null;}
  function cancel(){const x=active;if(!x)return;active=null;x.cancelled=true;clean(x);x.chunks=[];}
  async function start(id,onLevel,onLimit){
   if(active)return {ok:false,code:'busy'};
   const x={cancelled:false,chunks:[],count:0,opened:false,overflow:false,rate:0};active=x;
   try{
    const c=getContext();if(c.state==='suspended')await c.resume();
    if(active!==x||x.cancelled)return {ok:false,code:'cancelled'};
    const input={echoCancellation:true,noiseSuppression:true,channelCount:1};
    if(deviceId(id)&&id!=='default')input.deviceId={exact:id};
    const stream=await getMedia({audio:input,video:false});
    if(active!==x||x.cancelled){stopTracks(stream);return {ok:false,code:'cancelled'};}
    x.stream=stream;x.rate=c.sampleRate;
    if(!Number.isFinite(x.rate)||x.rate<4000||x.rate>192000)throw Error('Fréquence audio invalide.');
    x.src=c.createMediaStreamSource(stream);x.node=c.createScriptProcessor(2048,1,1);x.gain=c.createGain();x.gain.gain.value=0;
    x.node.onaudioprocess=e=>{
     if(active!==x||x.cancelled||x.overflow)return;
     const data=e.inputBuffer.getChannelData(0),limit=Math.floor(x.rate*MAX_SECONDS);
     if(x.count+data.length>limit){x.overflow=true;clean(x);x.chunks=[];onLimit?.();return;}
     const chunk=new Float32Array(data);x.chunks.push(chunk);x.count+=chunk.length;
     const q=stats(chunk);onLevel?.({rms:q.rms,peak:q.peak,duration:x.count/x.rate});
    };
    x.src.connect(x.node);x.node.connect(x.gain);x.gain.connect(c.destination);x.opened=true;
    return {ok:true};
   }catch(e){if(active!==x||x.cancelled)return {ok:false,code:'cancelled'};active=null;clean(x);x.chunks=[];return {ok:false,code:errorCode(e)};}
  }
  function stop(){
   const x=active;if(!x)return {ok:false,code:'cancelled'};
   active=null;x.cancelled=true;clean(x);
   if(x.overflow){x.chunks=[];return {ok:false,code:'limit'};}
   if(!x.opened){x.chunks=[];return {ok:false,code:'not-ready'};}
   const all=new Float32Array(x.count);let offset=0;for(const chunk of x.chunks){all.set(chunk,offset);offset+=chunk.length;}x.chunks=[];
   const q=classify(all,x.rate);
   if(q.quality==='short'||q.quality==='silent')return {ok:false,code:q.quality,stats:q};
   return {ok:true,wav:wav(all,x.rate),stats:q};
  }
  return {start,stop,cancel,get active(){return !!active}};
 }
 return {MAX_SECONDS,MIN_SECONDS,TARGET,deviceId,stats,classify,resample,wav,errorCode,createCapture};
});
