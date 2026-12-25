'use strict';
// Interface d'ATC : radio, trafic contrôlé, réglages.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hm = (t) => (t ? new Date(t).toISOString().slice(11, 16) : '--:--');
let S = null;
let formLoaded = false;
let lastSugg = '';
let lastRadioPlan = null;
const taxiMiniActive = TaxiMini.create();
let showTaxiMini = false;
let miniViewContext = null;
let ptt = { kind: 'key', code: 'Space', pad: -1, button: -1 };
bindMap();
window.api.radioBackground().then((url) => {
  if (!url) return;
  const photo = $('radioBackdrop');
  photo.addEventListener('load', () => { photo.hidden = false; }, { once: true });
  photo.src = url;
}).catch(() => { /* Le thème uni reste disponible. */ });

// ---------- onglets ----------
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.page').forEach((p) => { p.hidden = p.id !== b.dataset.tab; });
  if (b.dataset.tab === 'trafic') {
    requestAnimationFrame(() => { drawGround(); renderTrafficPage(); });
  }
  renderND();
}));
$('openTaxiMap').addEventListener('click', () => {
  document.querySelector('[data-tab="trafic"]').click();
  $('mAirport').click();
});
$('radarRadio').addEventListener('click', () => document.querySelector('[data-tab="radio"]').click());
const RADAR_RANGES=[5,10,20,40,80,160,200];
function adjustRadarZoom(selectId,delta) {
  const select=$(selectId);
  const position=RADAR_RANGES.indexOf(Number(select.value));
  const next=Math.max(0,Math.min(RADAR_RANGES.length-1,position-delta));
  select.value=String(RADAR_RANGES[next]);
  renderND();
}
$('miniZoomIn').addEventListener('click',()=>adjustRadarZoom('miniRange',1));
$('miniZoomOut').addEventListener('click',()=>adjustRadarZoom('miniRange',-1));
$('fullZoomIn').addEventListener('click',()=>adjustRadarZoom('ndRange',1));
$('fullZoomOut').addEventListener('click',()=>adjustRadarZoom('ndRange',-1));
$('miniRange').addEventListener('change',renderND);
$('ndRange').addEventListener('change',renderND);
$('miniRadarMode').addEventListener('change',renderND);
$('fullRadarMode').addEventListener('change',renderND);
// Le tableau de bord conserve les mêmes éléments et les mêmes flux de données.
const latHeader=document.querySelector('header.top');
const latNav=document.querySelector('nav.tabs');
const latSound=latNav.querySelector('.sound-strip');
const latHeaderPills=latHeader.querySelector('.pills');
const latAside = document.querySelector('#radio .side');
const latTools = latAside.querySelector('.radio-tools');
const latClearance = latAside.querySelector('.radio-clearance');
const latRadar = latAside.querySelector('.nd-card');
const latDetails = [...latTools.querySelectorAll('details')];
const latWideViewport = matchMedia('(min-width:1150px) and (min-height:700px)');
let latWide = null;
function applyLatLayout() {
  const wide = latWideViewport.matches;
  if (latWide === wide) return;
  latWide = wide;
  document.body.classList.toggle('lat-wide',wide);
  if(wide) {
    latHeader.insertBefore(latNav,latHeaderPills);
    latHeaderPills.append(latSound);
    if(miniMapView.mode!=='pan'){miniMapView.mode='airport'; miniMapView.auto=true;}
    $('latCentre').hidden = false;
    $('latRadarHome').append(latRadar);
    latDetails.forEach(detail => { detail.removeAttribute('name'); detail.open = true; });
    latTools.insertBefore(latClearance, latDetails[2]);
  } else {
    document.body.insertBefore(latNav,document.querySelector('main'));
    latNav.append(latSound);
    if(miniMapView.mode!=='pan'){miniMapView.mode='follow'; miniMapView.auto=true;}
    latAside.append(latClearance,latRadar);
    $('latCentre').hidden = true;
    latDetails.forEach(detail => { detail.open = false; detail.setAttribute('name','radio-tools'); });
  }
  updateMiniView(S);
}
function updateMiniView(s) {
  const planned=s?.atc?.plan?.origin;
  // No position or aircraft is fabricated: the preflight picture is the
  // planned airport, not a simulator observation.
  const staticPreview=!!(latWide&&s&&!s.sim.connected&&planned?.icao&&Number.isFinite(s.planApts?.dep?.lat??planned.lat)&&Number.isFinite(s.planApts?.dep?.lon??planned.lon));
  const next=!!(s&&taxiMiniActive(s.sim,s.atc?.phase))||staticPreview;
  const apt=next?nearbyAirport(s.sim.connected&&validPos(s.sim.user)?s.sim.user:null):null;
  const context=next?(staticPreview?'preview:':'live:')+(apt?.icao||planned?.icao||''):null;
  // Preserve a manual camera on all telemetry, photo and responsive redraws.
  // A genuinely different airport/flight context starts a fresh view.
  if(next&&context!==miniViewContext){
    miniMapView.mode=staticPreview||latWide?'airport':'follow';miniMapView.auto=true;
    miniMapView.lat=null;miniMapView.lon=null;
  }
  miniViewContext=context;
  showTaxiMini=next;
  for(const id of ['miniTaxiTitle','miniTaxiHint','groundMini','miniTaxiStatus'])$(id).hidden=!showTaxiMini;
  for(const id of ['miniRadarTitle','miniRadarControls','ndMini','ndMiniStatus'])$(id).hidden=showTaxiMini;
  $('latGroundControls').hidden=!showTaxiMini;
  $('latGroundFollow').disabled=staticPreview;
}
applyLatLayout();
latWideViewport.addEventListener('change',()=> { applyLatLayout(); requestAnimationFrame(renderND); });
for(const [id,factor] of [['latGroundZoomIn',1.5],['latGroundZoomOut',1/1.5]]) {
  $(id).addEventListener('click',()=> {if(!showTaxiMini)return;miniMapView.zoom=clampZoom(miniMapView.zoom*factor);miniMapView.auto=false;drawGround(true);});
}
for(const [id,mode] of [['latGroundAirport','airport'],['latGroundFollow','follow']]) {
  $(id).addEventListener('click',()=> {if(!showTaxiMini)return;miniMapView.mode=mode;miniMapView.auto=true;drawGround(true);});
}
$('latTrafficOpen').addEventListener('click',()=>document.querySelector('[data-tab="trafic"]').click());
window.addEventListener('resize', renderND);
window.addEventListener('resize', () => {
  if (!$('trafic').hidden) requestAnimationFrame(() => { renderTrafficPage(); drawGround(); });
});
document.addEventListener('pointerdown', () => Radio.unlock(), { once: true });

// Le radar pluie reste une couche indépendante, et non une météo simulée.
const weatherCache=new Map();
const weatherPending=new Set();
function refreshWeather(range){
  const u=S?.sim?.user;
  if(!S?.sim?.connected||!u||!Number.isFinite(u.lat)||!Number.isFinite(u.lon))return;
  const entry=weatherCache.get(range), now=Date.now();
  if(entry&&now-entry.at<4*60*1000 &&
     Math.abs(entry.lat-u.lat)<.07 && Math.abs(entry.lon-u.lon)<.07)return;
  if(weatherPending.size)return; // éviter plusieurs requêtes concurrentes
  weatherPending.add(range);
  window.api.weatherRadar(range).then(data=>{
    const item={payload:data,at:Date.now(),lat:u.lat,lon:u.lon,image:null,status:data?.status||'WX indisponible'};
    if(data?.ok && data.image){
      const img=new Image();
      img.onload=()=>{item.image=img;renderND();};
      img.onerror=()=>{item.status='WX : image illisible';item.payload={ok:false};renderND();};
      img.src=data.image;
    }
    weatherCache.set(range,item);renderND();
  }).catch(()=>{weatherCache.set(range,{payload:{ok:false},at:Date.now(),lat:u.lat,lon:u.lon,status:'WX : source indisponible'});renderND();})
    .finally(()=>weatherPending.delete(range));
}
function renderND() {
  const full=!$('radar').hidden;
  if (!full && $('radio').hidden) return;
  if (!full && showTaxiMini) { drawGround(true); return; }
  const range=Number($(full?'ndRange':'miniRange').value);
  const mode=$(full?'fullRadarMode':'miniRadarMode').value;
  const wxEnabled=mode!=='TRAFFIC';
  if(wxEnabled)refreshWeather(range);
  const entry=weatherCache.get(range);
  const wxStatus=!wxEnabled?'WX désactivée':!S?.sim?.connected?'WX : en attente de MSFS':
    !entry?'WX : chargement…':entry.payload?.ok
      ? 'RainViewer · radar au sol · '+Math.max(0,Math.round(Date.now()/60000-entry.payload.frameTime/60))+' min'
      : entry.status;
  $(full?'fullWxAge':'miniWxAge').textContent=wxStatus;
  const weather={enabled:wxEnabled,payload:entry?.payload,image:entry?.image,status:wxStatus};
  const canvas=$(full?'ndFull':'ndMini');
  const status=AvionicsND.draw(canvas,S,range,mode!=='WX',weather);
  const el=$(full?'ndFullStatus':'ndMiniStatus');
  if(el.textContent!==status){el.textContent=status;el.title=status;}
}

