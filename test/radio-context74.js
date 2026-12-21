'use strict';
const assert=require('node:assert/strict');
const pilot=require('../src/pilot');
const P=require('../src/phrases');
const {Controller}=require('../src/controller');
for(const [phrase,intent,key,value] of [
 ['est-ce que l’on peut avoir une directe sur le point PG520','requestdirect','fix','PG520'],
 ['Could you give us direct to Papa Golf five two zero','requestdirect','fix','PG520'],
 ['request DCT LORNI or VEDUS','requestdirect','fix',null],
 ['direct LORNI if possible','requestdirect','fix','LORNI'],
 ['not requesting runway 26L','none'],
 ['unable runway 26R','unableclearance'],
 ['unable flight level 110','unableclearance'],
 ['unable runway 26L request runway 26R','requestrunway','runway','26R'],
 ['request the missed approach procedure','none'],
 ['quelle est la procédure de remise de gaz','none'],
 ['we expect a go around','none'],
 ['if we go around','none'],
 ['on interrompt l’approche','goaround'],
 ['aborting the approach','goaround']
]) {
 const p=pilot.parse(phrase);
 assert.equal(p.intent,intent,phrase);
 if(key)assert.equal(p[key],value,phrase);
}
for (const lang of ['fr','en']) {
 const fr=lang==='fr';
 const c=new Controller({settings:{lang}});
 const airport={icao:'LFPG',lat:49.01,lon:2.55,alt:390};
 c.setPlan({callsign:'LAT4721',origin:airport,dest:airport,initialFl:300,fixes:[],steps:[]});
 c.setAirports(airport,airport);
 c.respond=fn=>fn();
 c.phase='approach'; c.station='approach'; c.stationAptKey='arr';
 let ack=0;
 c.say('approach','arr',[fr?'piste':'runway',P.runway('26R',lang),',',fr?'transpondeur':'squawk',P.squawk('4721',lang),',',
  fr?'descendez':'descend',P.level(110,lang)],['26R','4721','110'],()=>ack++);
 const issued=c.expect;
 c.pilotSays('radio check');
 assert.equal(c.expect,issued,'radio check is informational only');
 c.pilotSays(fr?'impossible niveau 110':'unable flight level 110');
 assert.equal(c.expect,issued,'rejection is not acceptance');
 assert.equal(ack,0);
 c.pilotSays(fr?'piste 26 droite, niveau 110, Tricolore 4721':'runway 26 right, flight level 110, Tricolore 4721');
 assert.match(c.lastToUser.text,/collationnez uniquement le transpondeur|read back squawk only/);
 assert.equal(c.expect.fieldOnly.kind,'squawk');
 c.pilotSays(fr?'transpondeur 4712':'squawk 4712');
 assert.equal(ack,0);
 c.pilotSays(c.readbackText(),'readback');
 assert.equal(ack,1);
 assert.equal(c.expect,null);
 c.say('approach','arr',[fr?'prenez le cap':'fly heading',{text:'260',say:'260'}],['260'],()=>ack++);
 c.pilotSays(fr?'cap 270, Tricolore 260':'heading 270, Tricolore 260');
 assert.match(c.lastToUser.text,/collationnez uniquement le cap|read back heading only/);
 c.pilotSays(c.readbackText(),'readback');
 assert.equal(ack,2);
 c.say('tower','arr',[fr?'piste':'runway',P.runway('26R',lang),',',fr?'autorisé atterrissage':'cleared to land'],['26R'],()=>ack++);
 c.pilotSays(fr?'piste 26 gauche, Tricolore 26R':'runway 26 left, Tricolore 26R');
 assert.match(c.lastToUser.text,/collationnez uniquement la piste|read back runway only/);
 c.pilotSays(c.readbackText(),'readback');
 assert.equal(ack,3);
 c.say('approach','arr',[fr?'direct':'proceed direct','PG520'],['PG520'],()=>ack++);
 c.pilotSays(fr?'bien reçu':'roger');
 assert.equal(ack,3,'no unnamed direct accepted');
 c.pilotSays(fr?'direct Papa Golf cinq deux zéro':'direct Papa Golf five two zero');
 assert.equal(ack,4);
 let tries=0;c.tryDirectRequest=()=>{tries++;return true;};
 c.pilotSays('request direct LORNI or VEDUS');
 assert.equal(tries,0);
 assert.match(c.lastToUser.text,/précisez le point demandé|say requested waypoint/);
 for(const phase of ['gate','taxi','parking','done']){
   c.phase=phase;
   assert.equal(c.copiloteDemande('descent').ok,false);
 }
 c.phase='approach'; c.station='tower';
 assert.equal(c.copiloteDemande('descent').ok,false);
 c.station='approach'; c.flags.ilsPending=true;
 assert.equal(c.copiloteDemande('descent').ok,false);
}
console.log('Radio Test.74 : demandes naturelles explicites, ambiguïtés, collationnements contextualisés, corrections ciblées et essai radio non destructif.');
