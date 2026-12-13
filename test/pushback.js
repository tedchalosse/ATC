'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { GsxRemote, bindPushback } = require('../src/gsx');
const { Controller } = require('../src/controller');
const { parse } = require('../src/simbrief');
const sleep = n => new Promise(resolve => setTimeout(resolve, n));
const label = 'Prepare for Push-back and Departure';
function fixture(opts={}) {
  const commands=[],messages=[];
  const ctl=new Controller({delay:0, settings:{lang:'en'}});
  ctl.setPlan(parse({origin:{icao_code:'EGLL',plan_rwy:'27L'},destination:{icao_code:'LFPG'},atc:{callsign:'LAT2009'}}));
  if(!opts.gate) {ctl.phase='cleared';ctl.station='ground';}
  const sim=Object.assign(new EventEmitter(),{connected:true,user:{onGround:true,gs:0,...opts.user}});
  class WS {
    constructor(){queueMicrotask(()=>this.onopen());}
    reply(data){this.onmessage({data:JSON.stringify(data)});}
    send(s){
      const o=JSON.parse(s);
      if(o.type==='subscribe')return this.reply({type:'snapshot',menuShown:false});
      commands.push(o);
      if(o.verb==='menu.open'){
        this.reply({type:'patch',path:'/menu',value:{entries:opts.entries||['Request Boarding', label, 'Reposition Aircraft'],disabled:opts.disabled}});
        this.reply({type:'patch',path:'/menuShown',value:true});
      }
      this.reply({type:'result',id:o.id,ok:o.verb!=='menu.pick'||!opts.reject});
    }
    close(){this.onclose();}
  }
  const remote=new GsxRemote(null,{WebSocket:WS});
  bindPushback(ctl,sim,remote,{gsxPushback:!opts.off},m=>messages.push(m));
  sim.emit('user',sim.user);
  const request=(text='Tricolore 2009, request pushback and startup')=>ctl.pilotSays(text);
  return {ctl,sim,remote,commands,messages,request};
}
(async()=>{
  for (const text of ['Tricolore 2009, request pushback and startup','Tricolore 2009 demandons repoussage et mise en route']) {
    const x=fixture();x.request(text);x.request(text);
    assert.equal(x.commands.length,0);
    await sleep(500);
    assert.match(x.ctl.lastToUser.text,/approved/);
    assert.deepEqual(x.commands.map(c=>c.verb),['menu.open','menu.pick']);
    assert.equal(x.commands[1].args.index,1);
    assert.match(x.messages.at(-1),/acceptée/);
    x.remote.stop();
  }
  for(const opts of [{gate:true},{off:true},{user:{onGround:false}},{user:{gs:5}},{text:'request startup'},{text:'cancel pushback'},{text:'pushback approved'}]){
    const x=fixture(opts);x.request(opts.text);await sleep(25);assert.equal(x.commands.length,0);x.remote.stop();
  }
  for(const opts of [{entries:['Stop pushback','Continue pushback']},{entries:[label,label]},{disabled:[false,true]}, {abort:true},{changed:true}]){
    const x=fixture(opts);x.remote.start();x.request();await sleep(50);
    if(opts.abort)x.ctl.cancel();
    if(opts.changed)x.remote.state.menu.entries=['Turn Left','Turn Right'];
    await sleep(300);
    assert.deepEqual(x.commands.map(o=>o.verb),['menu.open']);x.remote.stop();
  }
  const x=fixture({reject:true,entries:['Préparer le repoussage et le départ']});
  x.remote.start();x.request();await sleep(350);assert.match(x.messages.at(-1),/refusée/);x.remote.stop();
  const y=fixture();y.remote.start();y.request();await sleep(50);y.remote.stop();await sleep(300);
  assert.deepEqual(y.commands.map(o=>o.verb),['menu.open']);
  const z=fixture();z.request();z.request('cancel pushback');await sleep(60);
  assert.equal(z.commands.length,0);assert.equal(z.ctl.phase,'cleared');z.remote.stop();
  console.log('OK GSX : 17 scénarios de repoussage simulés');
})().catch(e=>{console.error(e);process.exitCode=1;});