// Longues listes : pagination sans scrollbar, lignes ajustées à la place disponible.
let trafficPage = 0;
function trafficPageSize() {
  const panel = $('trafficTable');
  const h = panel.clientHeight || 180;
  return Math.max(2, Math.floor((h - 28) / 28));
}
let latTrafficKey = '';
function renderLatTraffic(s) {
  const observed = s.sim.connected ? (s.traffic.flights || []) : [];
  const cards = observed.slice(0,3).map(f=>({
    callsign:f.callsign || 'Indicatif non renseigné',
    type:f.typeName || f.type || 'Type non renseigné',
    source:f.source==='adsb-history'?'Historique observé':f.source==='adsb-ground'?'Sol ADS-B':f.source==='adsb-terminal'?'Approche ADS-B':'Observation ADS-B',
    status:f.status || 'État non renseigné'
  }));
  const plan=s.atc?.plan;
  if(s.sim.connected && plan)cards.unshift({callsign:plan.callsign || 'Votre avion',type:plan.aircraft || 'Type non renseigné',source:'Votre vol · SimBrief',status:plan.origin.icao+' → '+plan.dest.icao,own:true});
  const label = !s.sim.connected ? 'En attente du simulateur' : !s.traffic.enabled ? 'Trafic désactivé' : observed.length+' avion(s) observé(s)';
  $('latTrafficCount').textContent=label;
  const key=JSON.stringify([label,cards]);
  if(key===latTrafficKey)return;
  latTrafficKey=key;
  $('latTrafficCards').innerHTML=cards.length ? cards.map(f=>'<article class="lat-contact'+(f.own?' lat-own-contact':'')+'"><b>'+esc(f.callsign)+'</b><span>'+esc(f.type)+'</span><small>'+esc(f.source)+' · '+esc(f.status)+'</small></article>').join(''):'<p class="small lat-traffic-empty">'+esc(label)+'</p>';
}
function renderTrafficPage() {
  if (!S || !S.traffic) return;
  const flights = S.traffic.flights || [];
  const pageSize = trafficPageSize();
  const totalPages = Math.max(1, Math.ceil(flights.length / pageSize));
  trafficPage = Math.max(0, Math.min(trafficPage, totalPages - 1));
  const page = flights.slice(trafficPage * pageSize, (trafficPage + 1) * pageSize);
  $('tTraffic').innerHTML = page.length
    ? page.map((f) => `<tr><td class="cs">${esc(f.callsign)}</td><td>${f.source==='adsb-history' ? esc(f.to) + ' · Historique observé' : f.source==='adsb-ground' ? esc(f.to) + ' · Sol ADS-B' : f.source==='adsb-terminal' ? esc(f.to) + ' · Approche ADS-B' : 'Observation ADS-B'}</td><td>—</td><td>—</td><td>${esc(f.typeName || f.type || '…')}</td><td><span class="s-${esc(f.kind)}">${esc(f.status)}</span></td></tr>`).join('')
    : `<tr class="empty"><td colspan="6">${S.traffic.enabled ? 'Aucun vol pour le moment.' : 'Trafic désactivé (Réglages).'}</td></tr>`;
  $('trafficPageInfo').textContent = 'Page ' + (trafficPage + 1) + ' / ' + totalPages + ' · ' + flights.length + ' vols';
  $('trafficPrev').disabled = trafficPage <= 0;
  $('trafficNext').disabled = trafficPage >= totalPages - 1;
}
$('trafficPrev').addEventListener('click', () => { trafficPage--; renderTrafficPage(); });
$('trafficNext').addEventListener('click', () => { trafficPage++; renderTrafficPage(); });

