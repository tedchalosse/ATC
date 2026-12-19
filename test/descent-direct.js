'use strict';

const assert = require('node:assert/strict');
const geo = require('../src/geo');
const descent = require('../src/descent');
const {Controller} = require('../src/controller');
const dest={icao:'LFBD',name:'Bordeaux',lat:44.829,lon:-0.714,alt:166,runway:'23',
  runways:[{lat:44.828,lon:-0.723,hdg:225,lengthM:3100,primary:'23',secondary:'05'}],freqs:[]};
const point=(nm,ialt=10000)=>({...geo.dest(dest,0,nm),ialt,alt:ialt,agl:ialt-dest.alt,onGround:false,gs:250,hdg:180,track:180});
const plan={callsign:'LAT5799',origin:{...point(190),icao:'LFPG'},dest,
  star:'CNA2L',initialFl:260,steps:[],fixes:[
    {...point(95),ident:'TOD',alt:26000,stage:'DES'},
    ...[['CNA',82],['BD011',55],['VAGNA',38]].map(([ident,nm]) =>
      ({...point(nm),ident,stage:'ARR',via:'CNA2L',sidstar:true}))
  ]};
const data=descent.profile(plan), user=point(65);

assert.equal(descent.directCandidate(data,plan,'23',user,10000,[],'BD011').fix.ident,'BD011');
assert.equal(descent.directCandidate(data,plan,'23',user,10000,[],'VAGNA').reason,'skipped-fix');
assert.equal(descent.directCandidate(data,plan,'05',user,10000,[],'BD011').reason,'procedure');
assert.equal(descent.directCandidate(data,plan,'23',point(65,7000),7000,[],'BD011').reason,'restriction');
assert.equal(descent.directCandidate(data,plan,'23',user,10000,[{...point(62),callsign:'AFR1400'}],'BD011').reason,'traffic');
assert.equal(descent.directCandidate(data,plan,'23',{...user,track:100},10000,[],'BD011').reason,'geometry');

let now=400000;
const c=new Controller({delay:0,now:()=>now,settings:{lang:'fr',hearOthers:false}});
const diagnostics=[];
c.on('descentDiagnostic',d=>diagnostics.push(d));
c.setPlan(plan);
c.setAirports(plan.origin,dest);
c.phase='descent';c.station='approach';c.stationAptKey='arr';
c.clearedFt=10000;c.clearedLevel=100;c.lastUser=user;
c.arrRwy=require("../src/runways").ends(dest.runways).find(r=>r.name==="23");
const route=c.descentProfile;
assert.equal(c.tryDirectRequest('VAGNA'),true);
assert.match(c.lastToUser.text,/direct impossible.*point précédent/);
assert.equal(c.expect,null);
assert.equal(c.tryDirectRequest('BD011'),true);
assert.match(c.lastToUser.text,/direct BD011.*restrictions inchangées/);
assert.equal(c.descentProfile,route);
assert.equal(c.clearedFt,10000);
assert.equal(c.expect.required[0],'BD011');
assert.equal(diagnostics.at(-1).action,'direct');

c.expect=null;
c.clearedFt=20000;c.clearedLevel=200;
c.lastUser=point(83,20000);
assert.match(c.giveDescent(true).text,/maintenez votre niveau.*CNA/);
assert.equal(diagnostics.at(-1).action,'hold');
assert.equal(diagnostics.at(-1).ft,null);
assert(c.view().queue.some(x=>x.self && /Descente en attente.*CNA/.test(x.what)));
const prior=diagnostics.length;
c.giveDescent(true);
assert.equal(diagnostics.length,prior,'journal non dupliqué si le motif est inchangé');
now+=1500;
c.tick(point(80,20000),[]);
assert.equal(c.clearedFt,8000,'le tick reprend la descente après la restriction, sans nouvelle demande');
assert.equal(diagnostics.at(-1).action,'resume');
assert.match(diagnostics.at(-1).source,/reprise après star/);
assert(!c.view().queue.some(x=>/Descente en attente/.test(x.what)));

const c2=new Controller({delay:0,settings:{lang:'en'}});
c2.setPlan(plan);c2.setAirports(plan.origin,dest);c2.lastUser={...user,...geo.dest(user,90,35)};
c2.phase='descent';c2.station='approach';c2.stationAptKey='arr';c2.clearedFt=10000;
assert.match(c2.giveDescent(true).text,/maintain present level.*route not confirmed/);
console.log('Direct STAR et reprise de descente : procédure, waypoint suivant, trafic, contraintes et journal OK');
