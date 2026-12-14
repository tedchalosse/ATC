'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../renderer/index.html'),'utf8');
const css=fs.readFileSync(path.join(__dirname,'../renderer/unified-layout.css'),'utf8');
const js=fs.readFileSync(path.join(__dirname,'../renderer/app.js'),'utf8');

assert.match(html,/href="unified-layout\.css"/,'la feuille commune doit être chargée');
for (const tab of ['radio','trafic','radar','reglages']) {
  assert.match(html,new RegExp('data-tab="'+tab+'"'),'onglet manquant : '+tab);
  assert.match(html,new RegExp('id="'+tab+'"'),'page manquante : '+tab);
}
assert.match(css,/body:has\(#radioBackdrop:not\(\[hidden\]\)\) > #radioBackdrop/,'photo de tour commune à tous les écrans');
assert.match(css,/body > main\s*\{/,'conteneur principal adaptable');
for (const name of ['#trafic','#radar','#reglages']) {
 assert.ok(css.includes(name),'onglet non stylé : '+name);
}
assert.match(css,/#trafic \.scroll\{[^}]*overflow:hidden/,'tableau de trafic sans scrollbar');
assert.match(css,/#radar #ndFull\{[^}]*flex:1/,'radar dimensionné selon la fenêtre');
assert.match(css,/#reglages \.grid>\.card\.settings-active/,'réglages accessibles par catégorie');
for (const id of ['trafficPrev','trafficNext','trafficPageInfo','trafficTable']) assert.match(html,new RegExp('id="'+id+'"'),'pagination absente');
assert.match(js,/function renderTrafficPage\(\)/);
assert.match(js,/trafficPageSize\(\)/);
assert.match(js,/function showSettingsCategory\(index\)/);
assert.match(js,/requestAnimationFrame\(\(\) => \{ drawGround\(\); renderTrafficPage\(\); \}\)/);
assert.match(html,/id="radioBackdrop"/);
assert.match(html,/id="sCopilot"/);
assert.match(html,/id="ndMini"/);
assert.match(html,/id="ndFull"/);
assert.match(html,/id="save"/);
assert.match(html,/id="mAirport"/);
console.log('Test ATC 0.1.0-test.19 : fond, mise en page, pagination et fonctions préservées OK');
