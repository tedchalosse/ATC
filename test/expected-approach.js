'use strict';
const assert = require('node:assert/strict');
const {Controller}=require('../src/controller');
function make(lang,active=true,star='') {
  const c=new Controller({settings:{lang,copilotMode:active},copilotDelay:0,speechMsPerChar:0,delay:0});
  c.setPlan({callsign:'LAT5345',origin:{icao:'LFBD',runway:'23'},dest:{icao:'LFBO',runway:'32R'},star,initialFl:290,fixes:[],steps:[]});
  c.arr={icao:'LFBO',alt:500,lat:43.63,lon:1.36,ilsRunways:['32R','32L']};
  c.arrRwy={name:'32R'};
  c.phase='cruise';c.station='center';c.clearedFt=29000;c.clearedLevel=290;
  c.lastUser={lat:44,lon:1,gs:300,ialt:12000};
  return c;
}
function count(c) {return c.log.filter(x=>x.acknowledgement==='expected-approach');}
(async()=>{
  let c=make('fr');
  assert.equal(c.announceArrival(c.lastUser,60),true);
  assert.match(c.lastToUser.text,/attendez approche ILS piste 32R/);
  assert.equal(c.expect,null);
  await new Promise(r=>setTimeout(r,15)); // passe par le vrai planificateur du mode copilote
  assert.match(count(c)[0].text,/Attendons approche ILS piste 32R, Tricolore 5345/);
  assert.equal(count(c)[0].byCopilot,true);
  assert.equal(c.clearedFt,29000);
  assert.equal(c.phase,'cruise');
  assert.equal(c.flags.ilsPending,undefined);
  assert.equal(c.expect,null);
  c.copilotReply();
  assert.equal(count(c).length,1);
  c.arrRwy={name:'32L'};
  c.announceArrival(c.lastUser,60);
  c.copilotReply();
  assert.equal(count(c).length,2);
  assert.match(count(c)[1].text,/ILS piste 32L/);
  c.reset();

  c=make('en',true,'NARAK2Y');
  c.announceArrival(c.lastUser,60);c.copilotReply();
  assert.match(count(c)[0].text,/Expecting arrival NARAK2Y, ILS approach runway 32R/);
  c.reset();

  c=make('fr',false);
  c.announceArrival(c.lastUser,60);c.copilotReply();
  assert.equal(count(c).length,0);
  c.reset();

  c=make('fr');
  c.announceArrival(c.lastUser,60);c.arrRwy={name:'32L'};
  c.copilotReply();
  assert.equal(count(c).length,0);
  c.reset();
  c=make('fr');
  c.announceArrival(c.lastUser,60);
  c.pilotSays('On attend ILS piste 32 droite, Tricolore 5345');
  c.copilotReply();
  assert.equal(count(c).length,0);
  c.reset();
  console.log('OK annonce ILS prévue : réponse radio FR/EN, unique par annonce, sans autoriser l’approche');
})().catch(err=>{console.error(err);process.exitCode=1;});
