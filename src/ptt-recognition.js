'use strict';
// Exact speech scope with locale used by the same tuned controller as PTT.
const micId=id=>typeof id==='string'&&/^[A-Za-z0-9._:-]{1,256}$/.test(id)?id:'';
function context(ctl,mode='auto'){
 if(!ctl)return null;
 const current=ctl.plan?ctl.current(ctl.lastUser):null;
 const lang=(current?.lang||ctl.lang())==='fr'?'fr':'en',locale=lang==='fr'?'fr-FR':'en-US';
 const station=current?.name||'Aucun poste établi',freq=Number.isFinite(current?.freq)?current.freq:null;
 const flight=ctl.plan?[ctl.flightRevision,ctl.plan.callsign,ctl.plan.origin?.icao,ctl.plan.dest?.icao]:null;
 const scope=JSON.stringify([flight,ctl.station,ctl.stationAptKey,station,freq,locale,mode]);
 return {scope,locale,lang,station,freq,mode,hasFlight:!!ctl.plan};
}
function validWav(wav){
 if(!(wav instanceof Uint8Array)||wav.byteLength<44+9600||wav.byteLength>44+960000)return false;
 const b=Buffer.from(wav.buffer,wav.byteOffset,wav.byteLength);
 try{return b.toString('ascii',0,4)==='RIFF'&&b.readUInt32LE(4)===b.length-8&&b.toString('ascii',8,16)==='WAVEfmt '&&b.readUInt32LE(16)===16&&b.readUInt16LE(20)===1&&b.readUInt16LE(22)===1&&b.readUInt32LE(24)===16000&&b.readUInt32LE(28)===32000&&b.readUInt16LE(32)===2&&b.readUInt16LE(34)===16&&b.toString('ascii',36,40)==='data'&&b.readUInt32LE(40)===b.length-44&&(b.length-44)%2===0;}catch{return false;}
}
async function recognize({ctl,mode,voice,wav,scope,still}){
 const c=context(ctl,mode);
 if(!c||typeof scope!=='string'||scope!==c.scope||!c.hasFlight)return {status:'scope-changed'};
 if(!validWav(wav))return {status:'invalid-audio',language:c.locale};
 let result;try{result=await voice.listenDetailed(Buffer.from(wav),c.lang);}catch{return {status:'network',language:c.locale};}
 if(!still(c.scope))return {status:'scope-changed',language:c.locale};
 return {...result,scope:c.scope};
}
module.exports={micId,context,validWav,recognize};