const DIAG_STATES={
  detected:'Repéré, pas encore injecté', missing_model:'Modèle absent',
  refused:'Refusé par le simulateur', awaiting_telemetry:'Créé, position en attente',
  confirmed:'Position confirmée', no_telemetry:'Créé, aucune position reçue',
  stale:'Position trop ancienne', removed:'Retiré'
};
const DIAG_PROBLEM=new Set(['missing_model','refused','no_telemetry','stale']);
const DIAG_PENDING=new Set(['detected','awaiting_telemetry']);
const DIAG_SOURCES={
  'adsb':'ADS-B', 'adsb-cruise':'ADS-B croisière', 'adsb-terminal':'ADS-B approche','adsb-ground':'ADS-B sol','adsb-history':'Historique observé'
};
let trafficDiagKey='';
function historyLabel(h){
  const labels={'key-required':'clé gratuite à configurer','key-refused':'clé refusée ou accès indisponible','rate-limited':'quota atteint',cooldown:'nouvelle lecture en attente',unavailable:'source indisponible',off:'en attente de l’aéroport',outbound:'suivi des décollages historiques en montée',ok:'source reçue'};
  const st=h.stats,mode=h.mode==='sim'?'Heure MSFS':h.mode==='density'?'Densité renforcée':'Heure réelle';
  const states={context:'contexte indisponible',player:'attend phase / position joueur compatible',scene:'scène non prête',reference:'aucun vol compatible proche de l’heure',waiting:'attend disponibilité piste / modèle',cap:'capacité occupée',active:'en cours','arrival-priority':'priorité arrivée','departure-queue':'reprise du départ',outbound:'montée conservée',parked:'poste confirmé'};
  const d=st?.nativeDemand;
  const ats=st?.nativeStatus&&st.nativeStatus!=='off'?' · ATS : '+(states[st.nativeStatus]||'en attente')+(d?' · '+d.departures+' départ(s) / '+d.arrivals+' arrivée(s) observés éligibles à l’heure (hors modèles et séparation)':'')+(Number.isInteger(st.nativeReserve)?' · '+st.nativeAvailable+' place(s) ATS libre(s) · réserve '+st.nativeReserve+' · '+st.staticCount+' statique(s)':'')+(d?.policy==='preserve-departure'?' · capacité ATS occupée : départ conservé, arrivée non injectée':'')+(st.nativeQueued?' · départ en attente : '+st.nativeQueued:'')+(st.nativeOutbound?' · '+st.nativeOutbound+' en montée conservé(s)':''):'';
  return mode+' · '+(labels[h.status]||'en attente')+(h.date?' · référence '+h.date:'')+(st?' '+st.clockUTC:'')+' · '+h.eligible+' vol(s) éligible(s), '+h.confirmed+' position(s) historique(s) simulée(s)'+(st?' · '+st.departures+' départs / '+st.arrivals+' arrivées reçus · '+(st.mode==='density'?st.near+' proches de l’heure, '+(st.extended+st.day)+' en renfort':st.paired+' rotations arrivée/départ, '+(h.eligible-st.paired)+' estimations limitées')+' · '+st.stands+' postes scène / plafond '+st.cap+(Number.isInteger(st.moving)?' · '+st.moving+' mouvement(s) confirmé(s), '+st.held+' arrêt(s) hors piste':'')+ats:'');
}
function renderTrafficDiagnostic() {
  const d=S?.traffic?.diagnostics, dialog=$('trafficDiag');
  if(!dialog.open)return;
  const filter=$('trafficDiagFilter').value;
  const tInfo=S?.traffic;
  const fingerprint=JSON.stringify([d,filter,tInfo?.cruise,tInfo?.terminal,tInfo?.ground,tInfo?.history,tInfo?.sourceSnapshot,tInfo?.capacity,S?.atc?.plan?.callsign]);
  if(fingerprint===trafficDiagKey)return;
  trafficDiagKey=fingerprint;
  const t=d?.totals;
  const headline=!d?.connected?'MSFS non connecté.':!d.enabled?'Création du trafic désactivée.':
    (t?.confirmed||0)+' position(s) confirmée(s) · '+(t?.pending||0)+' en attente · '+(t?.problem||0)+' problème(s) récent(s).';
  const nearest=d?.nearestNm==null?'':' Le plus proche : '+d.nearestNm.toLocaleString('fr-FR')+' NM.';
  $('trafficDiagSummary').textContent=headline+nearest+(d?.connected&&!d.models?' Modèles FSLTL non détectés.':'');
  if (d?.connected && d?.enabled) {
    const hint=[];
    const budget=tInfo?.capacity;
    if(budget)hint.push('Objets MSFS '+(budget.ground+budget.terminal+budget.cruise+budget.history)+'/'+budget.max+' · densité '+budget.density+' % · sol '+budget.ground+', approche '+budget.terminal+', croisière '+budget.cruise+', historique '+budget.history+' (objets demandés/attribués, distincts des positions confirmées)');
    const reasonLabels={vectorData:'mesure ADS-B incomplète',vectorAge:'mesure terminal >5 s',vectorSpeed:'vitesse terminal hors 145–215 kt',vectorAlt:'altitude terminal hors enveloppe',vectorVertical:'variation verticale incompatible',vectorType:'type avion inconnu',vectorIdentity:'identité déjà suivie ou ambiguë',vectorPair:'attend deux mesures cohérentes',vectorRunway:'zone piste protégée',vectorSeparation:'séparation terminal',vectorModel:'modèle exact absent',vectorRefused:'création terminal refusée',existing:'déjà suivis',cap:'plafond (non examinés)',perPass:'limite par lecture (non examinés)',context:'contexte changé',age:'écho trop ancien',identity:'identité déjà réservée',player:'distance de sécurité joueur',traffic:'distance/autre trafic',cooldown:'nouvel essai différé',model:'modèle absent',refused:'création refusée',incompatible:'axe/altitude/vitesse incompatibles',termData:'mesure position/cap incomplète',termIdentity:'indicatif non compatible',termDuplicate:'identité ADS-B ambiguë ou dupliquée',termAge:'mesure trop ancienne',termSpeed:'vitesse finale incompatible',termAlt:'altitude finale incompatible',termVertical:'descente finale non établie',termRange:'hors plage finale 10,5–25 NM',termHeading:'cap non aligné',termAxis:'hors axe final',termSlope:'pente finale incompatible',ambiguous:'piste ambiguë',rayon:'hors rayon',radius:'hors rayon',standSize:'poste trop petit/absent',standFree:'aucun poste libre compatible',excluded:'identité déjà suivie ou réservée',protected:'départ natif protégé',identite:'indicatif non compatible',position:'position/cap incomplet',niveauVitesse:'niveau/vitesse',ancien:'ancien',vertical:'montée/descente',niveauRelatif:'écart de niveau',separation:'séparation'};
    const counts=(o,skip=[])=>Object.entries(o||{}).filter(([k,n])=>!skip.includes(k)&&Number.isFinite(n)&&n>0).map(([k,n])=>n+' '+(reasonLabels[k]||k)).join(', ');
    const admission=(s)=>s?.admission?' · '+(s.admission.created||0)+' créé(s) lors de la lecture/du passage'+(counts(s.admission,['created','seen','candidates'])?' · '+counts(s.admission,['created','seen','candidates']):''):'';
    const modes=[
      [tInfo?.cruise,'ADS-B en vol','attend le vol au-dessus de 9 000 ft et l’heure réelle'],
      [tInfo?.terminal,'ADS-B approche','attend un aéroport du plan et l’heure réelle'],
      [tInfo?.ground,'ADS-B sol'+(tInfo?.ground?.icao?' '+tInfo.ground.icao:''),'attend le sol à l’aéroport et l’heure réelle']
    ];
    for(const [mode,label,waiting] of modes)if(mode?.enabled) {
      const status={waiting,off:waiting,search:'recherche en cours',cooldown:'nouvelle lecture en attente',
        cap:'plafond atteint',clock:'heure MSFS trop différente de l’heure réelle',telemetry:'position MSFS non disponible', 'no-match':'aucun contact compatible','rate-limited':'quota atteint',rate_limited:'quota atteint',unavailable:'source indisponible','map-missing':'plan de roulage MSFS indisponible',ok:'source ADS-B reçue'};
      const detail=mode.sample&&(mode===tInfo?.terminal||mode===tInfo?.cruise)?' · '+mode.sample.received+' échos reçus, '+mode.sample.eligible+' compatibles, '+(mode===tInfo?.terminal?Math.max(0,mode.confirmed-(mode.vectorConfirmed||0)):mode.confirmed)+' position(s) confirmée(s)'+(Number.isInteger(mode.sample.capacity)?' / plafond '+mode.sample.capacity:'')+(Number.isInteger(mode.sample.reconciled)?', '+mode.sample.reconciled+' recoupé(s)':'')+(counts(mode.sample.rejected)?' · filtre : '+counts(mode.sample.rejected):'')+admission(mode.sample):'';
      hint.push(label+' : '+(status[mode.status]||'en attente')+detail);
      if(mode===tInfo?.terminal){const live=(mode.radarObservations||[]).length, s=mode.sample;
        hint.push('Terminal : '+live+' observé(s) sur radar, non injecté(s) · symbole turquoise ADS-B seul, dernière position mesurée, retrait après 18 s'+(s&&Number.isInteger(s.radarReceived)&&Number.isFinite(s.observedAt)?' · '+s.radarReceived+' mesure(s) au dernier relevé '+new Date(s.observedAt).toISOString().slice(11,19)+'Z':'')+' · STAR/vecteurs non reconstruits sans preuve');
        const v=mode.vectorStats;if(mode.burst?.active||v)hint.push('Terminal 3D : '+(mode.vectorConfirmed||0)+' mouvement(s) MSFS confirmé(s)'+(v?' · '+v.measured+' mesure(s) fraîches, '+v.paired+' paires cohérentes, '+v.eligible+' trajectoire(s) admissible(s), '+v.created+' création(s)'+(counts(v.rejected)?' · '+counts(v.rejected):''):'')+' · segment court vérifié, aucune piste/trajectoire inventée');}
    }
    const sample=tInfo?.ground?.sample;
    if(tInfo?.ground?.enabled&&sample){
      const labels={position:'position',identite:'indicatif/type',vitesse:'vitesse',ancien:'ancien',precision:'précision',cap:'cap',piste:'sur piste',scene:'hors poste/voie'};
      const reasons=Object.entries(sample.rejected||{}).map(([k,n])=>n+' '+(labels[k]||k)).join(', ');
      hint.push('Sol '+(sample.airport||'')+' ('+(sample.provider||'adsb.lol')+') : '+sample.received+' échos reçus, '+sample.usable+' exploitables, '+sample.eligible+' compatibles'+(Number.isFinite(sample.parked)?', '+sample.parked+' au poste et plafond '+sample.capacity:'')+(sample.headingScene?', '+sample.headingScene+' caps issus des postes MSFS':'')+(reasons?' (écartés : '+reasons+')':'')+(Number.isInteger(sample.sceneStands)?' · scène : '+sample.sceneStands+' postes, '+sample.scenePaths+' voies':'')+(Number.isInteger(sample.units)?' · '+sample.units+' objet(s), '+tInfo.ground.confirmed+' position(s) confirmée(s)':'')+admission(sample));
    }
    const q=tInfo?.sourceSnapshot;
    if(q&&(tInfo?.ground?.enabled||tInfo?.terminal?.enabled||tInfo?.cruise?.enabled)){
      hint.push('Source publique ADS-B : '+q.used+'/'+q.limit+' requêtes ('+(q.persistentBudget?'budget local journalier conservé entre redémarrages':'budget local, session du jour UTC')+')'+(q.budgetWritable===false?' · compteur indisponible, aucune nouvelle requête':'')+(q.limited?' · quota/délai fournisseur atteint':'')+
        (q.sharedAirport?' · lecture commune '+q.sharedAirport+' : '+q.sharedRequests+' requêtes, '+q.sharedReuses+' lectures réutilisées (même horodatage)'+(Number.isFinite(q.lastSharedAt)?' · dernier relevé '+new Date(q.lastSharedAt).toISOString().slice(11,19)+'Z':'')+(q.sharedPaused?' · retour temporaire aux lectures séparées':''):''));
    }
    const departures=q?.departures;
    if(departures?.airport&&Number.isFinite(departures.frameAt)){
      hint.push('Départs ADS-B '+departures.airport+' (observations seules, aucun avion créé par ce suivi) : '+
        departures.transitions+' transition(s) réelle(s) sol → montée depuis activation locale, '+departures.active+' suivi(s) frais · '+(departures.coverageFresh?'dernier relevé : '+departures.ground+' au sol, '+departures.lowAir+' bas en vol (pas tous des départs)':'relevé ancien, couverture actuelle inconnue'));
      for(const row of departures.rows||[])hint.push(row.callsign+' '+row.type+' · '+(row.runway?'axe piste compatible '+row.runway:'piste non confirmée')+
        ' · '+row.alt+' ft géom. · '+row.points+' points observés · '+(row.status==='observed'?'suivi ADS-B':'suivi interrompu, dernier écho')+
        ' '+new Date(row.lastAt).toISOString().slice(11,19)+'Z · '+(row.msfsConfirmed?'position MSFS live recoupée':'ADS-B seulement, aucune position MSFS recoupée'));
    }
    const h=tInfo?.history;
    if(h?.enabled){hint.push('Historique FlyItalyADSB : '+(h.icao||'aéroport du plan')+' · '+historyLabel(h));const hs=h.stats;if(hs?.staticAdmission)hint.push('Parking historique : '+hs.staticAdmission.candidates+' candidat(s), '+hs.stands+' postes scène compatibles, '+hs.staticCount+' statique(s) / plafond '+hs.staticAdmissionCap+' · '+(hs.nativeProtectedDepartures||0)+' départ(s) natifs protégés'+admission({admission:hs.staticAdmission}));}
    $('trafficDiagMode').textContent=hint.join(' · ') || (S?.atc?.plan?'Modes ADS-B désactivés. Aucun trafic de remplacement.':
      'Charge un plan SimBrief pour activer les modes de trafic réel.');
  } else $('trafficDiagMode').textContent='';
  const list=(d?.rows||[]).filter(x=>filter==='all'||filter==='confirmed'&&x.status===filter||
    filter==='problem'&&DIAG_PROBLEM.has(x.status)||filter==='pending'&&DIAG_PENDING.has(x.status));
  $('trafficDiagRows').innerHTML=list.length?list.map(x=>{
    const distance=x.distanceNm==null?'—':x.distanceNm.toLocaleString('fr-FR')+' NM';
    const vertical=x.verticalReason
      ? '<div class="small">'+esc(x.targetFl!=null?'FL'+x.targetFl+' : ':'')+esc(x.verticalReason)+'</div>'
      : '';
    return `<tr><td class="cs">${esc(x.callsign)}<div class="small">${esc(DIAG_SOURCES[x.source]||x.source)}</div></td><td>${esc(DIAG_STATES[x.status]||x.status)}</td><td>${esc(distance)}</td><td>${esc(x.reason||'—')}${vertical}</td></tr>`;
  }).join(''):'<tr class="empty"><td colspan="4">Aucun avion dans cette catégorie.</td></tr>';
}
$('openTrafficDiag').addEventListener('click',()=>{
  const dialog=$('trafficDiag');
  if(!dialog.open)dialog.showModal();
  trafficDiagKey='';
  renderTrafficDiagnostic();
});
$('trafficDiagFilter').addEventListener('change',renderTrafficDiagnostic);

