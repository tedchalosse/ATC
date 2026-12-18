'use strict';
const assert=require('node:assert/strict');
const {checkinLevel}=require('../src/checkin-level');
const {Controller}=require('../src/controller');
const {parse}=require('../src/simbrief');
const now=Date.UTC(2026,11,18,22,36);
const user={lat:49.12,lon:2.78,alt:14120,ialt:14380,pressureAlt:14120,at:now,vs:1100,onGround:false};
assert.equal(checkinLevel(user,150,15000,'fr',now),'passons niveau 141, montons niveau 150');
assert.equal(checkinLevel({...user,vs:-800},130,13000,'en',now),'passing flight level 141, descending to flight level 130');
assert.equal(checkinLevel({...user,vs:0},141,14100,'fr',now),'niveau 141');
assert.equal(checkinLevel({...user,vs:0},130,13000,'en',now),'flight level 141, cleared flight level 130');
assert.equal(checkinLevel({...user,vs:600,pressureAlt:14900},150,15000,'fr',now),'passons niveau 149, montons niveau 150');
assert.equal(checkinLevel({...user,pressureAlt:null},150,15000,'fr',now),'');
assert.equal(checkinLevel({...user,pressureAlt:8200,ialt:8200,vs:-1000},null,5000,'fr',now),'passons 8200 ft, descendons 5000 ft');
assert.equal(checkinLevel({...user,pressureAlt:20100,ialt:20100,vs:-1000},null,5000,'en',now),'passing flight level 201, descending to 5000 ft');
assert.equal(checkinLevel({...user,at:now-6001},150,15000,'fr',now),'');
assert.equal(checkinLevel({...user,onGround:true},150,15000,'fr',now),'');
const plan=parse({general:{icao_airline:'LFV',flight_number:'1812',initial_altitude:'30000'},
 origin:{icao_code:'LFPG',pos_lat:'49.01',pos_long:'2.55'},destination:{icao_code:'LFLL',pos_lat:'45.73',pos_long:'5.09'},navlog:{fix:[]}});
async function integration(lang){
 const c=new Controller({delay:0,now:()=>now,settings:{lang,hearOthers:false}});
 c.setPlan(plan);
 c.phase='climb';c.station='center';c.stationAptKey=null;c.flags.needCheckin=true;
 c.lastUser=user;c.clearedLevel=150;c.clearedFt=15000;
 const call=c.suggestions().find(x=>x.intent==='checkin');
 assert(call);
 assert.match(call.text,lang==='fr'?/passons niveau 141, montons niveau 150/:/passing flight level 141, climbing to flight level 150/);
 assert.doesNotMatch(call.text,/bonjour|bonsoir|hello|good evening/i);
 const transmissions=[];
 c.on('tx',x=>transmissions.push(x));
 c.pilotSays(call.text,call.intent);
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(transmissions.find(m=>m.kind==='me').text,call.text);
 assert.notEqual(transmissions.find(m=>m.kind==='me').say,call.text);
 assert.equal(c.flags.needCheckin,false);
}
Promise.all([integration('fr'),integration('en')]).then(()=>console.log('Premier contact FR/EN : aucun salut imposé, deux niveaux pendant la transition, bouton et radio validés'))
 .catch(e=>{console.error(e);process.exitCode=1;});
