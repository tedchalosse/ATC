'use strict';
const {app, BrowserWindow} = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
app.whenReady().then(async () => {
  const win = new BrowserWindow({show:false,width:1440,height:900,webPreferences:{
    preload:path.join(__dirname,'nd-ui-preload.cjs'),contextIsolation:true,backgroundThrottling:false,
    additionalArguments:['--lat-test-photo='+require('./fond-radio-fixture.cjs').replace(/=+$/,'')]
  }});
  await win.loadFile(path.join(__dirname,'../renderer/index.html'));
  await win.webContents.executeJavaScript(`(async () => {
    const photo = document.getElementById('radioBackdrop');
    await photo.decode();
    if (photo.hidden) await new Promise(resolve => photo.addEventListener('load', resolve, {once:true}));
  })()`);
  const r = await win.webContents.executeJavaScript(`(() => {
    const elt = id => document.getElementById(id);
    const open = key => document.querySelector('[data-tab="' + key + '"]').click();
    const out = [];
    out.push(elt('radioBackdrop').naturalWidth === 16 && getComputedStyle(elt('radioBackdrop')).display !== 'none');
    out.push(!elt('radio').hidden && elt('trafic').hidden && elt('radar').hidden);
    window.api.testConnection(true);
    out.push(elt('ndMiniStatus').textContent.startsWith('1 appareil affiché'));
    out.push(elt('ndMini').getContext('2d').getImageData(1,1,1,1).data[3] === 255);
    open('radar');
    out.push(getComputedStyle(elt('radioBackdrop')).display !== 'none');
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
  assert.deepEqual(r,[true,true,true,true,true,true,true,true,true]);
  await win.webContents.executeJavaScript(`(() => {
    document.querySelector('[data-tab="radio"]').click();
    const chat = document.getElementById('chat');
    for (let i = 0; i < 80; i++) {
      const row = document.createElement('p');
      row.className = 'bub';
      row.textContent = 'Aquitaine Approche : continuez la descente vers le niveau 100.';
      chat.append(row);
    }
    const last = document.getElementById('lastRadioInstruction');
    last.hidden = false;
    last.textContent = 'Aquitaine Approche : poursuivez la descente et rappelez au prochain point.';
    document.getElementById('update').hidden = false;
    document.getElementById('copPill').hidden = false;
  })()`);
  for (const [width,height] of [[1440,900],[1280,720],[920,590],[768,550]]) {
    win.setContentSize(width,height);
    const layout = await win.webContents.executeJavaScript(`new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const fullyVisible = id => {
          const box = document.getElementById(id).getBoundingClientRect();
          return box.height > 0 && box.top >= 0 && box.bottom <= innerHeight && box.right <= innerWidth;
        };
        const chat = document.getElementById('chat');
        const fit = () => document.scrollingElement.scrollHeight <= innerHeight &&
          document.scrollingElement.scrollWidth <= innerWidth && scrollY === 0;
        const summaries = Array.from(document.querySelectorAll('.radio-tools summary'));
        const tools = ['loadPlan','atisDep','qTitle'].map((id,i) => {
          summaries[i].click();
          const control = document.getElementById(id);
          return fullyVisible(id) && control.checkVisibility() &&
            document.querySelectorAll('.radio-tools details[open]').length === 1 && fit();
        });
        summaries[2].click();
        resolve({
          fit:fit(), actual:[innerWidth,innerHeight], tools,
          visible:['fMhz','kLvl','ptt','ndMini','ndMiniStatus','openTaxiMap'].every(fullyVisible),
          radarHeight:document.getElementById('ndMini').getBoundingClientRect().height,
          chatScrolls:chat.scrollHeight > chat.clientHeight && chat.clientHeight > 30
        });
      })))`);
    assert.deepEqual(layout.actual,[width,height]);
    assert.ok(layout.fit && layout.visible && layout.radarHeight >= 95 && layout.chatScrolls &&
      layout.tools.every(Boolean), JSON.stringify(layout));
  }
  console.log('Electron : Radio sans défilement à quatre tailles de fenêtre, avec historique et bandeau de mise à jour');
  console.log('Electron : fond commun à Radio et Radar, radar connecté, trafic masqué, déconnexion et carte de roulage OK');
  app.exit(0);
}).catch(err=>{console.error(err); app.exit(1);});