// Mode expérimental, action explicite et temporaire. Pas d'activation implicite.
const burstReasons={off:'inactif',stopped:'arrêté',context:'attend le terminal du vol en heure réelle',expired:'20 min écoulées',reserve:'réserve quota protégée',limited:'quota/délai fournisseur atteint',failure:'source indisponible',budget:'compteur local indisponible, aucune nouvelle requête',day:'nouveau jour UTC'};
let burstAction=false,burstMessage='';
function renderBurst(){
 const b=S?.traffic?.terminal?.burst,button=$('terminalBurstToggle'),status=$('terminalBurstStatus');
 const enabled=!!(S?.traffic?.terminal?.enabled&&b);
 button.hidden=!enabled;status.hidden=!enabled;
 if(!enabled)return;
 const active=b.active===true;
 button.textContent=active?'Arrêter le suivi terminal 3D':'Suivi terminal 3D · 20 min';
 button.disabled=burstAction||(!active&&(!b.available||b.limited||b.remainingBudget<=0));
 const left=active?Math.max(0,Math.ceil((b.expires-Date.now())/60000)):0;
 status.textContent=active?'Suivi '+b.icao+' · '+left+' min · '+b.requests+'/'+b.maxRequests+' lectures · '+(S.traffic.terminal.vectorConfirmed||0)+' mouvement(s) 3D confirmé(s) · arrêt sur absence de mesure':
   'Suivi terminal renforcé '+(burstReasons[b.reason]||'inactif')+' · 1 lecture/15 s, jusqu’à 80 requêtes/20 min · réserve de 100 requêtes conservée'+(burstMessage?' · '+burstMessage:'');
}
$('terminalBurstToggle').addEventListener('click',async e=>{
 if(!e.isTrusted||burstAction||!window.api.terminalBurst)return;
 const activate=S?.traffic?.terminal?.burst?.active!==true;
 burstAction=true;burstMessage='';renderBurst();
 try{const r=await window.api.terminalBurst(activate);if(!r?.ok)burstMessage=burstReasons[r?.reason]||'activation refusée';}
 catch{burstMessage='commande indisponible';}
 finally{burstAction=false;renderBurst();}
});

// Chaque catégorie de réglages garde ses contrôles et tient dans le panneau.
function showSettingsCategory(index) {
  const cards = [...document.querySelectorAll('#reglages .grid > .card')];
  index = Math.max(0, Math.min(index, cards.length - 1));
  cards.forEach((card, i) => { card.classList.toggle('settings-active', i === index); });
  document.querySelectorAll('.settings-tab').forEach((btn, i) => {
    btn.classList.toggle('on', i === index);
    btn.setAttribute('aria-pressed', String(i === index));
  });
}
document.querySelectorAll('.settings-tab').forEach((b, i) => b.addEventListener('click', () => showSettingsCategory(i)));
showSettingsCategory(0);

// ---------- radio ----------
function bubble(m) {
  $('chatEmpty') && $('chatEmpty').remove();
  const d = document.createElement('div');
  const cls = m.kind === 'me' ? 'me' : m.kind === 'atc' ? 'tome' : 'other';
  const who = m.kind === 'me' ? `${m.byCopilot ? 'Copilote' : 'Vous'} → ${m.station}` : m.kind === 'atc' ? `${m.station} → vous` : m.kind === 'atc-ai' ? `${m.station} → ${m.to}` : `${m.from} → ${m.station}`;
  // Presentation only: keep message chronology, attribution and audio exactly as received.
  const role = m.kind === 'atc' || m.kind === 'atc-ai' ? 'controller' : m.kind === 'me' || m.kind === 'ai' ? 'pilot' : 'radio';
  const label = m.kind === 'atc' ? 'Contrôle' : m.kind === 'me' ? (m.byCopilot ? 'Copilote' : 'Pilote') :
    m.kind === 'atc-ai' ? 'Trafic · Contrôle' : m.kind === 'ai' ? 'Trafic · Pilote' : 'Radio';
  d.className = 'bub ' + cls;
  d.dataset.role = role;
  d.innerHTML = `<div class="who"><span class="radio-tag">${esc(label)}</span><span class="radio-route">${esc(who)} · ${hm(m.at)}</span></div><div class="radio-message">${esc(m.text)}</div>`;
  const chat = $('chat');
  const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 60;
  chat.appendChild(d);
  if (m.kind === 'atc') {
    $('lastRadioInstruction').textContent = m.text;
    $('lastRadioInstruction').hidden = !m.text;
  }
  while (chat.children.length > 120) chat.removeChild(chat.firstChild);
  if (atBottom || m.kind === 'me' || m.kind === 'atc') chat.scrollTop = chat.scrollHeight;
  return d;
}
window.api.onTx(({ msg, audio, clearanceId }) => {
  // la bulle apparaît quand le message commence à passer (on l'inscrit avant de lancer la lecture)
  const slot = { msg, el: null };

  Radio.play({ slot, audio, kind: msg.kind, from: msg.from, done: (result) => {
    slot.el?.classList.remove('playing');
    if (clearanceId) window.api.clearanceAudioEnd(clearanceId, slot.el ? result : 'failed');
  } });
});
Radio.onStart(item => {
  const p = item.slot;
  if (!p) return;
  p.el = bubble(p.msg);
  p.el.classList.add('playing');
});

async function say(text, intent, byVoice, scope) {
  const t = String(text || '').trim();
  if (!t) return;
  const r = await window.api.say(t, intent, byVoice, scope);
  if (r && r.error) pttMessage(r.error);
}
$('sendForm').addEventListener('submit', (e) => { e.preventDefault(); say($('msg').value); $('msg').value = ''; });

