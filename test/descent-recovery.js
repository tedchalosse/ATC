'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo'),RW=require('../src/runways'),approach=require('../src/approach');
const {Controller}=require('../src/controller');
let now=100000;
const airport={icao:'ZZZZ',name:'Test',lat:49,lon:8,alt:400,runways:[{lat:49,lon:8,hdg:240,lengthM:3500,widthM:45,primary:'24R',secondary:'06L'}],ilsRunways:['24R'],freqs:[{type:'approach',mhz:119.7}]};
const end=RW.ends(airport.runways)[0],p=n=>geo.dest(end.threshold,60,n);
const orig={...p(150),icao:'AAAA',name:'Origin',runway:'24'};
const plan={origin:orig,dest:{...airport,runway:'24R'},callsign:'LAT0001',initialFl:290,fixes:[{ident:'TOD',...p(90),stage:'DES',alt:29000}],steps:[]};
const c=new Controller({now:()=>now,delay:0,settings:{lang:'fr',hearOthers:false}});
c.setPlan(plan);c.setAirports(orig,airport);c.phase='cruise';c.station='center';c.clearedFt=29000;c.clearedLevel=290;
c.centerHandoff=()=>false;
const lines=[],diag=[];c.on('tx',m=>{if(m.kind==='atc')lines.push(m.text)});c.on('descentDiagnostic',m=>diag.push(m));
function frame(n,ft,vs=0){now+=2000;const u={...p(n),at:now,ialt:ft,alt:ft,pressureAlt:ft,agl:ft-airport.alt,gs:380,vs,hdg:240,magHdg:240,onGround:false};c.tick(u,[]);return u;}
function rb(){const s=c.suggestions().find(x=>x.intent==='readback');assert(s);c.pilotSays(s.text,s.intent);now+=2000;}
frame(105,22000,-6000);
assert.equal(c.clearedFt,29000);assert.equal(c.phase,'cruise');assert.equal(lines.length,0);
frame(104,21900,-4000);
assert.equal(c.clearedFt,29000);assert.match(lines.at(-1),/dernière clairance.*290/);assert.equal(diag.at(-1).action,'recovery');
rb();
// Climbing back to the authorized FL, no contradictory new descent.
frame(101,24500,2200);assert.equal(c.clearedFt,29000);
frame(98,29000);assert.equal(c.clearedFt,29000);assert.equal(c.phase,'cruise');
frame(86,29000);assert.equal(c.phase,'descent');assert(c.clearedFt<29000);
rb();
// Fenix returned above the assigned descent level and stopped descending.
const prior=c.clearedFt;now+=46000;
frame(81,29000);const n=lines.length;
c.tick(c.lastUser,[]);assert.equal(lines.length,n,'duplicate frame cannot trigger correction');
frame(80,29000);assert.match(lines.at(-1),/poursuivez la descente vers/);assert.equal(c.clearedFt,prior);
rb();
frame(79,28000,-1500);assert.equal(c.clearedFt,prior);
frame(75,prior);assert(diag.some(m=>m.action==='resume'&&m.source.includes('retrouvé')));
assert.equal(c.flags.descentRecovery,undefined);
// Stale telemetry must not establish a lower clearance.
c.lastUser={...c.lastUser,at:now-10000};assert.equal(c.descentTarget(),null);
c.phase='gate';assert.equal(c.copiloteDemande('descent').ok,false);
c.reset();
const profile={source:'MSFS-navdata',ft:4000,ifNm:13};
assert.deepEqual(approach.extensionOffer('ZZZZ','24R',profile,{ahead:12,cross:.5,heading:8},{ialt:10000}),{minRejoin:32});
assert.equal(approach.extensionOffer('ZZZZ','24R',profile,{ahead:12,cross:5,heading:8},{ialt:10000}),null);
assert.equal(approach.extensionOffer('ZZZZ','24R',{...profile,source:null},{ahead:12,cross:.5,heading:8},{ialt:10000}),null);
console.log('Descente récupération : écart Fenix, échantillons distincts, FL autorisé conservé, T/D, rappel après retour en haut, télémétrie périmée, demande hors phase, prolongement ILS MSFS OK.');
