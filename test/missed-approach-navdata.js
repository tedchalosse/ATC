'use strict';
const assert=require('node:assert/strict');
const geo=require('../src/geo'),RW=require('../src/runways'),nav=require('../src/missed-approach-navdata'),{Controller}=require('../src/controller');
const origin={icao:'LFPG',lat:49.01,lon:2.55,alt:390,runway:'27R'};
const terminal={fix:'BAVAD',lat:60.46611111111111,lon:11.084444444444445};
const base={type:3,fix:'',fixRegion:'',fixType:0,lat:0,lon:0,origin:'GSW',region:'EN',originType:86,originLat:60.225,originLon:11.09,course:192,trueDegree:0,turn:0,theta:0,rho:0,minutes:0,distance:2.5*1852,desc:1,m:1524,m2:0,speedDesc:0,speed:0};
const legs=[base,{...base,course:223,distance:20*1852,turn:2},{...base,...terminal,type:7,turn:2,course:0,distance:0,desc:0}];
const proc={type:4,suffix:'Y',runway:'19R',initialFt:5000,rnp:0,n:3,legs};
const reader=b=>{let i=0;return {remaining:()=>b.length-i,readInt32(){let n=b.readInt32LE(i);i+=4;return n},readFloat32(){let n=b.readFloatLE(i);i+=4;return n},readFloat64(){let n=b.readDoubleLE(i);i+=8;return n},readString8(){let s=b.toString('latin1',i,i+8);i+=8;return s}}};
const pack=(pairs)=>{const a=[];for(const [type,v] of pairs){const b=Buffer.alloc(type==='s'||type==='d'?8:4);if(type==='s')b.write(v||'');else if(type==='i')b.writeInt32LE(v);else if(type==='d')b.writeDoubleLE(v);else b.writeFloatLE(v);a.push(b);}return Buffer.concat(a)};
const wire=l=>pack([['i',l.type],['s',l.fix],['s',l.fixRegion],['i',l.fixType],['d',l.lat],['d',l.lon],['s',l.origin],['s',l.region],['i',l.originType],['d',l.originLat],['d',l.originLon],['f',l.course],['i',l.trueDegree],['i',l.turn],['f',l.theta],['f',l.rho],['i',l.minutes],['f',l.distance],['i',l.desc],['f',l.m],['f',l.m2],['i',l.speedDesc],['f',l.speed]]);
const decode=(mutate=null)=>{
 const d=nav.init(),send=(type,b,extra={})=>nav.collect(d,{type,data:reader(b),...extra},(n,k)=>n+(k===2?'R':'L'));
 send(0,pack([['i',1]]));
 for(const i of [2,0,1])send(9,mutate&&i===1?mutate(wire(legs[i])):wire(legs[i]),{isListItem:true,parentUniqueRequestId:42,itemIndex:i});
 send(5,pack([['i',4],['i',89],['i',19],['i',2],['f',5000],['i',0],['i',3]]),{isListItem:true,uniqueRequestId:42,itemIndex:0});
 return nav.complete(d);
};
const decoded=decode();assert.equal(decoded[0].initialFt,5000);assert.equal(decoded[0].legs[0].m,1524);
assert.equal(decode(b=>b.subarray(0,-1)),null);
const plan=(approach='ILS Y RWY19R')=>({callsign:'LAT3146',origin,dest:{icao:'ENGM',runway:'19R',approach},fixes:[],steps:[],initialFl:350,flightRules:'I'});
function make({raw='ILS Y RWY19R',rows=[proc],stale=false,traffic=true}={}){
 let now=Date.UTC(2026,11,25,15);
 const arr={icao:'ENGM',lat:60.22,lon:11.09,alt:680,runways:[{lat:60.22,lon:11.09,hdg:196,lengthM:3500,widthM:45,primary:'19R',secondary:'01L'}],
  ilsRunways:['19R'],freqs:[{type:'tower',mhz:118.1,name:'Oslo Tower'},{type:'approach',mhz:124.3,name:'Oslo Approach'}],
  navMissed:{source:'MSFS-navdata',at:now-(stale?13*3600000:0),rows}};
 const end=RW.ends(arr.runways)[0],pos=n=>geo.dest(end.threshold,n>=0?16:196,Math.abs(n));
 const p=(ident,index,n,ft,desc=1)=>({ident,index,...pos(n),metres:ft*.3048,desc,isIF:index===0,isFAF:index===1});
 arr.navApproaches=[{type:4,suffix:'Y',runway:'19R',faf:'XINLO',count:3,legs:[p('ODUDI',0,12,4000),p('XINLO',1,7,3000),p('RW19R',2,0,680,0)]}];
 const c=new Controller({delay:0,now:()=>now,settings:{lang:'en',traffic,hearOthers:false}});
 c.setPlan(plan(raw));c.setAirports(origin,arr);c.runways();c.phase='final';c.station='tower';c.stationAptKey='arr';
 let tx=[];c.on('tx',x=>{if(x.kind==='atc')tx.push(x.text)});
 const tick=(dt,n,ft,more={},contacts=[])=>{now+=dt;c.missedTrafficEvidence={airport:'ENGM',groundAt:null,terminalAt:now};c.tick({...pos(n),at:now,ialt:ft,alt:ft,agl:ft-680,vs:1200,hdg:196,gs:150,onGround:false,...more},contacts.map(x=>({...x,at:x.at??now})))};
 const confirm=(intent='missedfmc',copilot=false)=>{const p=c.suggestions().find(x=>x.intent===intent);return p&&c.pilotSays(p.text,p.intent,false,copilot)};
 return {c,arr,tick,tx,confirm,pos};
}
module.exports={make,reader,pack,wire,legs,proc,terminal};
if(require.main===module){
const a=make();a.tick(0,3,2000);assert(a.c.missedProfiles().length===1);assert(!a.confirm('missedfmc',true)?.ok);assert(a.confirm().ok);
a.c.onGoAround();assert(a.c.flags.missed.procedure);assert.match(a.tx.at(-1),/climb to/i);assert.equal(a.c.clearedFt,null);
a.tick(12000,-2,3500);assert.equal(a.c.flags.missed.stage,'contact');a.c.onCheckin();
a.tick(5000,15,4000);assert(a.c.flags.missed,'former final geometry does not complete missed approach');
assert(!a.confirm('misseddone'));
a.tick(5000,30,5000,terminal);assert(a.c.flags.missed.terminalSeen);assert(a.confirm('misseddone').ok);
a.tick(5000,15,5400);assert(a.c.flags.missed,'too high, no descent or clearance');
a.tick(5000,15,4000,{},[{...a.pos(-.02),objectId:33,callsign:'LAT2222',alt:680,gs:15,onGround:true}]);assert(a.c.flags.missed,'occupied runway');
a.tick(5000,15,4000);assert(a.c.flags.missed,'lost previously observed traffic is not clear');
a.tick(5000,15,4000,{},[{...geo.dest(a.pos(0),100,1),objectId:33,callsign:'LAT2222',alt:680,gs:15,onGround:true}]);
a.tick(5000,14.8,4000,{},[{...geo.dest(a.pos(0),100,1),objectId:33,callsign:'LAT2222',alt:680,gs:15,onGround:true}]);
assert(a.c.flags.ilsPending,'confirmed new ILS only after completion, position and traffic');assert(!a.c.flags.missed);
assert(a.c.expect?.then);a.c.expect.then();assert(a.c.flags.missedArrivalGuard);a.c.expect=null;a.c.phase='final';a.c.station='tower';a.c.tryLanding(true);assert(!a.c.flags.landingCleared,'nouveau ILS autorisé, mais aucune autorisation atterrissage sans observation sol fraîche');
const above=make();above.tick(0,3,5400);assert(above.confirm().ok);above.c.onGoAround();assert(!/climb to|descend to/.test(above.tx.at(-1)));
const noConfirm=make();noConfirm.tick(0,3,2000);noConfirm.c.onGoAround();assert(!noConfirm.c.flags.missed.procedure);assert.match(noConfirm.tx.at(-1),/if available/);
for(const opts of [{raw:'ILS X RWY19R'},{stale:true},{rows:[{...proc,initialFt:1524}]},{rows:[{...proc,legs:[...legs.slice(0,2),{...legs[2],type:14}]}]},{rows:[{...proc,legs:[{...base,minutes:1},...legs.slice(1)]}]},{rows:[proc,proc]}]){
 const x=make(opts);x.tick(0,3,2000);assert(!x.confirm());x.c.onGoAround();assert(!x.c.flags.missed.procedure);assert(!/climb to/.test(x.tx.at(-1)));
}
const generic=make({raw:'ILS19R'});generic.tick(0,3,2000);assert(generic.confirm().ok);generic.c.onGoAround();assert(generic.c.flags.missed.procedure,'generic OFP requires explicit exact FMC report');
const absent=make({raw:''});absent.tick(0,3,2000);assert(absent.confirm().ok);absent.c.onGoAround();assert(absent.c.flags.missed.procedure);
const noTraffic=make({traffic:false});noTraffic.tick(0,3,2000);assert(noTraffic.confirm().ok);noTraffic.c.onGoAround();noTraffic.tick(12000,-2,3500);noTraffic.c.onCheckin();noTraffic.tick(5000,30,5000,terminal);assert(noTraffic.confirm('misseddone').ok);noTraffic.tick(5000,15,4000);assert(noTraffic.c.flags.missed,'absence de trafic confirmé ne signifie pas piste libre');
const changed=make();changed.tick(0,3,2000);assert(changed.confirm().ok);changed.c.onGoAround();changed.c.invalidateMissedProcedure();assert(changed.c.flags.missed.strict&&!changed.c.flags.missed.procedure);
const revised=make();revised.tick(0,3,2000);assert(revised.confirm().ok);revised.c.onGoAround();revised.c.setPlan({...plan(),generatedAt:'regenerated'});assert(revised.c.flags.missed?.strict&&!revised.c.flags.missed.procedure);revised.c.resync(revised.c.lastUser);assert.equal(revised.c.phase,'approach');
const changedPlan=make();changedPlan.tick(0,3,2000);assert(changedPlan.confirm().ok);changedPlan.c.setPlan(plan('ILS X RWY19R'));changedPlan.c.onGoAround();assert(!changedPlan.c.flags.missed.procedure);
console.log('ENGM Y19R synthetic facility records, explicit FMC/completion, stale/ambiguous/hold, traffic and rejoin guards verified.');

}