// ---------- bouton « Parler » ----------
// The same press owns its capture. Early release/cancel closes a late stream;
// failed recognition never calls the ATC engine.
let recording=false,pttBusy=false,pttSession=null,detectingMics=false;
const pttErrors={
 permission:'Accès au microphone refusé. Autorisez le micro dans Windows (Confidentialité et sécurité → Microphone).',
 missing:'Microphone sélectionné indisponible. Choisissez un autre micro dans Réglages → Voix, puis Enregistrer.',
 busy:'Microphone inaccessible ou occupé. Vérifiez le périphérique et réessayez.',
 unavailable:'Microphone indisponible. Vérifiez sa connexion et les autorisations Windows.',
 'not-ready':'Le bouton a été relâché avant l’ouverture du micro. Maintenez jusqu’à « Micro prêt », puis parlez.',
 short:'Message trop court : maintenez le bouton pendant que vous parlez.',
 silent:'Aucun signal audio exploitable. Vérifiez le micro sélectionné, sa sourdine et son niveau dans Windows.',
 limit:'Message trop long (30 secondes maximum). Aucun message transmis ; recommencez avec un message plus court.'
};
const languageLabel=locale=>locale==='fr-FR'?'Français (fr-FR)':locale==='en-US'?'Anglais (en-US)':'Langue en attente';
function pttMessage(text){$('pttHint').textContent=text;$('radarPttHint').textContent=text;}
function pttLevel(level){
 const peak=Number.isFinite(level?.peak)?level.peak:0,ratio=peak>0?Math.max(0,Math.min(1,(20*Math.log10(peak)+60)/60)):0;
 for(const id of ['pttMeter','radarPttMeter'])$(id).value=ratio;
 if(recording&&Number.isFinite(level?.duration))for(const id of ['pttCaptureStats','radarPttCaptureStats'])$(id).textContent='Capture : '+level.duration.toFixed(1)+' s';
}
function pttStats(q){
 let value='Aucune capture';
 if(q&&Number.isFinite(q.duration)&&Number.isFinite(q.peak)){
  const level=q.quality==='silent'?'signal nul ou très faible':q.quality==='low'?'niveau faible':q.quality==='clipped'?'signal saturé':q.quality==='short'?'capture trop courte':'signal détecté';
  value=q.duration.toFixed(1)+' s · '+level;
 }
 for(const id of ['pttCaptureStats','radarPttCaptureStats'])$(id).textContent=value;
}
function renderPttLanguage(s){
 const c=s?.voice?.recognition;
 const label=c?languageLabel(c.locale)+' · '+(c.station||'Aucun poste établi'):'Langue en attente';
 for(const id of ['pttLanguage','radarPttLanguage','sRecognitionLanguage'])$(id).textContent=label;
}
function showPtt(state){
 const active=state==='opening'||state==='ready';
 for(const id of ['ptt','radarPtt']){
  const b=$(id);b.classList.toggle('rec',active);b.setAttribute('aria-pressed',String(active));b.setAttribute('aria-busy',String(state==='transcribing'));
  const label=state==='opening'?'Ouverture micro…':state==='ready'?'Micro prêt · parlez':state==='transcribing'?'Transcription…':'Parler';
  const span=b.querySelector('.lat-ptt-label');
  if(span){span.replaceChildren(document.createTextNode(label));const small=document.createElement('small');small.textContent=state==='ready'?'Relâchez pour transmettre':state==='opening'?'Gardez le bouton appuyé':'Appui maintenu · PTT';span.append(small);}
  else b.textContent=label;
 }
}
function releaseSession(x){
 if(pttSession!==x)return;
 recording=false;pttBusy=false;pttSession=null;showPtt('idle');pttLevel(null);Radio.releasePtt();
}
function cancelPtt(owner,diagnostic='Appui interrompu. Aucun message transmis.'){
 const x=pttSession;if(!x||!recording||owner!=null&&x.owner!==owner)return;
 recording=false;Radio.cancelRec();pttStats(null);pttMessage(diagnostic);releaseSession(x);
}
async function pttDown(owner='manual'){
 if(recording||pttBusy||detectingMics)return;
 const c=S?.voice?.recognition;
 if(!c?.hasFlight){pttMessage('Chargez un plan SimBrief avant de parler au contrôle.');return;}
 if(!S?.voice?.ready){pttMessage('Configurez votre clé Azure dans Réglages → Voix.');return;}
 const x={owner,scope:c.scope,locale:c.locale};pttSession=x;recording=true;pttBusy=true;showPtt('opening');pttLevel(null);pttStats(null);
 pttMessage('Ouverture du micro. Gardez le bouton appuyé…');Radio.beginPtt();
 let opened;try{opened=await Radio.startRec(S.settings.microphoneId||'',level=>{if(pttSession===x&&recording)pttLevel(level);},()=>cancelPtt(owner,pttErrors.limit));}catch(_){opened={ok:false,code:'unavailable'};}
 if(pttSession!==x||!recording)return;
 if(!opened?.ok){Radio.cancelRec();pttMessage(pttErrors[opened?.code]||pttErrors.unavailable);releaseSession(x);return;}
 showPtt('ready');pttMessage('Micro prêt. Parlez en '+(x.locale==='fr-FR'?'français':'anglais')+', puis relâchez le bouton.');
}
function recognitionHint(r,q,locale){
 const l=languageLabel(r?.language||locale),low=q?.quality==='low'?' Niveau micro faible : augmentez le gain ou rapprochez le micro.':q?.quality==='clipped'?' Signal saturé : réduisez le gain du micro.':'';
 switch(r?.status){
 case 'no-match':return 'Azure a détecté de la parole mais n’a pas reconnu les mots. Langue attendue : '+l+'. Vérifiez Réglages → Contrôle.'+low;
 case 'initial-silence':return 'Azure n’a pas détecté de parole. Attendez « Micro prêt », puis parlez avant de relâcher.'+low;
 case 'noise':return 'Azure a détecté du bruit mais pas de parole exploitable. Vérifiez le micro.'+low;
 case 'key-missing':return 'Configurez votre clé Azure dans Réglages → Voix.';
 case 'key-refused':return 'Clé ou région Azure refusée. Vérifiez Réglages → Voix.';
 case 'quota':return 'Quota Azure atteint. Réessayez plus tard.';
 case 'network':return 'Connexion Azure indisponible ou délai dépassé. Aucun message transmis.';
 case 'http-error':case 'invalid-response':case 'service-error':return 'Reconnaissance Azure indisponible. Aucun message transmis.';
 case 'scope-changed':return 'Le poste ou la langue a changé. Aucun message transmis ; recommencez.';
 case 'invalid-audio':return 'Format ou durée de capture audio invalide. Aucun message transmis.';
 default:return 'Reconnaissance non confirmée. Aucun message transmis.'+low;
 }
}
async function pttUp(owner=null){
 const x=pttSession;if(!x||!recording||owner!=null&&x.owner!==owner)return;
 recording=false;
 try{
  const result=Radio.stopRec();Radio.endPttCapture();pttLevel(null);pttStats(result?.stats);
  if(!result?.ok){pttMessage(pttErrors[result?.code]||pttErrors.unavailable);return;}
  if(S?.voice?.recognition?.scope!==x.scope){pttMessage(recognitionHint({status:'scope-changed'},result.stats,x.locale));return;}
  showPtt('transcribing');pttMessage('Transcription '+languageLabel(x.locale)+'…');
  const r=await window.api.listen(result.wav,x.scope);
  if(pttSession!==x)return;
  if(r?.status!=='success'||!r.text||r.scope!==x.scope||S?.voice?.recognition?.scope!==x.scope){
   pttMessage(recognitionHint(r?.status==='success'?{status:'scope-changed'}:r,result.stats,x.locale));return;
  }
  pttMessage('');await say(r.text,null,true,x.scope);
 }catch(_){pttMessage('Reconnaissance indisponible. Aucun message confirmé.');}
 finally{releaseSession(x);}
}
for(const id of ['ptt','radarPtt']){
 const b=$(id);
 b.addEventListener('pointerdown',e=>{if(e.button!==0)return;e.preventDefault();try{b.setPointerCapture(e.pointerId);}catch(_){}void pttDown('pointer:'+id+':'+e.pointerId);});
 b.addEventListener('pointerup',e=>void pttUp('pointer:'+id+':'+e.pointerId));
 b.addEventListener('pointercancel',e=>cancelPtt('pointer:'+id+':'+e.pointerId));
 b.addEventListener('lostpointercapture',e=>cancelPtt('pointer:'+id+':'+e.pointerId));
}
const typing=()=>{const a=document.activeElement;return a&&['INPUT','SELECT','TEXTAREA'].includes(a.tagName);};
let learning=false;
document.addEventListener('keydown',e=>{
 if(learning){e.preventDefault();learnDone({kind:'key',code:e.code,pad:-1,button:-1});return;}
 if(ptt.kind==='key'&&e.code===ptt.code&&!typing()&&!e.repeat){e.preventDefault();void pttDown('key:'+e.code);}
});
document.addEventListener('keyup',e=>{if(pttSession?.owner==='key:'+e.code){e.preventDefault();void pttUp('key:'+e.code);}});
window.addEventListener('blur',()=>cancelPtt(null));
window.addEventListener('pagehide',()=>cancelPtt(null));
window.addEventListener('gamepaddisconnected',e=>{if(pttSession?.owner?.startsWith('pad:'+e.gamepad.index+':'))cancelPtt(null);});
let padPrev={};
function pollPads(){
 const pads=navigator.getGamepads?navigator.getGamepads():[];
 for(const p of pads){if(!p)continue;p.buttons.forEach((b,i)=>{
  const k=p.index+':'+i,was=padPrev[k],owner='pad:'+k;
  if(b.pressed&&!was&&learning){learnDone({kind:'pad',code:'',pad:p.index,button:i});padPrev[k]=b.pressed;return;}
  if(ptt.kind==='pad'&&p.index===ptt.pad&&i===ptt.button){if(b.pressed&&!was)void pttDown(owner);if(!b.pressed&&was)void pttUp(owner);}
  padPrev[k]=b.pressed;
 });}
 requestAnimationFrame(pollPads);
}
requestAnimationFrame(pollPads);
async function listMics(prompt=false){
 if(detectingMics||pttBusy)return;
 const select=$('sMicrophone');
 detectingMics=true;$('refreshMics').disabled=true;
 let stream=null;
 try{
  if(!navigator.mediaDevices?.enumerateDevices)throw Error('Micro indisponible');
  if(prompt){$('micListStatus').textContent='Autorisation du microphone…';stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});}
  const items=await navigator.mediaDevices.enumerateDevices();
  const valid=items.filter(x=>x.kind==='audioinput'&&x.deviceId&&window.PttMicrophone.deviceId(x.deviceId)&&x.deviceId!=='default');
  const desired=select.value;select.replaceChildren(new Option('Périphérique par défaut (Windows)',''));
  const seen=new Set();for(const x of valid){if(seen.has(x.deviceId))continue;seen.add(x.deviceId);select.add(new Option(x.label||'Microphone '+(seen.size),x.deviceId));}
  if(desired&&!seen.has(desired))select.add(new Option('Micro sélectionné · non détecté',desired));
  select.value=desired;
  $('micListStatus').textContent=prompt?valid.length+' microphone(s) détecté(s). Choisissez puis Enregistrer.':valid.length?'Choisissez puis Enregistrer.':'Cliquez sur Détecter les microphones pour afficher les périphériques.';
 }catch(e){if(prompt)$('micListStatus').textContent=pttErrors[window.PttMicrophone.errorCode(e)]||pttErrors.unavailable;}
 finally{for(const t of stream?.getTracks?.()||[])try{t.stop();}catch(_){}detectingMics=false;$('refreshMics').disabled=false;}
}
$('refreshMics').addEventListener('click',()=>void listMics(true));
// Device discovery is explicit; never let a background enumeration delay PTT.
const pttLabel = (p) => (p.kind === 'pad' ? `Joystick ${p.pad + 1}, bouton ${p.button + 1}` : (p.code === 'Space' ? 'Espace' : p.code.replace(/^Key/, '').replace(/^Digit/, '')));
$('pttLearn').addEventListener('click', () => { learning = true; $('pttName').textContent = 'Appuyez sur une touche ou un bouton…'; });
async function learnDone(p) {
  learning = false; ptt = p; $('pttName').textContent = pttLabel(p);
  render(await window.api.save({ ptt: p }));
}

