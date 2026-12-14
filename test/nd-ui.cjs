'use strict';
const {app, BrowserWindow} = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
app.whenReady().then(async () => {
  const win = new BrowserWindow({show:false,width:1440,height:900,webPreferences:{
    preload:path.join(__dirname,'nd-ui-preload.cjs'),contextIsolation:true,backgroundThrottling:false
  }});
  await win.loadFile(path.join(__dirname,'../renderer/index.html'));
  const r = await win.webContents.executeJavaScript(`(() => {
    const elt = id => document.getElementById(id);
    const open = key => document.querySelector('[data-tab="' + key + '"]').click();
    const out = [];
    out.push(!elt('radio').hidden && elt('trafic').hidden && elt('radar').hidden);
    window.api.testConnection(true);
    out.push(elt('ndMiniStatus').textContent.startsWith('1 appareil affiché'));
    out.push(elt('ndMini').getContext('2d').getImageData(1,1,1,1).data[3] === 255);
    open('radar');
    out.push(!elt('radar').hidden && elt('radio').hidden && elt('ndFullStatus').textContent.startsWith('1 appareil affiché'));
    elt('ndTraffic').click();
    out.push(elt('ndFullStatus').textContent.includes('Trafic masqué'));
    window.api.testConnection(false);
    out.push(elt('ndFullStatus').textContent === 'En attente du simulateur');
    elt('radarRadio').click();
    elt('openTaxiMap').click();
    out.push(!elt('trafic').hidden && elt('radio').hidden && elt('mAirport').classList.contains('on'));
    return out;
  })()`);
  assert.deepEqual(r,[true,true,true,true,true,true,true]);
  console.log('Electron : Radio, radar connecté, trafic masqué, déconnexion et carte de roulage OK');
  app.exit(0);
}).catch(err=>{console.error(err); app.exit(1);});
