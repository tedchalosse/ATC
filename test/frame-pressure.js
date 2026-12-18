'use strict';
const assert=require('node:assert/strict');
const {FramePressure}=require('../src/frame-pressure');
const f=new FramePressure(), t=Date.UTC(2026,11,18);
assert.deepEqual(f.state(t),{fps:null,level:0});
f.observe(12,2,t);
assert.deepEqual(f.state(t),{fps:null,level:0});
for(let i=0;i<8;i++) {f.observe(21,1,t+i*1000);f.observe(13,1,t+i*1000+25);}
assert.deepEqual(f.state(t+7100),{fps:21,level:0});
f.observe(21,1,t+8000);
assert.deepEqual(f.state(t+8100),{fps:21,level:1});
for(let i=9;i<=18;i++)f.observe(21,1,t+i*1000);
assert.equal(f.state(t+18000).level,2);
for(let i=19;i<=75;i++)f.observe(39,1,t+i*1000);
assert.equal(f.state(t+75000).level,0);
assert.deepEqual(f.state(t+82000),{fps:null,level:0});
f.observe(38,1,t+83000);assert.deepEqual(f.state(t+83000),{fps:38,level:0});
console.log('FPS MSFS : cadence visuelle, hystérésis, accélération et arrêt des mesures');