// ---------- affichage ----------
let sidKey = '';
let runwayChoiceFlight = null;
let runwaySaving = false;
function runwayChoiceText(end) {
  const component = end.face == null ? '' : end.face === 0 && end.cross === 0 ? ' · calme' :
    (end.face ? ' · ' + Math.abs(end.face) + ' kt de ' + (end.face < 0 ? 'dos' : 'face') : '') +
    (end.cross ? ' · ' + end.cross + ' kt de travers' : '');
  return end.name + ' · ' + end.m + ' m' + component;
}
function renderRunwayChoices(choices) {
  const flight = choices?.dep?.flight || null;
  const newFlight = flight !== runwayChoiceFlight;
  if (newFlight) {
    runwayChoiceFlight = flight;
    $('runwayChoiceResult').textContent = '';
  }
  $('runwayChoices').hidden = !flight;
  for (const [role, suffix, title] of [['dep','Dep','Piste de départ'],['arr','Arr','Piste d’arrivée']]) {
    const row = choices?.[role];
    const select = $('runway' + suffix);
    if (!row) continue;
    $('runwayLabel' + suffix).textContent = title + (row.icao ? ' · ' + row.icao : '');
    const pickedBy = { observed: 'Trafic réel', simbrief: 'SimBrief' }[row.source];
    const opts = [['', 'Auto' + (!row.manual && row.active ? ' · ' + row.active + (pickedBy ? ' (' + pickedBy + ')' : '') : '')],
      ...row.ends.map(e => [e.name, runwayChoiceText(e)])];
    const optionsKey = JSON.stringify(opts);
    if (newFlight || (optionsKey !== select.dataset.options && (document.activeElement !== select ||
        !select.options.length || select.disabled))) {
      select.replaceChildren(...opts.map(([value, label]) => new Option(label, value)));
      select.dataset.options = optionsKey;
    }
    if (!runwaySaving && select.value !== (row.manual || '')) select.value = row.manual || '';
    select.disabled = runwaySaving || row.locked || !row.ends.length;
    const w = row.wind;
    const dir = w?.dir == null ? 'variable' : String(Math.round(w.dir)).padStart(3, '0') + '°';
    const wind = !w ? 'Vent indisponible' : w.kt === 0 ? 'Vent calme' :
      'Vent ' + dir + ' / ' + Math.round(w.kt) + ' kt' + (w.gust ? ' (rafales ' + w.gust + ' kt)' : '');
    const source = w?.source === 'simu' ? ' · MSFS' : w?.source === 'metar' ? ' · METAR' : '';
    $('runwayWind' + suffix).textContent = wind + source +
      (!row.icao ? ' · Aéroport en cours de chargement' : !row.ends.length ? ' · Aucune piste disponible' : !row.active && !row.locked ? ' · Choisis une piste' : '') +
      (row.manual ? ' · Choix manuel : ' + row.manual : '') +
      (row.locked ? ' · Choix verrouillé' + (row.active ? ' : ' + row.active : '') : '');
  }
}
async function submitRunwayChoice(role, select) {
  const flight = runwayChoiceFlight;
  const choice = select.value;
  if (!flight || runwaySaving) return;
  runwaySaving = true;
  try {
    const r = await window.api.setRunwayChoice(role, flight, choice);
    if (flight === runwayChoiceFlight) $('runwayChoiceResult').textContent = r.ok
      ? (choice ? 'Piste ' + choice + ' sélectionnée pour ce vol.' : 'Choix automatique rétabli.')
      : r.error;
  } catch {
    if (flight === runwayChoiceFlight) $('runwayChoiceResult').textContent = 'Impossible de modifier la piste.';
  } finally {
    runwaySaving = false;
    renderRunwayChoices(S?.atc?.runwayChoices);
  }
}
for (const [role, suffix] of [['dep','Dep'],['arr','Arr']]) {
  const select = $('runway' + suffix);
  select.addEventListener('change', () => submitRunwayChoice(role, select));
  select.addEventListener('blur', () => renderRunwayChoices(S?.atc?.runwayChoices));
}
async function submitSid(reset) {
  const value = reset ? '' : $('sidInput').value.trim().toUpperCase();
  if (!reset && !value) { $('sidResult').textContent = 'Saisissez la SID ou choisissez Auto.'; return; }
  const ok = await window.api.setSid(value, $('sidPanel').dataset.rwy);
  $('sidResult').textContent = ok ? 'Choix enregistré. Demandez la clairance au Prévol.' : 'Vérifiez le code SID et la piste affichée.';
  if (ok) $('sidInput').value = '';
}
$('sidSet').onclick = () => submitSid(false);
$('sidReset').onclick = () => submitSid(true);
$('mapResend').onclick = async () => {
  $('mapResult').textContent = await window.api.resendMap() ? 'Instruction renvoyée. Vérifiez le plan et la synchronisation de Max.' : 'Envoi impossible. Vérifiez le journal ATC.';
};
function render(s) {
  $('mapTools').hidden = !s.mapAvailable;
  if (!s.mapAvailable) $('mapResult').textContent = '';
  S = s;
  renderPttLanguage(s);
  const on = s.sim.connected;
  $('simDot').classList.toggle('on', on);
  $('simText').textContent = on ? 'MSFS 2024 connecté' : 'MSFS 2024 : en attente du simulateur…';
  $('copPill').hidden = !s.copilote;
  const t = s.sim.user ? s.sim.user.simTime : Date.now();
  $('clock').textContent = hm(t) + ' UTC' + (s.sim.user ? '' : ' (PC)');
  const a = s.atc || {};
  updateMiniView(s);
  const p = a.plan;
  const radioPlan = p ? [p.callsign, p.origin.icao, p.dest.icao].join('/') : null;
  if (radioPlan !== lastRadioPlan) {
    lastRadioPlan = radioPlan;
    $('lastRadioInstruction').hidden = true;
    $('lastRadioInstruction').textContent = '';
  }
  $('planPill').textContent = p ? `Plan SimBrief · ${p.callsign} ${p.origin.icao} → ${p.dest.icao}` : 'Pas de plan SimBrief';
  $('latFlightBrief').textContent = p ? p.callsign+'  |  '+p.origin.icao+' → '+p.dest.icao : 'Aucun plan chargé';
  $('latFlightType').textContent = p?.aircraft || '';
  $('latFlightType').hidden = !p?.aircraft;
  renderLatTraffic(s);
  $('planErr').textContent = s.planErr || '';
  $('cancelFlight').hidden = !p;
  $('atisDep').textContent = p ? 'Départ ' + p.origin.icao : 'Départ';
  $('atisArr').textContent = p ? 'Arrivée ' + p.dest.icao : 'Arrivée';
  $('planBox').innerHTML = p ? `<strong class="lat-route">${esc(p.origin.icao)} → ${esc(p.dest.icao)}</strong><br><span class="lat-plan-id">${esc(p.callsign)}${p.aircraft?' · '+esc(p.aircraft):''}</span><br><span class="lat-plan-details">${p.sid ? 'SID ' + esc(p.sid) + ' · ' : ''}${p.star ? 'STAR ' + esc(p.star) + ' · ' : ''}${Number.isFinite(p.initialFl)?'croisière FL'+esc(p.initialFl):''}</span>` : 'Aucun plan chargé.';

  renderRunwayChoices(a.runwayChoices);
  const dep = a.departureInfo || {};
  const key = [p?.callsign,p?.origin.icao,p?.dest.icao,dep.rwy].join('/');
  if (key !== sidKey) { sidKey = key; $('sidInput').value = ''; $('sidResult').textContent = ''; }
  $('sidPanel').hidden = !p || !dep.rwy || !['gate','cleared'].includes(a.phase);
  $('sidPanel').dataset.rwy = dep.rwy || '';
  $('sidInfo').textContent = 'Piste ' + dep.rwy + ' · ' + (dep.sid ? 'SID ' + dep.sid + (dep.manual ? ' (manuelle)' : ' (SimBrief)') : 'Départ radar. Saisissez la SID vérifiée dans le FMS pour cette piste.');
  const st = a.station;
  $('fMhz').textContent = st && st.freq ? Number(st.freq).toFixed(3) : '---.---';
  $('fName').textContent = st ? st.name : '—';
  $('fMhz').title = st?.freq ? (st.freqSource || 'Canal documenté') : (st ? 'Fréquence non documentée pour ce service' : '');
  $('fName').title = $('fMhz').title;
  $('fNext').textContent = a.next ? `${a.next.freq ? Number(a.next.freq).toFixed(3) + ' · ' : ''}${a.next.name}` : '—';
  $('fNext').title = a.next ? (a.next.freq ? (a.next.freqSource || 'Canal documenté') : 'Fréquence non documentée pour ce service') : '';
  $('fPhase').textContent = a.phaseLabel || '—';
  const sug = a.suggestions || [];
  const sk = JSON.stringify(sug);
  if (sk !== lastSugg) {
    lastSugg = sk;
    $('sugg').innerHTML = sug.map((x, i) => `<button type="button" class="${x.intent === 'sayagain' ? 'minor' : ''}" data-i="${i}">${esc(x.text)}</button>`).join('');
    $('sugg').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { const x = sug[+b.dataset.i]; say(x.text, x.intent); }));
  }

  const showGsx = s.settings.gsxPushback && ['gate','cleared','push'].includes(a.phase);
  $('gsxStatus').hidden = !showGsx;
  $('gsxStatus').textContent = 'GSX · ' + (s.pushStatus || (s.gsxConnected ? 'Connecté' : 'En attente du serveur local'));
  const ia = a.initialAlt;
  const levelLabel = v => v.kind === 'fl' ? 'FL' + String(v.fl).padStart(3, '0') : v.ft + ' ft';
  $('clr').title = ia?.source === 'published' ? 'Montée initiale publiée pour ce départ'
    : ia?.source === 'fallback' ? 'Montée initiale de secours du simulateur : procédure non vérifiée' : '';
  $('clr').textContent = a.squawk && a.phase !== 'gate' && a.phase !== 'noplan'
    ? `${p.callsign} autorisé ${p.dest.icao} · ${a.clearanceDeparture?.sid || 'départ radar'} · piste ${a.clearanceDeparture?.rwy || a.depRwy || '—'} · montée ${ia ? levelLabel(ia) : a.clearanceDeparture?.sid ? 'voir la SID' : '—'} · transpondeur ${a.squawk}`
    : 'Demandez votre clearance au Prévol.';
  $('kDep').textContent = a.depRwy || '—'; $('kArr').textContent = a.arrRwy || '—';
  $('kSq').textContent = a.phase !== 'gate' && a.squawk ? a.squawk : '—'; $('kLvl').textContent = Number.isFinite(a.clearedFt) ? (a.clearedLevel ? levelLabel({kind:'fl',fl:a.clearedLevel}) : levelLabel({kind:'alt',ft:a.clearedFt})) : '—';
  $('steps').innerHTML = p ? [`<div><span>Croisière initiale</span><b>FL${esc(p.initialFl)}</b></div>`].concat((p.steps || []).map((x, i) =>
    `<div><span>FL${esc(x.fl)} vers ${esc(x.fix)}</span><b style="color:${i < a.stepIdx ? '#17663A' : '#8A5A00'}">${i < a.stepIdx ? 'fait' : 'à demander'}</b></div>`)).join('') : '<div class="small">—</div>';
  const runwayInfo = $('liveRunwayInfo');
  runwayInfo.hidden = !a.liveRunway;
  if (a.liveRunway) {
    const explain = (r) => r?.source === 'manual' ? r.runway + ' (choix manuel)' : r?.source === 'observed'
      ? r.runway + ' estimée (ADS-B' + (Number.isFinite(r.count) ? ', ' + r.count + ' observations distinctes' : '') + ')' + (r.locked ? ' · conservée' : '')
      : r?.source === 'simbrief' ? r.runway+' (plan SimBrief)'+(r.locked?' · conservée':'')
      : 'aucune piste confirmée';
    const change = a.runwayAssignment?.arr;
    const reasons = { pilot_request: 'demande du pilote', runway_unavailable: 'piste précédente indisponible', atc_update: 'nouvelle consigne ATC' };
    const changed = change?.previous && reasons[change.reason]
      ? ' Dernier changement : ' + change.previous + ' → ' + change.runway + ' (' + reasons[change.reason] + ').' : '';
    runwayInfo.textContent = 'Départ : ' + explain(a.liveRunway.dep) + ' · Arrivée : ' + explain(a.liveRunway.arr) +
      '. En Auto : trafic réel fiable (ADS-B), sinon piste SimBrief utilisable. Le vent est affiché pour le choix manuel.' + changed;
  } else runwayInfo.textContent = '';
  $('qTitle').textContent = 'File d’attente piste ' + (['approach', 'final', 'landed'].includes(a.phase) ? (a.arrRwy || '') : (a.depRwy || ''));
  $('queue').innerHTML = (a.queue || []).length ? a.queue.map(x => `<div><span><b>${esc(x.callsign)}</b></span><span class="small">${esc(x.what)}</span></div>`).join('') : '<div class="small">Aucun trafic confirmé sur cet axe. La couverture ADS-B peut être incomplète.</div>';
  const vw = !s.voice.ready ? 'Pas de clé Azure : les messages s’affichent sans voix. Ajoutez votre clé dans les Réglages.' : s.voice.error;
  $('voiceWarn').hidden = !vw; $('voiceWarn').textContent = vw || '';
  if(!$('pttHint').textContent&&!pttBusy)pttMessage(`Maintenez « Parler » ou ${pttLabel(s.settings.ptt)} pour parler.`);
  Radio.setEffect(s.settings.radioEffect);
  ptt = s.settings.ptt;

  // trafic
  $('scheduleSummary').textContent = s.traffic.history?.enabled ? 'Trafic live + historique observé' : 'Trafic ADS-B uniquement';
  const cruiseInfo=s.traffic.cruise;
  const cruiseStatus={ok:'couverture reçue',rate_limited:'quota atteint','rate-limited':'quota atteint',
    cooldown:'en attente',unavailable:'données indisponibles','map-missing':'plan de roulage MSFS indisponible',search:'recherche',waiting:'attend le vol et l’heure réelle',clock:'heure MSFS décalée',telemetry:'position MSFS non disponible','no-match':'aucun contact compatible',cap:'plafond atteint',off:'en attente'};
  if(cruiseInfo?.enabled)$('scheduleSummary').textContent += ' · ADS-B : '+cruiseInfo.confirmed+' confirmé(s), '+(cruiseStatus[cruiseInfo.status] || 'en attente');
  const terminal=s.traffic.terminal;
  renderBurst();
  if(terminal?.enabled)$('scheduleSummary').textContent += ' · Approche ADS-B : '+terminal.observed+' compatible(s) finale, '+Math.max(0,terminal.confirmed-(terminal.vectorConfirmed||0))+' finale(s) MSFS, '+(terminal.vectorConfirmed||0)+' terminal 3D, '+(terminal.radarObservations||[]).length+' radar seul · '+(cruiseStatus[terminal.status]||'en attente');
  const ground=s.traffic.ground;
  if(ground?.enabled)$('scheduleSummary').textContent += ' · Sol '+(ground.icao||'aéroport')+' : '+ground.observed+' observé(s), '+ground.confirmed+' confirmé(s) · '+(cruiseStatus[ground.status]||'en attente');
  if(s.traffic.history?.enabled)$('scheduleSummary').textContent += ' · '+historyLabel(s.traffic.history);
  const fps=s.traffic.performance;
  if(fps?.fps!=null && s.traffic.enabled)
    $('scheduleSummary').textContent += ' · '+fps.fps+' FPS MSFS'+(fps.level?' · trafic lointain réduit':'');
  renderTrafficDiagnostic();
  $('cOth').textContent = (s.traffic.flights || []).length + ' avion(s) observé(s)';
  renderTrafficPage();
  $('tFoot').textContent = 'Live ADS-B + historique identifié si activé. Les postes historiques sont simulés ; les échanges radio ne sont pas retransmis du réel.';
  $('rDep').textContent = a.depRwy || '—'; $('rArr').textContent = a.arrRwy || '—';
  const w = s.sim.user && s.sim.user.wind;
  $('rWind').textContent = w ? `${String(Math.round(w.dir)).padStart(3, '0')}° / ${Math.round(w.kt)} kt` : '—';
  $('rClosed').textContent = (a.closed || []).length ? a.closed.join(', ') : 'aucune';
  $('sFsltl').textContent = s.traffic.fsltl.found ? `FSLTL trouvé · ${s.traffic.fsltl.count.liveries} livrées` : 'FSLTL introuvable : choisissez le dossier Community';
  $('sFsltl').className = 'ok ' + (s.traffic.fsltl.found ? 'yes' : 'no');
  $('log').textContent = s.log.join('\n');
  if (!formLoaded) fillForm(s.settings);
  if (!$('trafic').hidden) drawGround();
  renderND();
}

