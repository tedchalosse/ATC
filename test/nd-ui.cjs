'use strict';
const {app, BrowserWindow, ipcMain} = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
app.whenReady().then(async () => {
  ipcMain.handle('test-airport-photo',()=>({ok:true,icao:'LFPG',bounds:{south:48.985,west:2.485,north:49.045,east:2.635},credit:'© IGN BD ORTHO · Licence Ouverte 2.0 · données de vol test',image:'data:image/jpeg;base64,'+require('node:fs').readFileSync(path.join(__dirname,'fixtures/ign-lfpg.jpg')).toString('base64')}));
  const win = new BrowserWindow({show:false,width:1440,height:900,webPreferences:{
    preload:path.join(__dirname,'nd-ui-preload.cjs'),contextIsolation:true,backgroundThrottling:false,
    additionalArguments:['--lat-test-photo='+require('./fond-radio-fixture.cjs').replace(/=+$/,'')]
  }});
  await win.loadFile(path.join(__dirname,'../renderer/index.html'));
  // Certains écrans virtuels Windows plafonnent la fenêtre native à 1008x655.
  // Tester les dimensions CSS exactes sans dépendre de la taille de cet écran.
  const devtools = win.webContents.debugger;
  devtools.attach('1.3');
  const viewport = (width,height) => devtools.sendCommand('Emulation.setDeviceMetricsOverride',
    {width,height,screenWidth:width,screenHeight:height,deviceScaleFactor:1,mobile:false});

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
    elt('fullRadarMode').value = 'WX'; elt('fullRadarMode').dispatchEvent(new Event('change', {bubbles:true}));
    out.push(elt('ndFullStatus').textContent.includes('Trafic masqué'));
    window.api.testConnection(false);
    out.push(elt('ndFullStatus').textContent === 'En attente du simulateur');
    elt('radarRadio').click();
    elt('openTaxiMap').click();
    out.push(!elt('trafic').hidden && elt('radio').hidden && elt('mAirport').classList.contains('on'));
    return out;
  })()`);
  assert.deepEqual(r,[true,true,true,true,true,true,true,true,true]);
  // Test.95 visual radio: actual bubble renderer and fixture data, no operational transmissions.
  console.log('Electron : radio et radar de base vérifiés, contrôle visuel Test.95 en cours.');
  await viewport(1280,720);
  const radioVisual = await win.webContents.executeJavaScript(`(() => {
    const e=id=>document.getElementById(id);
    document.querySelector('[data-tab="radio"]').click();
    window.api.testConnection(true);
    const at=Date.now();
    const rows=[
      {kind:'me',station:'Aquitaine Approche',at,text:'LAT5345, niveau 100.'},
      {kind:'atc',station:'Aquitaine Approche',at,text:'LAT5345, poursuivez la descente.'},
      {kind:'me',byCopilot:true,station:'Aquitaine Approche',at,text:'LAT5345, bien reçu.'},
      {kind:'atc-ai',station:'Aquitaine Approche',to:'AFR327',at,text:'AFR327, rappelez en finale.'},
      {kind:'ai',from:'AFR327',station:'Aquitaine Approche',at,text:'AFR327, <img src=x> en finale.'}
    ].map(bubble);
    const control=getComputedStyle(rows[1]), pilot=getComputedStyle(rows[0]), trafficControl=getComputedStyle(rows[3]), trafficPilot=getComputedStyle(rows[4]);
    return {
      labels:rows.map(r=>r.querySelector('.radio-tag').textContent),
      roles:rows.map(r=>r.dataset.role),
      ownDistinct:control.borderLeftColor!==pilot.borderLeftColor&&control.backgroundColor!==pilot.backgroundColor,
      trafficDistinct:trafficControl.borderLeftColor!==trafficPilot.borderLeftColor,
      chronological:rows.every((r,i)=>i===0||rows[i-1].nextElementSibling===r),
      escaped:rows[4].querySelector('img')===null&&rows[4].querySelector('.radio-message').textContent.includes('<img src=x>'),
      last:e('lastRadioInstruction').textContent,
      freq:e('fMhz').textContent,
      frequencySize:parseFloat(getComputedStyle(e('fMhz')).fontSize),
      backdropOpacity:parseFloat(getComputedStyle(e('radioBackdrop')).opacity),
      displayBackground:getComputedStyle(e('fMhz').closest('.radio-display')).backgroundColor
    };
  })()`);
  assert.deepEqual(radioVisual.labels,['Pilote','Contrôle','Copilote','Trafic · Contrôle','Trafic · Pilote']);
  assert.deepEqual(radioVisual.roles,['pilot','controller','pilot','controller','pilot']);
  assert.ok(radioVisual.ownDistinct&&radioVisual.trafficDistinct&&radioVisual.chronological&&radioVisual.escaped,JSON.stringify(radioVisual));
  assert.equal(radioVisual.last,'LAT5345, poursuivez la descente.');
  assert.equal(radioVisual.freq,'119.275');
  assert.ok(radioVisual.frequencySize >= 40 && radioVisual.backdropOpacity === .48);
  assert.notEqual(radioVisual.displayBackground,'rgba(0, 0, 0, 0)');
  const fs=require('node:fs');
  fs.mkdirSync('dist/preview-radio', {recursive:true});
  console.log('Electron : fréquence active agrandie, fond atténué, contrôleur/pilote distingués et messages inchangés.');
  await new Promise(resolve=>setTimeout(resolve,200));
  const screenshot = await Promise.race([
    win.webContents.capturePage(),
    new Promise((_,reject)=>setTimeout(()=>reject(new Error('Capture Radio en attente après 10 s')),10000))
  ]);
  assert.ok(!screenshot.isEmpty(),'Capture Radio vide');
  fs.writeFileSync('dist/preview-radio/radio-test97-1280x720.png',screenshot.toPNG());
  console.log('Electron : capture Radio enregistrée.');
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
  // Une fenêtre non visible peut suspendre les frames après capturePage sous Windows CI.
  win.showInactive();
  const bounded = (promise,label) => Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error(label+' : délai dépassé')),12000))]);
  for (const [width,height] of [[1920,1080],[1440,900],[1278,833],[1280,720],[1150,700],[920,590],[768,550]]) {
    console.log('Electron : validation '+width+'×'+height);
    await bounded(viewport(width,height),'Dimensions CSS '+width);
    await new Promise(resolve=>setTimeout(resolve,150));
    const layout = await bounded(win.webContents.executeJavaScript(`(() => {
        const fullyVisible = id => {
          const box = document.getElementById(id).getBoundingClientRect();
          return box.height > 0 && box.top >= 0 && box.bottom <= innerHeight && box.right <= innerWidth;
        };
        const chat = document.getElementById('chat');
        const fit = () => document.scrollingElement.scrollHeight <= innerHeight &&
          document.scrollingElement.scrollWidth <= innerWidth && scrollY === 0;
        const summaries = Array.from(document.querySelectorAll('.radio-tools summary'));
        const wide = innerWidth >=1150 && innerHeight >=700;
        const tools = ['loadPlan','atisDep','qTitle'].map((id,i) => {
          if(wide) {
            const control=document.getElementById(id);
            return control.checkVisibility() && document.querySelectorAll('.radio-tools details[open]').length === 3 && fit();
          }
          summaries[i].click();
          const control = document.getElementById(id);
          return fullyVisible(id) && control.checkVisibility() &&
            document.querySelectorAll('.radio-tools details[open]').length === 1 && fit();
        });
        if(!wide) summaries[2].click();
        const radar=document.getElementById('ndMini');
        const main=document.querySelector('#radio .main').getBoundingClientRect();
        const centre=document.getElementById('latCentre').getBoundingClientRect();
        const side=document.querySelector('#radio .side').getBoundingClientRect();
        return {
          wideLayout:wide ? document.body.classList.contains('lat-wide') && radar.closest('#latRadarHome')!==null && centre.width>main.width && centre.x>=main.right && side.x>=centre.right && fullyVisible('latTrafficCards') : radar.closest('.side')!==null && document.getElementById('latCentre').hidden,
          fit:fit(), actual:[innerWidth,innerHeight], tools,
          visible:['fMhz','kLvl','ptt','ndMini','ndMiniStatus','openTaxiMap'].every(fullyVisible),
          radarHeight:document.getElementById('ndMini').getBoundingClientRect().height,
          chatScrolls:chat.scrollHeight > chat.clientHeight && chat.clientHeight > 30
        };
      })()`),'Disposition '+width);
    console.log('Disposition : '+JSON.stringify(layout));
    assert.deepEqual(layout.actual,[width,height]);
    assert.ok(layout.fit && layout.wideLayout && layout.visible && layout.radarHeight >= 95 && layout.chatScrolls &&
      layout.tools.every(Boolean), JSON.stringify(layout));
  }
  console.log('Electron : aperçu centre de contrôle');
  await bounded(viewport(1672,941),'Aperçu dimensions');
  await win.webContents.executeJavaScript(`(()=>{
    document.getElementById('radioBackdrop').hidden=true;
    document.getElementById('update').hidden=true;
    document.getElementById('copPill').hidden=true;
    document.getElementById('chat').querySelectorAll('.bub').forEach(e=>e.remove());
    window.api.testCentrePreview();
    const at=Date.now();
    [
      {kind:'atc',station:'Sol',at:at-15000,text:'Tricolore 5486, roulez point d’arrêt.'},
      {kind:'me',station:'Sol',at:at-9000,text:'Reçu, Tricolore 5486.'},
      {kind:'atc',station:'Sol',at:at-1000,text:'Tricolore 5486, contactez Tour CDG sur 121.850, bon roulage.'}
    ].forEach(bubble);
    const badge=document.createElement('span');badge.className='pill strong';badge.id='latTestBadge';badge.textContent='DONNÉES DE TEST';document.querySelector('.top .pills').append(badge);
  })()`);
  await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const timer=setInterval(()=>{if(photoLayer?.image&&photoLayer.key.startsWith('LFPG:')){clearInterval(timer);resolve(true)}else if(++n>40){clearInterval(timer);reject(new Error('Photo test IGN non chargée'))}},100)})`);
  const wideTaxi=await win.webContents.executeJavaScript(`(()=>{
    const canvas=document.getElementById('groundMini');
    const before=miniMapView.zoom;
    document.getElementById('latGroundZoomIn').click(); const zoom=miniMapView.zoom>before;
    document.getElementById('latGroundFollow').click();const follow=miniMapView.mode==='follow';
    document.getElementById('latGroundAirport').click();const airport=miniMapView.mode==='airport';
    const level=document.getElementById('kLvl').getBoundingClientRect();
    const clearance=document.querySelector('#radio .radio-clearance').getBoundingClientRect();
    return level.top>=clearance.top && level.bottom<=clearance.bottom && !canvas.hidden && canvas.closest('#latRadarHome')!==null && canvas.getBoundingClientRect().height>250 && zoom && follow && airport && document.getElementById('latTrafficCards').textContent.includes('LAT5486') && document.querySelectorAll('#latTrafficCards .lat-contact').length===4 && !!document.querySelector('.top .tabs');
  })()`);
  assert.ok(wideTaxi,'Carte de roulage centrale réelle (fixture locale)');
  console.log('Electron : carte de roulage centrale validée, capture en cours');
  const preview=await bounded(devtools.sendCommand('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,fromSurface:true,clip:{x:0,y:0,width:1672,height:941,scale:1}}),'Capture centre de contrôle');
  fs.writeFileSync('dist/preview-radio/centre-test97.png',Buffer.from(preview.data,'base64'));
  // Régression utilisateur : fenêtre native ~1278×833, plan SimBrief chargé,
  // simulateur éteint. Même centre à trois colonnes ; aucune fausse position.
  await bounded(viewport(1278,833),'Taille fenêtre utilisateur');
  await win.webContents.executeJavaScript(`(()=>{window.api.testPreflightPreview();document.getElementById('chat').querySelectorAll('.bub').forEach(e=>e.remove());document.getElementById('latTestBadge').textContent='DONNÉES DE TEST · PRÉVOL';})()`);
  await new Promise(resolve=>setTimeout(resolve,300));
  const preflight=await win.webContents.executeJavaScript(`(()=>{
    const e=id=>document.getElementById(id);
    return innerWidth===1278&&innerHeight===833&&document.body.classList.contains('lat-wide')
     && !e('latCentre').hidden&&!e('groundMini').hidden&&e('groundMini').closest('#latRadarHome')!==null
     && photoLayer?.image&&e('miniTaxiStatus').textContent.includes('MSFS non connecté')
     && e('latGroundFollow').disabled&&e('latTrafficCount').textContent==='En attente du simulateur'
     && !e('latTrafficCards').textContent.includes('STALE123')&&document.querySelector('.top .tabs')!==null
     && document.scrollingElement.scrollHeight<=innerHeight;
  })()`);
  assert.ok(preflight,'Même centre LAT à 1278×833, sans MSFS et sans fausse télémétrie');
  const actualSize=await bounded(devtools.sendCommand('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,fromSurface:true,clip:{x:0,y:0,width:1278,height:833,scale:1}}),'Capture taille réelle, prévol');
  fs.writeFileSync('dist/preview-radio/centre-test97-1278-prevol.png',Buffer.from(actualSize.data,'base64'));
  await win.webContents.executeJavaScript(`window.api.testCentrePreview();document.getElementById('latTestBadge').textContent='DONNÉES DE TEST · CONNECTÉ'`);
  await new Promise(resolve=>setTimeout(resolve,200));
  const connectedActual=await win.webContents.executeJavaScript(`!document.getElementById('groundMini').hidden && document.getElementById('groundMini').closest('#latRadarHome')!==null && document.getElementById('latTrafficCards').textContent.includes('LAT5486')`);
  assert.ok(connectedActual,'Même disposition à la taille de Ted avec le simulateur connecté');
  const liveSize=await bounded(devtools.sendCommand('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,fromSurface:true,clip:{x:0,y:0,width:1278,height:833,scale:1}}),'Capture taille réelle, roulage');
  fs.writeFileSync('dist/preview-radio/centre-test97-1278-roulage.png',Buffer.from(liveSize.data,'base64'));
  await win.webContents.executeJavaScript(`document.getElementById('radioBackdrop').hidden=false; document.getElementById('latTestBadge')?.remove(); window.api.testConnection(true)`);
  await viewport(768,550);
  const automatic = await win.webContents.executeJavaScript(`(() => {
    const e = id => document.getElementById(id);
    const test = (phase, gs, cart, onGround = true) => {
      window.api.testPhase(phase,gs,onGround);
      const canvas = e(cart?'groundMini':'ndMini');
      const box = canvas.getBoundingClientRect();
      return !e('radio').hidden && e('ndMini').hidden === cart && e('groundMini').hidden === !cart &&
        box.height >= 95 && box.bottom <= innerHeight && document.scrollingElement.scrollHeight <= innerHeight &&
        (!cart || canvas.getContext('2d').getImageData(Math.floor(canvas.width/2),Math.floor(canvas.height/2),1,1).data[3]>0);
    };
    return [test('push',4,false),test('taxi',12,true),test('holding',0,true),
      test('takeoff',8,true),test('takeoff',23,false),test('takeoff',20,false),
      test('takeoff',150,false,false),test('landed',85,false),test('parking',12,true),test('done',0,false)];
  })()`);
  assert.ok(automatic.every(Boolean),JSON.stringify(automatic));
  const runwayInfo=await win.webContents.executeJavaScript(`(() => {
    window.api.testLiveRunway();
    document.querySelectorAll('.radio-tools summary')[2].click();
    const e=document.getElementById('liveRunwayInfo');
    const active=e.checkVisibility() && e.textContent.includes('23L estimée (ADS-B, 3 observations distinctes)') &&
      e.textContent.includes('Arrivée : aucune piste confirmée');
    window.api.testLiveRunway(true);
    const simbrief=e.textContent.includes('Arrivée : 34R (plan SimBrief)');
    window.api.testConnection(true);
    const inactive=e.hidden;
    document.querySelectorAll('.radio-tools summary')[2].click();
    return active && simbrief && inactive;
  })()`);
  assert.ok(runwayInfo,'Radio distingue la piste estimée d’une piste non confirmée');
  const onlyObserved=await win.webContents.executeJavaScript(`(async () => {
    const e=id=>document.getElementById(id);
    document.querySelector('[data-tab="reglages"]').click();
    document.querySelectorAll('.settings-tab')[2].click();
    if (e('sAirportTraffic') || e('sOthers') || e('sBooked')) return false;
    if (e('sLiveCruiseTraffic').checked || !e('sLiveCruiseTraffic').checkVisibility()) return false;
    if (e('sLiveToulouseNative').checked || !e('sLiveToulouseNative').checkVisibility()) return false;
    if(e('sFlyItalyKey').type!=='password'||e('sHistoryTraffic').checked||!e('sHistoryTraffic').checkVisibility())return false;
    e('sHistoryTraffic').click();e('sFlyItalyKey').value='fixture-only-key';
    e('sLiveCruiseTraffic').click();
    e('sLiveToulouseNative').click();
    e('save').click();
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const toulouse=e('sLiveToulouseNative').checked && !e('sLiveTerminalNative').checked && e('sHistoryTraffic').checked && e('sFlyItalyKey').value==='••••••••';
    document.querySelector('[data-tab="trafic"]').click();
    const active=toulouse && e('scheduleSummary').textContent.includes('Trafic live + historique observé') && e('scheduleSummary').textContent.includes('2026-12-14') && e('tTraffic').textContent.includes('Historique observé') && e('tTraffic').textContent.includes('AFR327') &&
      e('tTraffic').textContent.includes('CCA161') && e('tTraffic').textContent.includes('Observation ADS-B') &&
      !e('tTraffic').textContent.includes('ZQA');
    const cards=e('latTrafficCards').textContent;
    const cardSources=cards.includes('Historique observé') && cards.includes('AFR327') && !cards.includes('ZQA');
    window.api.testConnection(false);
    const disconnected=e('latTrafficCount').textContent==='En attente du simulateur' && !e('latTrafficCards').textContent.includes('AFR327');
    window.api.testConnection(true);
    return active && cardSources && disconnected;
  })()`);
  assert.ok(onlyObserved,'Seuls les modes ADS-B et les vols observés figurent dans les réglages et la liste');
  const adbDiagnostic=await win.webContents.executeJavaScript(`(async ()=>{
    const e=id=>document.getElementById(id);
    document.querySelector('[data-tab="reglages"]').click();
    document.querySelectorAll('.settings-tab')[2].click();
    if(e('sAeroDataBoxEnabled').checked||e('sAeroDataBoxKey').type!=='password'||!e('adbTest').disabled)return false;
    e('sAeroDataBoxEnabled').click();e('sAeroDataBoxKey').value='fixture-only-key';e('adbAirport').value='LFQQ';
    e('save').click();await new Promise(r=>requestAnimationFrame(r));
    if(e('sAeroDataBoxKey').value!=='••••••••'||e('adbTest').disabled)return false;
    e('adbTest').click();await new Promise(r=>requestAnimationFrame(r));
    const ok=e('adbStatus').textContent.includes('2 départs / 1 arrivées')&&e('adbStatus').textContent.includes('Aucune injection')&&e('adbPreview').textContent.includes('Indicatif absent')&&!e('adbPreview').hidden;
    document.querySelector('[data-tab="trafic"]').click();
    return ok&&!e('tTraffic').textContent.includes('XX123');
  })()`);
  assert.ok(adbDiagnostic,'AeroDataBox manuel : clé masquée, résultat horaire séparé du trafic injecté.');
  await win.webContents.executeJavaScript("document.querySelector('[data-tab=radio]').click()");
  // Nouveau cahier des charges : les trois pages utilisent le même fond et
  // aucun document ne défile, même lorsque la fenêtre devient plus compacte.
  for (const [width,height] of [[1440,900],[1280,720],[920,590]]) {
    await viewport(width,height);
    for(const tab of ['trafic','radar','reglages']){
      const result=await win.webContents.executeJavaScript(`new Promise(resolve => {
        document.querySelector('[data-tab="${tab}"]').click();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const image=document.getElementById('radioBackdrop');
          const body=document.scrollingElement;
          const page=document.getElementById('${tab}');
          const inView=id => {
            const e=document.getElementById(id);
            if(!e)return false;
            const r=e.getBoundingClientRect();
            return r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight+1;
          };
          const visible = '${tab}'==='trafic' ? ['ground','trafficPrev','trafficNext'].every(inView)
            : '${tab}'==='radar' ? inView('ndFull') : inView('save');
          resolve({
            backdrop:getComputedStyle(image).display!=='none',
            noDocumentScroll:body.scrollHeight<=innerHeight+1&&body.scrollWidth<=innerWidth+1&&scrollY===0,
            visible,
            pageVisible:!page.hidden
          });
        }));
      })`);
      assert.ok(result.backdrop&&result.noDocumentScroll&&result.visible&&result.pageVisible,
        'Onglet '+tab+' à '+width+'×'+height+': '+JSON.stringify(result));
    }
  }
  console.log('Electron : fond commun et navigation sans défilement sur Trafic, Radar et Réglages');
  console.log('Electron : Radio sans défilement à quatre tailles de fenêtre, avec historique et bandeau de mise à jour');
  console.log('Electron : fond commun à Radio et Radar, radar connecté, trafic masqué, déconnexion et carte de roulage OK');
  const runway = await win.webContents.executeJavaScript(`(async () => {
    document.querySelector('[data-tab="radio"]').click();
    window.api.testRunwayChoices();
    const section = document.getElementById('runwayChoices');
    section.closest('details').open = true;
    const select = document.getElementById('runwayDep');
    const before = [...select.options].map(o=>o.textContent);
    select.value = '05';
    select.dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,60));
    return {before, visible:!section.hidden, value:select.value,
      arrivalLocked:document.getElementById('runwayArr').disabled,
      status:document.getElementById('runwayChoiceResult').textContent};
  })()`);
  assert.equal(runway.before[0],'Auto · 23');
  assert.match(runway.before[2],/05.*12 kt de dos.*2 kt de travers/);
  assert.equal(runway.visible,true);
  assert.equal(runway.value,'05');
  assert.equal(runway.arrivalLocked,true);
  assert.match(runway.status,/Piste 05 sélectionnée/);
  console.log('Electron : choix de piste, vent et retour du contrôle validés');
  const traffic = await win.webContents.executeJavaScript(`(async () => {
    document.querySelector('[data-tab="trafic"]').click();
    window.api.testTrafficRelative();
    document.getElementById('mFollow').click();
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const canvas = document.getElementById('ground'), panel = document.getElementById('gTrafficSelection');
    const desc = document.getElementById('gTrafficSelectionText');
    const text = () => panel.hidden ? '' : desc.textContent;
    const [x,y] = mapPixel({lat:45.3,lon:-0.5},mapView);
    const rect = canvas.getBoundingClientRect();
    const onMap = x >= 0 && x < rect.width && y >= 0 && y < rect.height;
    canvas.setPointerCapture = () => {}; // capture indisponible pour les événements synthétiques
    const ptr = (type, dx=0, dy=0) => canvas.dispatchEvent(new PointerEvent(type,{
      pointerId:1,button:0,clientX:rect.left+x+dx,clientY:rect.top+y+dy,bubbles:true
    }));
    ptr('pointerdown'); ptr('pointerup');
    const clicked = text();
    window.api.testTrafficRelative('update');
    const updated = text();
    window.api.testTrafficRelative('gone');
    const cleared = panel.hidden;
    canvas.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    const noScheduleOnly = panel.hidden;
    window.api.testTrafficRelative();
    canvas.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
    const keyboard = text();
    window.api.testTrafficRelative('stale');
    return {onMap,clicked,updated,cleared,noScheduleOnly,keyboard,stale:panel.hidden};
  })()`);
  assert.ok(traffic.onMap,JSON.stringify(traffic));
  assert.match(traffic.clicked,/EJU61RU.*derrière à gauche.*28 NM.*\+1\s200 ft/);
  assert.match(traffic.updated,/\+1\s800 ft/);
  assert.ok(traffic.cleared && traffic.noScheduleOnly && traffic.stale);
  assert.equal(traffic.keyboard,traffic.clicked);
  console.log('Electron : contact visible sélectionnable, position relative vivante et disparition vérifiées');
  const diag=await win.webContents.executeJavaScript(`(() => {
    const e=id=>document.getElementById(id);
    window.api.testTrafficDiagnostic(true);
    e('openTrafficDiag').click();
    const open=e('trafficDiag').open;
    const all=e('trafficDiagRows').textContent;
    const summary=e('trafficDiagSummary').textContent;
    const escaped=e('trafficDiagRows').querySelector('img')===null;
    e('trafficDiagFilter').value='problem';
    e('trafficDiagFilter').dispatchEvent(new Event('change'));
    const issues=e('trafficDiagRows').textContent;
    window.api.testTrafficDiagnostic(false);
    const disconnected=e('trafficDiagSummary').textContent;
    e('trafficDiag').querySelector('button').click();
    return {open,all,summary,escaped,issues,disconnected};
  })()`);
  assert.equal(diag.open,true);
  assert.match(diag.all,/CCA161.*FL320.*Descente observée/);
  assert.match(diag.all,/EJU128.*position en attente/);
  assert.match(diag.issues,/AFR126.*Modèle absent/);
  assert.doesNotMatch(diag.issues,/CCA161|EJU128/);
  assert.match(diag.summary,/17,5 NM.*FSLTL non détectés/);
  assert.match(diag.disconnected,/MSFS non connecté/);
  assert.equal(diag.escaped,true);
  // Real engine fixture → actual renderer onTx → radio queue → bubbles.
  const generated=await require('./history-ifr-radio.js').run();
  await bounded(viewport(1278,833),'Vue clairance IA');
  const simulated=await bounded(win.webContents.executeJavaScript(`(async () => {
    document.querySelector('[data-tab="radio"]').click();
    document.getElementById('chat').replaceChildren();
    window.api.testAiClearancePreview(${JSON.stringify(generated)});
    for(let i=0;i<60;i++){
      const rows=Array.from(document.querySelectorAll('#chat .bub'));
      if(rows.length===3)return {labels:rows.map(r=>r.querySelector('.radio-tag').textContent),
        texts:rows.map(r=>r.querySelector('.radio-message').textContent),
        freq:document.getElementById('fMhz').textContent,own:document.getElementById('lastRadioInstruction').textContent};
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    throw Error('Séquence IA incomplète dans la radio réelle');
  })()`),'Réception radio IA');
  assert.deepEqual(simulated.labels,['Trafic · Pilote','Trafic · Contrôle','Trafic · Pilote']);
  assert.deepEqual(simulated.texts,generated.map(m=>m.text));
  assert.equal(simulated.freq,'121.965');
  assert.equal(simulated.own,'','la dernière clairance du joueur ne vient jamais du trafic');
  console.log('Electron : séquence IFR IA issue du contrôleur, radio Prévol réelle et collationnement vérifiés.');
  const aiShot=await bounded(devtools.sendCommand('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,fromSurface:true,clip:{x:0,y:0,width:1278,height:833,scale:1}}),'Capture clairance IA');
  fs.writeFileSync('dist/preview-radio/clairance-ia-test98-fixture.png',Buffer.from(aiShot.data,'base64'));
  app.exit(0);
}).catch(err=>{console.error(err); app.exit(1);});
