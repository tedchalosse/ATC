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
// Reproduce the user's FL200 to 3000 ft: long readback gaps must not
// reset the 90 s radio cooldown; discretion is not an excursion before TOD.
c.expect=null;c.flags={};c.phase='descent';c.station='center';c.clearedFt=3000;c.clearedLevel=null;
c.flags.descentAt=now-60000;
c.flags.descentAssignment={ft:3000,mode:'discretion',at:now-60000,startAltitude:20000,started:false};
const sample=(nm,ft=20000,vs=0)=>({...p(nm),at:now,ialt:ft,alt:ft,pressureAlt:ft,vs,onGround:false});
const n0=lines.length;
now+=2000;assert.equal(c.recoverDescentClearance(sample(105)),false);
now+=2000;assert.equal(c.recoverDescentClearance(sample(103)),false);
assert.equal(lines.length,n0,'no reminder before discretionary TOD');
now+=2000;c.recoverDescentClearance(sample(82));
now+=2000;c.recoverDescentClearance(sample(81));
assert.equal(lines.length,n0+1);assert.equal(c.flags.descentAssignment.mode,'immediate');rb();
now+=13000;c.recoverDescentClearance(sample(80));
now+=2000;c.recoverDescentClearance(sample(79));
assert.equal(lines.length,n0+1,'long radio gap does not reset repeat cooldown');
now+=90000;c.recoverDescentClearance(sample(65));now+=2000;c.recoverDescentClearance(sample(64));
assert.equal(lines.length,n0+2,'persistent deviation can be reported after 90s');rb();
// Stale telemetry must not establish a lower clearance.
c.lastUser={...c.lastUser,at:now-10000};assert.equal(c.descentTarget(),null);
c.phase='gate';assert.equal(c.copiloteDemande('descent').ok,false);
c.reset();
const profile={source:'MSFS-navdata',ft:4000,ifNm:13};
assert.deepEqual(approach.extensionOffer('ZZZZ','24R',profile,{ahead:12,cross:.5,heading:8},{ialt:10000}),{minRejoin:32});
assert.equal(approach.extensionOffer('ZZZZ','24R',profile,{ahead:12,cross:5,heading:8},{ialt:10000}),null);
assert.equal(approach.extensionOffer('ZZZZ','24R',{...profile,source:null},{ahead:12,cross:.5,heading:8},{ialt:10000}),null);
console.log('Descente récupération : écart Fenix, échantillons distincts, FL autorisé conservé, T/D, rappel après retour en haut, télémétrie périmée, demande hors phase, prolongement ILS MSFS OK.');

/* Regression: actual center climb clearance, acceleration briefly reduces VS,
   then verified progress, sustained no-progress, and excursions after level-off.
   Use the same onCheckin/tick/readback path as live radio, not just a helper. */
function climbFixture(){
  let at=100000;
  const ctrl=new Controller({now:()=>at,delay:0,settings:{lang:'fr',hearOthers:false}});
  ctrl.setPlan({...plan,initialFl:370,fixes:[],steps:[]});ctrl.setAirports(orig,airport);
  ctrl.phase='climb';ctrl.station='center';ctrl.clearedLevel=150;ctrl.clearedFt=15000;
  ctrl.centerHandoff=()=>false;ctrl.descentTarget=()=>null;
  const radio=[],calls=[];
  ctrl.on('tx',m=>{if(m.kind==='atc')radio.push(m.text)});ctrl.on('descentDiagnostic',m=>calls.push(m));
  const frame=(ft,vs=0,delta=2000)=>{at+=delta;const u={...p(130),at,ialt:ft,alt:ft,
    pressureAlt:ft,agl:ft-airport.alt,gs:420,vs,hdg:240,magHdg:240,onGround:false};ctrl.tick(u,[]);return u;};
  frame(30000,1100);ctrl.onCheckin();
  assert.equal(ctrl.phase,'cruise');assert.equal(ctrl.clearedFt,37000);
  assert.match(radio.at(-1),/montez.*370/);
  const readback=()=>{const r=ctrl.suggestions().find(x=>x.intent==='readback');assert(r);ctrl.pilotSays(r.text,r.intent);at+=2000;};
  readback();
  const reminders=()=>radio.filter(x=>/vérifiez votre altitude/.test(x));
  return {ctrl,frame,readback,radio,calls,reminders};
}
{
 const f=climbFixture();
 f.frame(30060,900);f.frame(30090,150);f.frame(30105,90);
 assert.equal(f.reminders().length,0,'accelerating in a valid ongoing climb must not yield an altitude reminder');
 f.frame(30120,0);f.frame(30140,180);
 assert.equal(f.reminders().length,0,'actual slow pressure-altitude gain establishes progress');
 for(let i=0;i<32;i++)f.frame(30140,800);
 assert.equal(f.reminders().length,1,'no sustained observed gain must be detected even when reported VS is positive');
 assert.match(f.reminders()[0],/rejoignez.*370/);assert.equal(f.ctrl.clearedFt,37000);
 f.readback();f.ctrl.reset();
}
{
 const f=climbFixture();f.frame(30200,1000);f.frame(30100,100);f.frame(29880,-900);f.frame(29830,-900);
 assert.equal(f.reminders().length,1,'a material actual altitude reversal is not excused by the climb grace');
 f.ctrl.reset();
}
{
 const f=climbFixture();
 // Confirm acquisition DURING occupied radio (observation must precede busy).
 f.ctrl.lastUserTx=f.ctrl.now();
 f.frame(36900,400,500);f.frame(37000,0);
 assert(f.ctrl.flags.climbAssignment.reached);
 f.frame(35900,-900);f.frame(35800,-900);
 assert.equal(f.reminders().length,1,'after acquisition, routine altitude deviation protection is unchanged');
 assert.equal(f.ctrl.clearedFt,37000);f.ctrl.reset();
}
{
 const f=climbFixture();f.frame(30200,1000);
 // Fresh telemetry can start a step climb, and a subsequent explicit
 // descending level request must not inherit the previous climb grace.
 f.ctrl.onLevelRequest(390);f.readback();assert.equal(f.ctrl.flags.climbAssignment.ft,39000);
 f.frame(30300,150);f.frame(30320,150);assert.equal(f.reminders().length,0);
 f.ctrl.onLevelRequest(290);assert.equal(f.ctrl.flags.climbAssignment,undefined);f.ctrl.reset();
}
console.log('Clairance de montée : accélération/VS faible, stagnation réelle, inversion, acquisition et nouvelle clairance vérifiées via radio et tick.');