// ---------- réglages ----------
function fillForm(st) {
  formLoaded = true;
  $('sGsxPushback').checked = st.gsxPushback !== false;
  $('sRealRunways').checked = st.followRealRunways === true;
  $('sSimbrief').value = st.simbriefUser || ''; $('sLang').value = st.lang || 'auto'; $('sClosed').value = st.closed || ''; $('sHear').checked = st.hearOthers; $('sMyVoice').checked = st.myVoice !== false; $('sCopilot').checked = !!st.copilotMode; $('sGsxStand').checked = st.gsxStand !== false; $('sLowMem').checked = st.lowMemory === true; $('sTestChannel').checked = !!st.testChannel;
  const mic=window.PttMicrophone.deviceId(st.microphoneId);const micSelect=$('sMicrophone');if(mic&&!Array.from(micSelect.options).some(o=>o.value===mic))micSelect.add(new Option('Micro sélectionné · à vérifier',mic));micSelect.value=mic;
  $('sKey').value = st.azureKey || ''; $('sRegion').value = st.azureRegion || 'francecentral'; $('sRadio').checked = st.radioEffect;
  $('pttName').textContent = pttLabel(st.ptt);
  $('sLiveGroundTraffic').checked=st.liveGroundTraffic !== false;
  $('sLiveTerminalNative').checked=st.liveTerminalNative === true;
  $('sLiveToulouseNative').checked=st.liveToulouseNative === true;
  $('sLiveTerminalTraffic').checked=st.liveTerminalTraffic === true;
  $('sLiveCruiseTraffic').checked = st.liveCruiseTraffic === true;
  $('sHistoryTraffic').checked=st.historyTraffic === true; $('sHistoryMotion').checked=st.historyMotion===true; $('sHistoryNative').checked=st.historyNative===true; $('sHistoryMode').value=st.historyMode||'real'; $('sFlyItalyKey').value=st.flyItalyKey||'';
  $('sAeroDataBoxEnabled').checked=st.aeroDataBoxEnabled===true; $('sAeroDataBoxKey').value=st.aeroDataBoxKey||'';
  $('adbTest').disabled=!(st.aeroDataBoxEnabled===true&&st.aeroDataBoxKey);
  $('adbPreview').replaceChildren();$('adbPreview').hidden=true;$('adbStatus').textContent='Enregistre l’activation et la clé pour tester.';
  if(!$('adbAirport').value&&S?.planApts?.dep?.icao)$('adbAirport').value=S.planApts.dep.icao;
  $('sTraffic').checked = st.traffic; $('sRadius').value = st.radiusNm; $('sMax').value = st.maxAi; $('sDensity').value = st.density;
  $('sCommunity').value = st.community || '';
}
$('save').addEventListener('click', async () => {
  const s = await window.api.save({
    gsxPushback: $('sGsxPushback').checked, followRealRunways: $('sRealRunways').checked,
    simbriefUser: $('sSimbrief').value, lang: $('sLang').value, closed: $('sClosed').value, hearOthers: $('sHear').checked, myVoice: $('sMyVoice').checked, copilotMode: $('sCopilot').checked, gsxStand: $('sGsxStand').checked, lowMemory: $('sLowMem').checked, testChannel: $('sTestChannel').checked,
    azureKey: $('sKey').value, azureRegion: $('sRegion').value, radioEffect: $('sRadio').checked, microphoneId:$('sMicrophone').value,
    historyTraffic: $('sHistoryTraffic').checked, historyMotion:$('sHistoryMotion').checked, historyNative:$('sHistoryNative').checked, historyMode:$('sHistoryMode').value, flyItalyKey: $('sFlyItalyKey').value,
    aeroDataBoxEnabled:$('sAeroDataBoxEnabled').checked,aeroDataBoxKey:$('sAeroDataBoxKey').value,
    liveGroundTraffic: $('sLiveGroundTraffic').checked, liveTerminalNative: $('sLiveTerminalNative').checked, liveToulouseNative: $('sLiveToulouseNative').checked, liveTerminalTraffic: $('sLiveTerminalTraffic').checked, liveCruiseTraffic: $('sLiveCruiseTraffic').checked, traffic: $('sTraffic').checked, radiusNm: +$('sRadius').value, maxAi: +$('sMax').value, density: +$('sDensity').value
  });
  formLoaded = false; render(s);
  $('saved').textContent = 'Réglages enregistrés.'; setTimeout(() => { $('saved').textContent = ''; }, 3000);
});
// A manual FIDS diagnostic is deliberately separate from the traffic list,
// radar, radio and native movement engine. Never convert its rows to aircraft.
let adbUiEpoch=0,adbExpiry=null;
function clearAdbPreview(){++adbUiEpoch;clearTimeout(adbExpiry);$('adbPreview').replaceChildren();$('adbPreview').hidden=true;}
for(const id of ['sAeroDataBoxEnabled','sAeroDataBoxKey','adbAirport'])$(id).addEventListener('input',clearAdbPreview);
$('save').addEventListener('click',clearAdbPreview);
$('adbTest').addEventListener('click',async()=>{
 clearAdbPreview();const epoch=adbUiEpoch,icao=$('adbAirport').value.trim().toUpperCase();
 if(!/^[A-Z]{4}$/.test(icao)){$('adbStatus').textContent='Saisis un code ICAO à 4 lettres.';return;}
 if(!$('sAeroDataBoxEnabled').checked||!/^•+$/.test($('sAeroDataBoxKey').value)){ $('adbStatus').textContent='Enregistre d’abord l’activation et la clé.';return; }
 const btn=$('adbTest');btn.disabled=true;$('adbStatus').textContent='Test AeroDataBox en cours…';
 try{
  const result=await window.api.aeroDataBoxTest(icao);
  if(epoch!==adbUiEpoch)return;
  const labels={disabled:'Diagnostic désactivé.', 'key-required':'Clé RapidAPI à enregistrer.', 'key-refused':'Clé refusée ou accès non disponible sur ton offre RapidAPI.',airport:'Code ICAO invalide.',busy:'Un test est déjà en cours.',cooldown:'Attends au moins 90 secondes entre deux requêtes.',budget:'Plafond journalier ATC atteint (4 requêtes).', 'rate-limited':'Quota RapidAPI atteint ou temporisation demandée. Aucun nouvel essai automatique.',unavailable:'Source indisponible ou réponse illisible.'};
  if(result.status!=='ok'){$('adbStatus').textContent=labels[result.status]||'Test indisponible.';return;}
  const c=result.counts;
  $('adbStatus').textContent=icao+' · '+(result.cached?'cache local, aucun nouvel appel':'source reçue')+' · '+c.departures+' départs / '+c.arrivals+' arrivées · '+c.operators+' opérateur(s), '+c.codeshared+' codes partagés, '+c.unknownCodeshare+' opérateur(s) incertain(s) · '+c.cancelled+' annulés/déroutés · '+c.unknownStatus+' statuts inconnus · '+c.duplicates+' doublons/ambiguïtés · '+c.modelReported+' modèles déclarés, '+c.knownType+' types reconnus, '+c.callsign+' indicatifs valides, '+c.liveQuality+' données horaires qualité Live (pas de position) · '+c.eligible+' identités complètes, '+c.near+' proches de l’heure, '+c.installed+' livrées exactes référencées dans FSLTL. Aucune injection.';
  const box=$('adbPreview'), title=document.createElement('p');title.className='small';title.textContent='Extrait local (horaires UTC déclarés par AeroDataBox, pas de trafic confirmé)';box.append(title);
  for(const r of result.rows||[]){const p=document.createElement('p');p.className='small';p.textContent=(r.role==='dep'?'Départ vers ':'Arrivée de ')+r.other+' · '+r.number+' · '+new Date(r.time).toISOString().slice(11,16)+'Z'+(r.revised!==null&&r.revised!==r.time?' (révisé '+new Date(r.revised).toISOString().slice(11,16)+'Z)':'')+' · '+(r.cs||'Indicatif absent')+' · '+(r.type||'Type inconnu')+' · '+r.status;box.append(p);}
  box.hidden=false;adbExpiry=setTimeout(()=>{clearAdbPreview();$('adbStatus').textContent='Diagnostic expiré. Lance un nouveau test si nécessaire.';},Math.max(0,result.expiresAt-Date.now()));
 }catch{if(epoch===adbUiEpoch)$('adbStatus').textContent='Test indisponible.';}
 finally{btn.disabled=!(S?.settings?.aeroDataBoxEnabled===true&&S?.settings?.aeroDataBoxKey);}
});
async function loadSchedules(fetchOnline) {
  const buttons = [$('scheduleImport'), $('scheduleFetch')];
  for (const button of buttons) button.disabled = true;
  $('scheduleStatus').textContent = 'Chargement des horaires…';
  try {
    const r = fetchOnline ? await window.api.fetchSchedule({
      key:$('scheduleKey').value, icao:$('scheduleAirport').value, date:$('scheduleDate').value, direction:$('scheduleDirection').value
    }) : await window.api.importSchedule();
    $('scheduleStatus').textContent = r.canceled ? '' : r.error || (
      r.count + ' vols chargés.' + (r.partial ? ' Seule la première page a été importée.' : ''));
  } catch { $('scheduleStatus').textContent = 'Impossible de charger les horaires.'; }
  finally { for (const button of buttons) button.disabled = false; }
}
$('scheduleDate').value = new Date().toISOString().slice(0,10);
$('scheduleImport').addEventListener('click', () => loadSchedules(false));
$('scheduleFetch').addEventListener('click', () => loadSchedules(true));
$('browse').addEventListener('click', async () => { const d = await window.api.browse(); if (d) { $('sCommunity').value = d; render(await window.api.state()); } });
$('vTest').addEventListener('click', async () => {
  $('vTestMsg').textContent = 'Écoute…';
  const r = await window.api.voiceTest();
  if (r.error) { $('vTestMsg').textContent = r.error; return; }
  $('vTestMsg').textContent = '';
  Radio.unlock(); Radio.setEffect($('sRadio').checked); Radio.playRaw(r.audio);
});
// ---------- ATIS ----------
async function playAtis(which) {
  Radio.unlock();
  $('atisHead').textContent = 'Réception de l’ATIS…';
  const r = await window.api.atis(which);
  if (r.error) { $('atisHead').textContent = r.error; return; }
  const a = r.atis;
  $('atisHead').innerHTML = `<b>${esc(a.station)}</b>${a.freq ? ' · ' + Number(a.freq).toFixed(3) : ''} · information <b>${esc(a.letter)}</b>` +
    (a.source === 'metar' ? ' · météo réelle (METAR)' : a.source === 'simu' ? ' · météo du simu' : ' · météo indisponible');
  $('atisText').hidden = false; $('atisText').textContent = a.text;
  if (r.audio) { await Radio.atisStart(r.audio, () => { $('atisStop').hidden = true; }); $('atisStop').hidden = false; }
}
$('atisDep').addEventListener('click', () => playAtis('dep'));
$('atisArr').addEventListener('click', () => playAtis('arr'));
$('atisStop').addEventListener('click', () => { Radio.atisStop(); $('atisStop').hidden = true; });

$('loadPlan').addEventListener('click', async () => { $('planErr').textContent = 'Chargement…'; render(await window.api.loadPlan()); });
// annuler le vol : deux clics (le premier demande confirmation pendant 4 s)
let cancelArmed = null;
$('cancelFlight').addEventListener('click', async () => {
  const b = $('cancelFlight');
  if (!cancelArmed) {
    b.textContent = 'Confirmer l’annulation ?'; b.classList.add('danger');
    cancelArmed = setTimeout(() => { cancelArmed = null; b.textContent = 'Annuler le vol'; b.classList.remove('danger'); }, 4000);
    return;
  }
  clearTimeout(cancelArmed); cancelArmed = null; b.textContent = 'Annuler le vol'; b.classList.remove('danger');
  Radio.clear(); Radio.atisStop(); $('atisStop').hidden = true; $('chat').innerHTML = '';
  render(await window.api.cancelFlight());
});
$('resync').addEventListener('click', async () => render(await window.api.resync()));

window.api.onState(render);
window.api.onUpdate(() => { $('update').hidden = false; });
$('updBtn').addEventListener('click', () => window.api.installUpdate());
window.api.state().then(render);

$('openLog').addEventListener('click', () => window.api.openLog());
