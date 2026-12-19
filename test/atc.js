'use strict';
// Tests du contrôle (sans MSFS) : node test/atc.js
const assert = require('assert');
const geo = require('../src/geo');
const P = require('../src/phrases');
const RW = require('../src/runways');
const pilot = require('../src/pilot');
const simbrief = require('../src/simbrief');
const { ssml, voiceFor } = require('../src/voice');
const { Controller, squawkFor } = require('../src/controller');

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok  ' + name); };

// LFPG simplifié : 26R/08L (cap 266°) et 27L/09R
const LFPG = { icao: 'LFPG', name: 'Paris Charles de Gaulle Airport', lat: 49.0097, lon: 2.5479, alt: 392,
  runways: [
    { lat: 49.0255, lon: 2.5570, hdg: 86, lengthM: 4200, widthM: 45, primary: '08L', secondary: '26R' },
    { lat: 48.9960, lon: 2.5610, hdg: 86, lengthM: 4200, widthM: 45, primary: '09R', secondary: '27L' }
  ],
  freqs: [{ type: 'clearance', mhz: 126.655, name: 'DE GAULLE DELIVERY' }, { type: 'ground', mhz: 121.805, name: 'DE GAULLE SOL' },
    { type: 'tower', mhz: 119.25, name: 'DE GAULLE TOUR' }, { type: 'departure', mhz: 133.375, name: 'DE GAULLE DEPART' }] };
const LFML = { icao: 'LFML', ilsRunways: ['31R'], name: 'Marseille Provence Airport', lat: 43.4393, lon: 5.2214, alt: 74,
  runways: [{ lat: 43.4400, lon: 5.2150, hdg: 134, lengthM: 3500, widthM: 45, primary: '13L', secondary: '31R' }],
  freqs: [{ type: 'approach', mhz: 120.2, name: 'MARSEILLE APPROCHE' }, { type: 'tower', mhz: 118.1, name: 'PROVENCE TOUR' }, { type: 'ground', mhz: 121.6, name: 'PROVENCE SOL' }] };

const OFP = {
  general: { icao_airline: 'LAT', flight_number: '1204', initial_altitude: '35000', stepclimb_string: 'LFPG/0350 MTL/0370', route: 'OPALE UN491 MTL UM129 ...', cruise_tas: '450' },
  atc: { callsign: 'LAT1204' },
  origin: { icao_code: 'LFPG', plan_rwy: '26R', name: 'Paris Charles de Gaulle', pos_lat: '49.0097', pos_long: '2.5479' },
  destination: { icao_code: 'LFML', plan_rwy: '31R', name: 'Marseille Provence', pos_lat: '43.4393', pos_long: '5.2214' },
  aircraft: { icaocode: 'A320' },
  navlog: { fix: [
    { ident: 'OPALE', stage: 'CLB', via_airway: 'OPALE5A', is_sid_star: '1', pos_lat: '48.95', pos_long: '2.30', altitude_feet: '8000' },
    { ident: 'MTL', stage: 'CRZ', via_airway: 'UN491', is_sid_star: '0', pos_lat: '46.60', pos_long: '4.20', altitude_feet: '35000' },
    { ident: 'TOD', stage: 'DES', via_airway: 'DCT', pos_lat: '45.110', pos_long: '4.643', altitude_feet: '35000' },
    { ident: 'ARLES', stage: 'DES', via_airway: 'ARLES1M', is_sid_star: '1', pos_lat: '43.70', pos_long: '4.70', altitude_feet: '9000' }
  ] }
};

(async () => {
  await test('phraséologie : indicatifs, pistes, niveaux, fréquences', () => {
    assert.strictEqual(P.callsign('LAT1204', 'fr').text, 'Tricolore 1204');
    assert.strictEqual(P.callsign('LAT1204', 'fr').say, 'Tricolore 12 zéro quatre');
    assert.strictEqual(P.callsign('AFR1534', 'en').say, 'Air France one five three four');
    assert.strictEqual(P.runway('26R', 'fr').say, '26 droite');
    assert.strictEqual(P.runway('09L', 'en').say, 'zero niner left');
    assert.strictEqual(P.level(350, 'fr').say, 'niveau trois cinq zéro');
    assert.strictEqual(P.freq(121.805, 'fr').say, '121 décimale huit zéro cinq');
    assert.strictEqual(P.freq(130.230, 'fr').say, '130 décimale deux trois zéro');
    assert.strictEqual(P.pilotReadback('Descendez à votre discrétion niveau 160, maintenez votre cap', 'fr'), 'descendons à notre discrétion niveau 160, maintenons notre cap');
    assert(pilot.readbackOk(pilot.parse('Descendons trois mille pieds'), ['3000']));
    assert(!pilot.readbackOk(pilot.parse('Descendons treize mille pieds'), ['3000']));
    assert.strictEqual(P.freq(119.25, 'en').text, '119.25');
    assert.strictEqual(P.squawk('4721', 'en').say, 'four seven two one');
    assert.strictEqual(P.stationBase('DE GAULLE TOUR'), 'De Gaulle');
    assert.strictEqual(P.stationBase('Paris Charles de Gaulle Airport'), 'De Gaulle');
  });

  await test('compréhension du pilote (français et anglais)', () => {
    assert.strictEqual(pilot.parse('De Gaulle Prévol, Tricolore 1204, demandons la clearance pour Marseille').intent, 'clearance');
    assert.strictEqual(pilot.parse('Delivery, Tricolore 1204 request IFR clearance to Marseille').intent, 'clearance');
    assert.strictEqual(pilot.parse('Tricolore 1204 demandons repoussage et mise en route').intent, 'pushback');
    assert.strictEqual(pilot.parse('request taxi').intent, 'taxi');
    assert.strictEqual(pilot.parse('Tricolore 1204 point d arrêt 26 droite prêt au départ').intent, 'ready');
    const l = pilot.parse('Tricolore 1204, demandons niveau trois sept zéro');
    assert.strictEqual(l.intent, 'level'); assert.strictEqual(l.level, 370);
    assert.strictEqual(pilot.parse('request flight level 390').level, 390);
    assert.strictEqual(pilot.parse('répétez').intent, 'sayagain');
    assert.strictEqual(pilot.parse('Marseille Approche bonjour Tricolore 1204 niveau 100').intent, 'checkin');
    assert(pilot.readbackOk(pilot.parse('piste 26 droite transpondeur 4721 Tricolore 1204'), ['26R', '4721']));
    assert(pilot.readbackOk(pilot.parse('runway two six right squawk four seven two one'), ['26R', '4721']));
    assert(!pilot.readbackOk(pilot.parse('piste 27 gauche transpondeur 4721'), ['26R', '4721']));
    assert(pilot.readbackOk(pilot.parse('bien reçu'), ['26R']));
  });

  await test('plan SimBrief : départ, arrivée, SID/STAR, paliers', () => {
    const p = simbrief.parse(OFP);
    assert.strictEqual(p.callsign, 'LAT1204'); assert.strictEqual(p.origin.icao, 'LFPG'); assert.strictEqual(p.dest.runway, '31R');
    assert.strictEqual(p.sid, 'OPALE5A'); assert.strictEqual(p.star, 'ARLES1M'); assert.strictEqual(p.initialFl, 350);
    assert.deepStrictEqual(p.steps, [{ fix: 'MTL', fl: 370 }]);
    assert.deepStrictEqual(simbrief.parseSteps('EGLL/N0450F360 SAM/N0450F380'), [{ fix: 'EGLL', fl: 360 }, { fix: 'SAM', fl: 380 }]);
  });

  await test('pistes : vent, pistes fermées, occupation', () => {
    const west = { dir: 260, kt: 12 }, east = { dir: 80, kt: 12 };
    assert.strictEqual(RW.choose(LFPG.runways, west, { planned: '26R' }).name, '26R');
    assert(['08L', '09R'].includes(RW.choose(LFPG.runways, east, { planned: '26R' }).name));
    assert.strictEqual(RW.choose(LFPG.runways, west, { planned: '26R', closed: '08L/26R' }).name, '27L');
    assert.strictEqual(RW.choose(LFPG.runways, west, { planned: '26R', closed: '26R' }).name, '27L', 'fermer un sens ferme la piste');
    const e = RW.ends(LFPG.runways).find((x) => x.name === '26R');
    assert(RW.onRunway(e, { lat: 49.0255, lon: 2.5570, onGround: true }), 'avion au milieu de la piste');
    assert(!RW.onRunway(e, { lat: 49.0200, lon: 2.5570, onGround: true }), 'à 600 m de l’axe : pas sur la piste');
    const fin = geo.dest(e.threshold, (e.hdg + 180) % 360, 3);
    assert(RW.onFinal(e, Object.assign({ onGround: false, agl: 900 }, fin), 5), 'en finale à 3 NM');
    const st = RW.traffic(e, [Object.assign({ callsign: 'AFR1', onGround: false, agl: 900 }, fin)]);
    assert(st.free && st.final.length === 1 && Math.abs(st.final[0].distNm - 3) < 0.1);
  });

  await test('voix : SSML et une voix stable par poste', () => {
    const x = ssml('Tricolore 1204 & co', 'fr-FR-RemyMultilingualNeural', 'en');
    assert(x.includes('&amp;') && x.includes('<lang xml:lang="en-US">'));
    assert.strictEqual(voiceFor('De Gaulle Tour', 'fr'), voiceFor('De Gaulle Tour', 'fr'));
    assert(/^fr-FR/.test(voiceFor('De Gaulle Tower', 'en', 'fr')), 'anglais avec accent français en France');
    assert(/^en-/.test(voiceFor('London Control', 'en', '')));
    assert(/^[1-7][0-7]{3}$/.test(squawkFor('x')));
  });

  await test('radio IFR : répéter la clairance en attente, vérifier le palier FR/EN et isoler la fréquence', async () => {
    const flush = () => new Promise(resolve=>setTimeout(resolve,5));
    for (const lang of ['fr','en']) {
      const c=new Controller({delay:0,settings:{lang}});
      c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG,LFML);
      c.tick({lat:49.004,lon:2.571,onGround:true,gs:0,ialt:392,agl:0,engines:false,parkingBrake:true,wind:{dir:260,kt:12}},[]);
      // Cas typiques d'une montée initiale exprimée en FL et d'une altitude en pieds.
      if (lang==='en') c.initialClimb=()=>({kind:'alt',ft:7000});
      const last=()=>c.log.filter(m=>m.kind==='atc').at(-1);
      const ask=async phrase=>{c.pilotSays(phrase); await flush();};
      await ask(lang==='fr'?'demandons la clairance IFR':'request IFR clearance');
      const original=last(), level=c.initialAlt;
      assert(original.purpose==='initial-clearance');
      await ask(lang==='fr'?'confirmez le niveau':'confirm altitude');
      assert.notEqual(last().text,original.text);
      await ask(lang==='fr'?'répétez':'say again');
      assert.equal(last().text,original.text,'répète la clairance, pas la réponse informative');
      assert.equal(last().purpose,undefined,'une répétition ne renvoie pas d’ordre au copilote');
      assert.equal(c.clearedFt,7000);
      assert.deepEqual(c.expect.initialClimb,level);

      const levelText=lang==='fr'?'niveau 70':'7000 ft';
      await ask(c.readbackText().replace(levelText,lang==='fr'?'niveau 80':'8000 ft'));
      assert.match(last().text,/négatif|negative/);
      assert.match(last().text,/collationnez la montée initiale|read back initial climb/);
      assert.doesNotMatch(last().text,/transpondeur|squawk|OPALE5A/);
      assert.equal(c.station,'clearance');
      // Appliquer la même vérification après une correction : un indicatif ne remplace pas l'altitude.
      await ask(c.readbackText().replace(levelText,''));
      assert.match(last().text,/négatif|negative/);
      assert.equal(c.station,'clearance');
      await ask(c.readbackText().replace(levelText,lang==='fr'?'niveau sept zéro':'seven thousand feet'));
      assert.equal(c.station,'ground');
      assert.equal(c.expect,null);
      await ask(lang==='fr'?'répétez':'say again');
      assert.match(last().text,/aucune instruction précédente|no previous instruction/);
      assert.equal(last().role,'ground');
    }
    assert(pilot.initialClimbReadbackOk(pilot.parse('montons sept mille pieds'),{kind:'alt',ft:7000}));
    assert(pilot.initialClimbReadbackOk(pilot.parse('climbing 7,000 feet'),{kind:'alt',ft:7000}));
    assert(!pilot.initialClimbReadbackOk(pilot.parse('flight level seven zero'),{kind:'alt',ft:7000}));
    assert(!pilot.initialClimbReadbackOk(pilot.parse('niveau 70 puis niveau 80'),{kind:'fl',fl:70}));
    assert(!pilot.initialClimbReadbackOk(pilot.parse('piste 07, transpondeur 7070'),{kind:'fl',fl:70}));
  });

  await test('radio FR/EN : vitesse impossible, direct demandé et piste demandée', async () => {
    const f=[
      ['impossible de maintenir cette vitesse','unablespeed'],
      ['unable to maintain 180 knots','unablespeed'],
      ['demandons direct OPALE','requestdirect','fix','OPALE'],
      ['could we go direct to Alpha Bravo Charlie','requestdirect','fix','ABC'],
      ['request direct','requestdirect','fix',null],
      ['demandons une autre piste','requestrunway','runway',null],
      ['possible d’avoir la piste neuf droite','requestrunway','runway','09R'],
      ['request runway two six left','requestrunway','runway','26L']
    ];
    for(const [text,intent,key,value] of f){const msg=pilot.parse(text);assert.equal(msg.intent,intent,text);if(key)assert.equal(msg[key],value,text);}
    assert.equal(pilot.parse('maintenons deux six droite').intent,'readback');
    for (const lang of ['fr','en']) {
      const c=new Controller({delay:0,settings:{lang}});
      c.setPlan(simbrief.parse(OFP));c.setAirports(LFPG,LFML);
      c.tick({lat:49.004,lon:2.571,onGround:true,gs:0,ialt:392,agl:0,engines:false,parkingBrake:true,wind:{dir:260,kt:12}},[]);
      const ask=async phrase=>{c.pilotSays(phrase); await new Promise(resolve=>setTimeout(resolve,5)); return c.lastToUser.text;};
      await ask('request IFR clearance');
      const pending=c.expect, runway=c.clearanceDeparture.rwy;
      assert.match(await ask(lang==='fr'?'demandons direct OPALE':'request direct OPALE'),/direct non disponible|unable direct/);
      assert.match(await ask(lang==='fr'?'est il possible d’avoir une autre piste':'could we get a different runway'),/précisez la piste|say requested runway/);
      assert.match(await ask(lang==='fr'?'demandons piste 27 gauche':'request runway 27 left'),/changement de piste non disponible|unable runway change/);
      assert.match(await ask(lang==='fr'?'impossible de maintenir la vitesse':'unable speed'),/vitesse non réalisable|unable speed/);
      assert.equal(c.expect,pending);
      assert.equal(c.clearanceDeparture.rwy,runway);
      const hooks=[];
      c.trySpacingVector=()=>{hooks.push('speed');return true;};
      c.tryDirectRequest=fix=>{hooks.push(fix);return true;};
      c.tryRequestedRunway=rwy=>{hooks.push(rwy);return true;};
      const last=c.lastToUser;
      await ask('unable speed');await ask('request direct OPALE');await ask('request runway 27 left');
      assert.deepEqual(hooks,['speed','OPALE','27L']);
      assert.equal(c.lastToUser,last,'les réponses du contrôle compétent ne sont pas suivies du refus par défaut');
    }
  });

  // ---------- un vol complet, de la porte à la porte ----------
  await test('vol complet LFPG → LFML avec le contrôle', async () => {
    let t = Date.UTC(2026, 11, 11, 16, 0);
    const c = new Controller({ delay: 0, now: () => t });
    const out = [];
    c.on('tx', (m) => out.push(m));
    const holds = []; c.on('hold', (h) => holds.push(h));
    c.setPlan(simbrief.parse(OFP));
    c.setAirports(LFPG, LFML);
    const flush = () => new Promise((r) => setTimeout(r, 5));
    const last = () => [...out].reverse().find((m) => m.kind === 'atc');
    const gate = { lat: 49.0040, lon: 2.5710, onGround: true, gs: 0, ialt: 392, agl: 0, engines: false, parkingBrake: true, wind: { dir: 260, kt: 12 } };
    c.tick(gate, []);
    assert.strictEqual(c.phase, 'gate');
    assert.strictEqual(c.current(gate).name, 'De Gaulle Prévol');
    assert.strictEqual(c.current(gate).freq, 126.655);

    // clearance + collationnement
    const sugg = c.suggestions().find((s) => s.intent === 'clearance');
    c.pilotSays(sugg.text, 'clearance'); await flush();
    assert(/autorisé Marseille, départ OPALE5A, piste 26R, montée initiale niveau 70, transpondeur \d{4}/.test(last().text), last().text);
    assert(/niveau sept zéro/.test(last().say));
    c.pilotSays('piste 27 gauche, transpondeur ' + c.squawk + ', Tricolore 1204'); await flush();
    assert(/négatif/.test(last().text), 'mauvais collationnement corrigé');
    c.pilotSays(c.readbackText(), 'readback'); await flush();
    assert(/collationnement correct/.test(last().text) && /121\.805/.test(last().text), last().text);
    assert.strictEqual(c.current(gate).name, 'De Gaulle Sol');

    // repoussage, roulage
    c.pilotSays('Tricolore 1204 demandons repoussage et mise en route'); await flush();
    assert(/repoussage et mise en route approuvés/.test(last().text));
    c.pilotSays('repoussage approuvé Tricolore 1204'); await flush();
    c.pilotSays('Tricolore 1204 demandons le roulage'); await flush();
    assert(/roulez point d’arrêt piste 26R/.test(last().text), last().text);
    assert.strictEqual(c.phase, 'taxi');
    c.pilotSays('roulons point d arrêt 26 droite Tricolore 1204'); await flush();

    // au point d'arrêt : passage à la Tour, trafic en finale → attente
    const e = c.depRwy;
    const hp = Object.assign({}, gate, geo.dest(e.threshold, (e.hdg + 90) % 360, 0.08), { gs: 2, engines: true, parkingBrake: false });
    t += 600000; c.tick(hp, []);
    assert(/contactez la Tour 119\.25/.test(last().text), last().text);
    assert.strictEqual(c.current(hp).name, 'De Gaulle Tour');
    const landing = Object.assign({ callsign: 'AFR1534', onGround: false, gs: 140, alt: 392 + 700 }, geo.dest(e.threshold, (e.hdg + 180) % 360, 2.5));
    t += 5000; c.pilotSays(c.suggestions().find((s) => s.intent === 'ready').text, 'ready'); c.tick(hp, [landing]); await flush();
    assert(/maintenez avant piste 26R, trafic en finale à 2.5 nautiques, Air France 1534/.test(last().text), last().text);
    c.pilotSays('maintenons avant 26 droite Tricolore 1204'); await flush();
    // l'avion a atterri et dégagé : autorisé décollage, départs IA retenus
    t += 60000; c.tick(hp, []); await flush();
    assert(/piste 26R, autorisé décollage, vent 260° 12 kt/.test(last().text), last().text);
    assert.deepStrictEqual(holds[0], { icao: 'LFPG', ms: 180000 });
    c.pilotSays('autorisé décollage 26 droite Tricolore 1204'); await flush();

    // en l'air : Départ, puis Contrôle
    t += 90000; const air = { lat: 49.03, lon: 2.40, onGround: false, gs: 180, ialt: 2500, agl: 2100, wind: { dir: 260, kt: 12 } };
    c.tick(air, []);
    assert(/contactez le Départ 133\.375, au revoir/.test(last().text), last().text);
    c.pilotSays(c.checkinText(), 'checkin'); await flush();
    assert(/identifié, montez niveau 150/.test(last().text), last().text);
    c.pilotSays('montons niveau 150 Tricolore 1204'); await flush();
    t += 300000; const climb = { lat: 48.6, lon: 2.6, onGround: false, gs: 330, ialt: 11000, agl: 10500 };
    c.tick(climb, []);
    assert(/contactez Paris Contrôle/.test(last().text), last().text);
    c.pilotSays(c.checkinText(), 'checkin'); await flush();
    assert(/Paris Contrôle/.test(last().station) && /montez niveau 350/.test(last().text), last().station + ' ' + last().text);
    c.pilotSays('montons niveau 350 Tricolore 1204'); await flush();

    // palier : rappel près de MTL, demande, trafic au-dessus puis autorisé
    t += 1800000; const cruise = { lat: 46.85, lon: 4.10, onGround: false, gs: 450, ialt: 35000, agl: 34000 };
    c.tick(cruise, []);
    assert(/à l’approche de MTL, vous pouvez demander le niveau 370/.test(last().text), last().text);
    assert.deepStrictEqual(c.view().stepOffer, { fix: 'MTL', fl: 370 }, 'palier proposé visible pour le copilote');
    assert.strictEqual(c.view().clearedFt, 35000);
    const above = Object.assign({ callsign: 'EZY12', onGround: false, gs: 450, alt: 36000 }, geo.dest(cruise, 90, 4));
    c.tick(cruise, [above]);
    c.pilotSays('Tricolore 1204, demandons niveau 370'); await flush();
    assert(/maintenez, trafic Easy 12/.test(last().text), last().text);
    c.tick(cruise, []); t += 130000; c.tick(cruise, []); await flush();
    assert(/montez niveau 370/.test(last().text), last().text);
    c.pilotSays('montons 370 Tricolore 1204'); await flush();
    assert.strictEqual(c.stepIdx, 1);
    assert.strictEqual(c.view().clearedFt, 37000, 'niveau autorisé lu par le copilote');
    assert.strictEqual(c.view().stepOffer, null);

    // descente, approche, tour
    t += 600000; const tod = Object.assign({ onGround: false, gs: 450, ialt: 37000, agl: 36800 }, c.plan.fixes.find(p => p.ident === 'TOD'));
    c.tick(tod, []);
    // en arrivant dans le secteur de Marseille : passage au centre suivant, puis la descente
    assert(/contactez Marseille Contrôle/.test(last().text), last().text);
    c.pilotSays(c.checkinText(), 'checkin'); await flush();
    t += 100000; c.tick(tod, []); await flush();
    assert(/descendez à votre discrétion niveau 90, attendez l’arrivée ARLES1M, piste 31R/.test(last().text), last().text);
    c.pilotSays('descendons niveau 90, piste 31 droite, Tricolore 1204'); await flush();
    t += 600000; const des = Object.assign({ onGround: false, gs: 300, ialt: 15000, agl: 14900 }, geo.dest(LFML, 340, 40));
    c.tick(des, []);
    assert(/contactez Provence Approche 120\.2|contactez Marseille Approche 120\.2/.test(last().text), last().text);
    c.pilotSays(c.checkinText(), 'checkin'); await flush();
    assert(/attendez approche ILS piste 31R/.test(last().text), last().text);
    c.pilotSays('ILS 31 droite Tricolore 1204'); await flush();
    const a = c.arrRwy;
    t += 400000; const app = Object.assign({ onGround: false, gs: 170, ialt: 3000, agl: 2900 }, geo.dest(a.threshold, (a.hdg + 180) % 360, 9));
    c.tick({...app,hdg:(a.hdg+180)%360}, []);
    assert(!c.flags.ilsPending,'pas de clairance ILS sur un cap opposé');
    const intercept = {...app,...geo.dest(geo.dest(a.threshold,(a.hdg+180)%360,16),(a.hdg+90)%360,3),hdg:a.hdg,magHdg:a.hdg-2};
    c.tick(intercept,[]);
    assert(/prenez le cap \d{3}, interceptez le localizer, maintenez votre altitude/.test(last().text),last().text);
    c.pilotSays(c.readbackText(),'readback'); await flush();
    t += 5000;
    c.tick(app, []);
    assert(/autorisé approche ILS piste 31R/.test(last().text), last().text);
    c.pilotSays('autorisé approche ILS 31 gauche Tricolore 1204'); await flush();
    assert(c.flags.ilsPending && c.expect);
    c.pilotSays(c.readbackText(), 'readback'); await flush();
    t += 5000; c.tick(app, []);
    assert(/contactez la Tour 118\.1/.test(last().text), last().text);
    // la piste est occupée : continuez, puis remise de gaz
    const onRwy = Object.assign({ callsign: 'RYR9', onGround: true, gs: 5, alt: 74 }, a.center);
    c.pilotSays(c.checkinText(), 'checkin'); c.tick(app, [onRwy]); await flush();
    assert(/continuez l’approche, piste occupée/.test(last().text), last().text);
    t += 120000; const short = Object.assign({ onGround: false, gs: 140, ialt: 300, agl: 230 }, geo.dest(a.threshold, (a.hdg + 180) % 360, 0.6));
    c.tick(short, [onRwy]);
    assert(/remettez les gaz/.test(last().text), last().text);
    assert.strictEqual(c.phase, 'approach');
    // Confirmer la remontée et quitter l'axe avant de rejouer l'approche.
    t += 120000; c.tick({...app,...geo.dest(a.threshold,a.hdg,2),hdg:a.hdg}, []);
    assert.equal(c.station,'approach');
    c.pilotSays(c.checkinText(), 'checkin'); await flush();
    assert(/attendez une nouvelle approche/.test(last().text),last().text);
    t += 5000; c.tick({...app,hdg:a.hdg}, []);
    t += 5000; c.tick({...app,hdg:a.hdg}, []);
    assert(/autorisé approche ILS piste 31R/.test(last().text), last().text);
    c.pilotSays(c.readbackText(), 'readback'); await flush();
    t += 5000; c.tick(app, []);
    c.pilotSays(c.checkinText(), 'checkin'); await flush();
    assert(/piste 31R, autorisé atterrissage/.test(last().text), last().text);
    c.pilotSays('autorisé atterrissage 31 droite Tricolore 1204'); await flush();
    // au sol : dégagement, Sol, parking
    t += 120000; const rolled = Object.assign({ onGround: true, gs: 20, ialt: 74, agl: 0, engines: true }, a.center);
    c.tick(rolled, []); c.tick(rolled, []);
    assert(/dégagez dès que possible, contactez le Sol 121\.6/.test(last().text), last().text);
    c.pilotSays(c.checkinText(), 'checkin'); await flush();
    assert(/roulez vers votre poste de stationnement, bienvenue à Marseille/.test(last().text), last().text);
    const parked = Object.assign({ onGround: true, gs: 0, ialt: 74, agl: 0, engines: false, parkingBrake: true }, LFML);
    t += 300000; c.tick(parked, []); t += 30000; c.tick(parked, []);
    assert.strictEqual(c.phase, 'parking', 'sans poste connu de la scène, aucun état arrivé automatique');
    assert(out.filter((m) => m.kind === 'atc').length >= 20);
  });

  await test('Paris–Bordeaux : point de descente et restrictions CNA2L', async () => {
    let now = 100000;
    const c = new Controller({ delay: 0, copilotDelay: 0, speechMsPerChar: 0, now: () => now, settings: { copilotMode: true } });
    const pos = (lat, ialt = 32000) => ({ lat, lon: -0.5, ialt, agl: ialt - 180, gs: 320, onGround: false });
    const lfbd = { ...pos(44.83), icao: 'LFBD', runway: '23', alt: 166 };
    const fixes = [
      { ident: 'TOD', stage: 'DES', lat: 46.7, lon: -0.5, alt: 32000 },
      ...[['CNA', 45.65, 16000], ['BD011', 45.46, 7000], ['BD002', 45.16, 11000], ['VAGNA', 45.05, 10000]].map(([ident, lat, alt]) =>
        ({ ident, lat, lon: -0.5, alt, stage: 'DES', via: 'CNA2L', sidstar: true }))
    ];
    c.setPlan({ callsign: 'LAT1204', origin: { ...pos(49), icao: 'LFPG' }, dest: lfbd, star: 'CNA2L', fixes, initialFl: 320, steps: [] });
    c.setAirports(LFPG, lfbd);
    c.phase = 'cruise'; c.station = 'center'; c.centerCur = 'Bordeaux'; c.centerChannel = 130.230; c.centerAt = now; c.clearedFt = 32000;
    let out = []; c.on('tx', m => out.push(m));
    c.tick(pos(47.1), []); // à 24 NM du T/D, trop tôt et loin de la première contrainte
    assert.strictEqual(c.clearedFt, 32000);
    c.tick(pos(46.71), []);
    assert.strictEqual(c.clearedFt, 20000, 'FL200 MAX, distinct des 16 000 pieds calculés dans le navlog');
    assert.match(out.at(-1).text, /niveau 200.*franchissez CNA/);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert(out.some(m => m.byCopilot && /niveau 200/.test(m.text)));
    now += 90000;
    c.tick(pos(45.75,20000), []);
    assert.strictEqual(c.clearedFt, 20000, 'la contrainte précédente reste active jusqu’au point');
    now += 90000;
    c.tick(pos(45.63,20000), []);
    assert.strictEqual(c.clearedFt, 8000, 'minimum publié à BD011, malgré 7 000 pieds dans SimBrief');
    c.arrRwy = { name: '05' };
    assert.strictEqual(c.descentTarget(), null, 'STAR du plan désactivée après changement de piste');
  });

  await test('hors route connue, aucune altitude de descente estimée', () => {
    const c = new Controller({ delay: 0 });
    const plan = simbrief.parse({ ...OFP, navlog: { fix: [] } });
    c.setPlan(plan); c.setAirports(LFPG, LFML);
    c.phase = 'cruise'; c.station = 'center'; c.centerCur = 'Marseille'; c.clearedFt = 28000;
    c.lastUser = { ...geo.dest(LFML, 90, 90), ialt: 28000, onGround: false };
    const reply = c.giveDescent(true);
    assert.match(reply.text, /maintenez votre niveau/);
    assert.strictEqual(c.clearedFt, 28000);
    assert.strictEqual(c.phase, 'cruise');
  });

  await test('Manchester : descente en route au T/D sans altitude de STAR exploitable', () => {
    const c = new Controller({ delay: 0 });
    const pos = (lat, ialt = 34000) => ({ lat, lon: -2.27, ialt, onGround: false });
    const egcc = { ...pos(53.35), icao: 'EGCC', runway: '23R', alt: 257 };
    const fixes = [
      { ...pos(51.5), ident: 'TOD', stage: 'DES', alt: 34000 },
      { ...pos(52.4), ident: 'DAYNE', stage: 'DES', alt: 10000, sidstar: true }
    ];
    c.setPlan({ callsign: 'LAT5256', origin: { ...pos(49), icao: 'LFPG' }, dest: egcc, fixes, initialFl: 340, steps: [] });
    c.setAirports(LFPG, egcc);
    c.phase = 'cruise'; c.station = 'center'; c.centerCur = 'London'; c.clearedFt = 34000;
    c.arrRwy = { name: '23L' };
    c.lastUser = pos(51.3);
    assert.strictEqual(c.descentTarget(), null, 'ne pas commencer avant le T/D');
    c.lastUser = pos(51.5);
    assert.match(c.giveDescent(true).text, /descend.*flight level 300/i);
    assert.strictEqual(c.clearedFt, 30000);
    assert.strictEqual(c.phase, 'descent');
    c.station = 'approach';
    assert.strictEqual(c.descentTarget(), null, 'ce mécanisme ne crée pas de clairance d’approche');
  });

  await test('départ Manchester : la clairance 23R reste la piste du roulage et du décollage', () => {
    const egcc = { icao: 'EGCC', name: 'Manchester', lat: 53.35, lon: -2.27, alt: 257,
      runways: [
        { lat: 53.36, lon: -2.27, hdg: 230, lengthM: 3048, primary: '23R', secondary: '05L' },
        { lat: 53.34, lon: -2.28, hdg: 230, lengthM: 3050, primary: '23L', secondary: '05R' }
      ], freqs: [] };
    const plan = { callsign: 'LAT5324', origin: { ...egcc, runway: '23R' }, dest: LFPG, fixes: [], initialFl: 300, steps: [] };
    const c = new Controller({ delay: 0 });
    const map = [], out = [];
    c.on('map', (m) => map.push(m)); c.on('tx', (m) => out.push(m));
    c.setPlan(plan);
    c.setAirports(egcc, LFPG);
    // Forecasts disagree after Delivery. Stub just the runway-selection layer.
    let estimate = '23R';
    const chooseFor = RW.chooseFor;
    RW.chooseFor = (role, data, ...rest) => role === 'dep' ? RW.ends(data.runways).find(r => r.name === estimate) :
      chooseFor(role, data, ...rest);
    try {
      c.giveClearance();
      assert.match(out.at(-1).text, /runway 23R/);
      estimate = '23L';
      c.runways();
      assert.strictEqual(c.depRwy.name, '23R');
      c.expect = null;
      c.givePushback();
      c.expect = null;
      assert.match(c.giveTaxi().text, /runway 23R/);
      assert.match(map.at(-1), /LAT5324, taxi to holding point runway 23R/);
      c.expect = null;
      c.phase = 'holding';
      assert.match(c.tryTakeoff(true).text, /runway 23R, cleared for takeoff/);
    } finally { RW.chooseFor = chooseFor; }

    const closed = new Controller({ delay: 0 });
    const noRoute = [];
    closed.on('map', (m) => noRoute.push(m));
    closed.setPlan(plan); closed.setAirports(egcc, LFPG);
    closed.giveClearance(); closed.expect = null;
    closed.setSettings({ closed: '05L' }); // la fermeture vaut dans les deux sens
    assert.match(closed.givePushback().text, /runway 23R closed/);
    assert.match(closed.giveTaxi().text, /runway 23R closed/);
    assert.strictEqual(closed.phase, 'cleared');
    assert.deepStrictEqual(noRoute, []);
    closed.phase = 'holding';
    assert.match(closed.tryTakeoff(true).text, /hold position.*runway 23R closed/);
    assert.strictEqual(closed.phase, 'holding');
    closed.phase = 'cleared';
    closed.expect = null;
    const amended = [];
    closed.on('tx', (m) => amended.push(m));
    closed.giveClearance();
    assert.match(amended.at(-1).text, /no departure runway confirmed/);
    assert.equal(closed.clearanceDeparture, null);
    assert(closed.setRunwayChoice('dep',closed.runwayChoiceFlight(),'23L').ok);
    closed.giveClearance();
    assert.match(amended.at(-1).text, /runway 23L/);
    assert.strictEqual(closed.clearanceDeparture.rwy, '23L');
  });

  await test('arrivée CDG : pas de changement de piste par le vent, même sans piste au plan', () => {
    const apt = { ...LFPG, ilsRunways: ['27R','26L','09L'], runways: [
      { lat: 49.0255, lon: 2.5570, hdg: 90, lengthM: 4200, primary: '09L', secondary: '27R' },
      { lat: 48.9960, lon: 2.5610, hdg: 90, lengthM: 4200, primary: '08R', secondary: '26L' },
    ] };
    let t = Date.UTC(2026, 11, 16, 15, 19);
    const c = new Controller({ delay: 0, now: () => t });
    const out = [];
    c.on('tx', m => out.push(m));
    c.setPlan({ callsign: 'LAT5324', origin: { ...LFML, runway: '31R' }, dest: { ...apt, runway: '27R' }, star: 'BIBA9W', initialFl: 330, fixes: [], steps: [] });
    c.setAirports(LFML, apt);
    c.phase = 'cruise'; c.station = 'center'; c.centerCur = 'London';
    const user = { gs: 420, ialt: 24000 };
    c.runways();
    assert(c.announceArrival(user, 70));
    assert.match(out.at(-1).text, /BIBA9W.*27R/);
    c.setMetar('LFPG', { wind: { dir: 90, kt: 12 } });
    t += 180000;
    c.runways();
    assert.equal(c.announceArrival(user, 70), false);
    assert.equal(c.arrRwy.name, '27R');
    c.setSettings({ closed: '09L' });
    c.runways();
    assert.equal(c.arrRwy, null, 'aucune autre piste déduite du vent après fermeture');
    assert(c.setRunwayChoice('arr',c.runwayChoiceFlight(),'26L').ok);
    assert.equal(c.arrRwy.name, '26L');
    assert(c.announceArrival(user, 70));
    assert.match(out.at(-1).text, /26L/);
  });

  await test('les autres avions parlent sur la fréquence de la Tour', async () => {
    let t = Date.UTC(2026, 11, 11, 16, 0);
    const c = new Controller({ delay: 0, now: () => t });
    const out = []; c.on('tx', (m) => out.push(m));
    c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG, LFML);
    const gate = { lat: 49.0040, lon: 2.5710, onGround: true, gs: 0, ialt: 392, agl: 0, wind: { dir: 260, kt: 12 } };
    c.tick(gate, []); c.phase = 'holding'; c.station = 'tower'; c.stationAptKey = 'dep';
    const e = c.depRwy;
    const lining = Object.assign({ callsign: 'AFR1534', onGround: true, gs: 5, alt: 392 }, geo.dest(e.threshold, e.hdg, 0.1));
    t += 60000; c.tick(gate, [lining]);
    const ai = out.filter((m) => m.kind === 'atc-ai' || m.kind === 'ai');
    assert.strictEqual(ai.length, 2);
    assert.match(ai[0].text, /Air France 1534, sur la piste 26R/);
    assert.match(ai[1].text, /Air France 1534, reçu/);
    assert.doesNotMatch(ai.map(m=>m.text).join(' '), /autorisé/);
    t += 5000; c.tick(gate, [lining]);
    assert.strictEqual(out.length, 2, 'pas de répétition');
  });

  await test('ATIS : lettre, météo, pistes fermées, METAR', () => {
    const ATIS = require('../src/atis');
    const { parse } = require('../src/metar');
    const m = parse({ icaoId: 'LFML', reportTime: '2026-12-11 16:30:00', temp: 9, dewp: 3, wdir: 320, wspd: 18, wgst: 28, visib: '6+', altim: 1018,
      clouds: [{ cover: 'BKN', base: 3500 }], rawOb: 'LFML 111630Z 32018G28KT 9999 BKN035 09/03 Q1018' });
    assert.strictEqual(m.qnh, 1018); assert.strictEqual(m.wind.dir, 320); assert.strictEqual(m.wind.gust, 28); assert.strictEqual(m.visKm, 10); assert(!m.cavok);
    const a = ATIS.build({ lang: 'fr', name: 'Marseille', letter: 'Bravo', now: Date.UTC(2026, 11, 11, 16, 30), arrRwy: '31R', closed: ['13L/31R'], wx: m });
    assert(/Ici Marseille, information Bravo, enregistrée à 16 heures 30 UTC, piste en service 31R, piste 13L\/31R fermée, vent 320 degrés, 18 nœuds, rafales 28 nœuds/.test(a.text), a.text);
    assert(/nuages fragmentés à 3500 pieds, température 9, point de rosée 3, QNH 1018, accusez réception de l’information Bravo/.test(a.text), a.text);
    assert(/QNH un zéro un huit/.test(a.say));
    const e = ATIS.build({ lang: 'en', name: 'Heathrow', letter: 'X-ray', now: 0, depRwy: '27R', wx: { wind: { kt: 1 }, cavok: true, temp: -2, qnh: 1009 } });
    assert(/Heathrow information X-ray, time 0000, runway in use 27R, wind calm, CAVOK, temperature -2, QNH 1009/.test(e.text), e.text);
    assert(/minus 2/.test(e.say));
    assert.strictEqual(ATIS.letterIn('Prévol, Tricolore 1204, avec l’information Bravo, demandons la clearance'), 'Bravo');
    assert.strictEqual(ATIS.letterIn('with information x-ray'), 'X-ray');
    assert.strictEqual(ATIS.letterIn('information C'), 'Charlie');
    const L = new ATIS.Letters();
    const l1 = L.get('LFPG', 0, '26R'); assert.strictEqual(L.get('LFPG', 1000, '26R'), l1);
    assert.notStrictEqual(L.get('LFPG', 2000, '08L'), l1, 'la lettre change avec la piste');
    assert.notStrictEqual(L.get('LFPG', 3600000 * 2, '08L'), L.get('LFPG', 2000, '08L'), 'et avec l’heure');
  });

  await test('clearance : information rappelée si le pilote ne l’annonce pas', async () => {
    let t = Date.UTC(2026, 11, 11, 16, 0);
    const c = new Controller({ delay: 0, now: () => t });
    const out = []; c.on('tx', (m) => out.push(m));
    c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG, LFML);
    const gate = { lat: 49.0040, lon: 2.5710, onGround: true, gs: 0, ialt: 392, agl: 0, wind: { dir: 260, kt: 12 }, wx: { temp: 8, qnh: 1013, visKm: 10 }, simTime: t };
    c.tick(gate, []);
    const a = c.heardAtis('dep');
    assert(/information/.test(a.text) && /QNH 1013/.test(a.text) && /piste en service 26R/.test(a.text), a.text);
    const flush = () => new Promise((r) => setTimeout(r, 5));
    const s = c.suggestions().find((x) => x.intent === 'clearance');
    assert(s.text.includes('avec l’information ' + a.letter), s.text);
    c.pilotSays(s.text, 'clearance'); await flush();
    assert(/^Tricolore 1204, autorisé Marseille/.test(out[out.length - 1].text), 'lettre annoncée : pas de rappel');
    const c2 = new Controller({ delay: 0, now: () => t }); const o2 = []; c2.on('tx', (m) => o2.push(m));
    c2.setPlan(simbrief.parse(OFP)); c2.setAirports(LFPG, LFML); c2.tick(gate, []);
    c2.pilotSays('Prévol, Tricolore 1204, demandons la clearance'); await flush();
    assert(/^Tricolore 1204, information [A-Z][a-z-]+ en vigueur, QNH 1013, autorisé Marseille/.test(o2[o2.length - 1].text), o2[o2.length - 1].text);
  });

  await test('nouveau plan après un vol : on repart du prévol de l\'aéroport de départ', async () => {
    const c = new Controller({ delay: 0 });
    c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG, LFML);
    c.phase = 'taxi_in'; c.station = 'ground'; c.stationAptKey = 'arr'; // fin du vol précédent, au sol à l'arrivée
    const OFP2 = JSON.parse(JSON.stringify(OFP)); OFP2.general.flight_number = '1063'; OFP2.atc.callsign = 'LAT1063';
    OFP2.origin = OFP.destination; OFP2.destination = OFP.origin;
    c.setPlan(simbrief.parse(OFP2)); c.setAirports(LFML, LFPG);
    const st = c.current();
    assert.strictEqual(c.station, 'clearance');
    assert.strictEqual(st.apt, 'LFML', 'prévol de l\'aéroport de départ, pas de l\'arrivée : ' + st.name);
  });

  await test('mode copilote : collationnements, présentations et palier automatiques', async () => {
    let t = Date.UTC(2026, 11, 11, 16, 0);
    const c = new Controller({ delay: 0, copilotDelay: 0, speechMsPerChar: 0, now: () => t, settings: { copilotMode: true } });
    const out = []; c.on('tx', (m) => out.push(m));
    c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG, LFML);
    const gate = { lat: 49.0040, lon: 2.5710, onGround: true, gs: 0, ialt: 392, agl: 0, wind: { dir: 260, kt: 12 }, wx: { temp: 8, qnh: 1013, visKm: 10 }, simTime: t };
    c.tick(gate, []);
    const flush = () => new Promise((r) => setTimeout(r, 20));
    // à la porte : rien d'automatique tant que le pilote n'a pas demandé la clearance
    c.say('clearance', 'dep', ['bonjour']); await flush();
    assert(!out.some((m) => m.byCopilot), 'pas de réponse avant la demande de clearance');
    c.pilotSays(c.suggestions().find((x) => x.intent === 'clearance').text, 'clearance'); await flush(); await flush();
    const rb = out.find((m) => m.byCopilot);
    assert(rb && /26R/.test(rb.text) && new RegExp(c.squawk).test(rb.text), 'collationnement de la clearance par le copilote : ' + (rb && rb.text));
    assert(/26 droite/.test(rb.say) && !/26R/.test(rb.say), 'prononcé « 26 droite » : ' + rb.say);
    assert(/collationnement correct/.test(out.filter((m) => m.kind === 'atc').pop().text));
    // en croisière : présentation sur la nouvelle fréquence et demande du palier proposé
    c.phase = 'climb'; c.station = 'departure'; c.stationAptKey = 'dep'; c.clearedLevel = 150;
    t += 600000; const climb = { lat: 48.6, lon: 2.6, onGround: false, gs: 330, ialt: 11000, agl: 10500 };
    c.tick(climb, []); await flush(); await flush(); await flush();
    assert(out.some((m) => m.byCopilot && /Paris Contrôle/.test(m.station)), 'présentation automatique au Contrôle');
    assert(/montez niveau 350/.test(out.filter((m) => m.kind === 'atc').pop().text));
    await flush(); await flush();
    assert(out.filter((m) => m.byCopilot).pop().text.includes('350'), 'collationnement du niveau 350');
    t += 1800000; const cruise = { lat: 46.85, lon: 4.10, onGround: false, gs: 450, ialt: 35000, agl: 34000 };
    c.tick(cruise, []); await flush(); await flush(); await flush(); await flush();
    assert(out.some((m) => m.byCopilot && /demandons niveau 370/.test(m.text)), 'palier demandé par le copilote');
    assert.strictEqual(c.clearedFt, 37000);
  });

  await test('LFBD : transfert et premier contact avec Aquitaine Approche', async () => {
    const c = new Controller({ delay: 0, copilotDelay: 0, speechMsPerChar: 0, settings: { copilotMode: true } });
    const lfbd = { icao: 'LFBD', name: 'Bordeaux Mérignac', lat: 44.8283, lon: -0.7156, runways: [], freqs: [
      { type: 'tower', mhz: 118.305, name: 'MERIGNAC TOUR' },
      { type: 'approach', mhz: 121.205, name: 'MÉRIGNAC APPROCHE' },
      { type: 'approach', mhz: 129.880, name: 'BORDEAUX APPROACH' }
    ] };
    const plan = simbrief.parse(OFP);
    plan.dest = { icao: 'LFBD', runway: '23', lat: lfbd.lat, lon: lfbd.lon };
    c.setPlan(plan);
    c.setAirports(LFPG, lfbd);
    assert.strictEqual(c.stationInfo('tower', 'arr').name, 'Mérignac Tour');
    assert.strictEqual(c.stationInfo('approach', 'arr').name, 'Aquitaine Approche');

    c.phase = 'descent'; c.station = 'center'; c.centerCur = 'Bordeaux';
    const out = [];
    c.on('tx', m => out.push(m));
    c.tick({ lat: 45.36, lon: -0.70, ialt: 10000, agl: 9800, onGround: false, gs: 250 }, []);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.match(out[0].text, /contactez Aquitaine Approche 129\.88/);
    const checkin = out.find(m => m.kind==='me' && m.byCopilot && m.text.startsWith('Aquitaine Approche,'));
    assert.doesNotMatch(checkin?.text || '',/bonjour|bonsoir/);
    assert.strictEqual(checkin.station, 'Aquitaine Approche');
    assert.strictEqual(checkin.freq, 129.880);
    assert.strictEqual(c.phase, 'approach');

    lfbd.freqs.pop();
    for (const [mhz, name, expected] of [
      [119.275, '', 'Aquitaine Approche'], [129.875, '', 'Aquitaine Approche'],
      [121.200, '', 'Mérignac Approche'], [121.205, 'BORDEAUX APP', 'Mérignac Approche'],
      [120.0, 'AQUITAINE APPROACH', 'Aquitaine Approche'], [120.0, 'APPROACH', 'Mérignac Approche']
    ]) {
      lfbd.freqs[1] = { type: 'approach', mhz, name };
      const station = c.stationInfo('approach', 'arr');
      assert.strictEqual(station.name, expected);
      assert.strictEqual(station.freq, mhz);
    }
    c.setSettings({ lang: 'en' });
    lfbd.freqs[1] = { type: 'approach', mhz: 119.275, name: '' };
    assert.strictEqual(c.stationInfo('approach', 'arr').name, 'Aquitaine Approach');
  });

  await test('LAT5324 : CDG 27R descend du FL130 vers l’IF publié puis autorise l’ILS', async () => {
    const approach = require('../src/approach');
    const cdg = { ...LFPG, runways: [{ lat: 49.02, lon: 2.56, hdg: 265.4, lengthM: 4200, primary: '27R', secondary: '09L' }] };
    const plan = { callsign: 'LAT5324', origin: { icao: 'EGCC', lat: 53.35, lon: -2.27 }, dest: { ...cdg, runway: '27R' }, initialFl: 300, fixes: [], steps: [] };
    const c = new Controller({ delay: 0, settings: { lang: 'fr' } });
    c.setPlan(plan); c.setAirports(plan.origin, cdg); c.runways();
    c.phase = 'approach'; c.station = 'approach'; c.stationAptKey = 'arr';
    c.clearedFt = 13000; c.clearedLevel = 130;
    const rwy = c.arrRwy;
    const at = (nm, ialt) => ({ ...geo.dest(rwy.threshold, (rwy.hdg + 180) % 360, nm),
      ialt, agl: ialt - 391, gs: 210, hdg: rwy.hdg, magHdg: 264, onGround: false });
    const out = [];
    c.on('tx', m => out.push(m));
    c.tick(at(42,13000), []);
    assert.match(out.at(-1).text, /descendez à 5000 ft/);
    assert.strictEqual(c.clearedFt, 5000);
    const pending = c.expect;
    c.handle(pilot.parse('Confirmez le niveau autorisé'));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.match(out.at(-1).text, /clairance en vigueur.*5000 ft/);
    assert.strictEqual(c.expect, pending, 'une question de confirmation ne remplace pas le collationnement');
    c.expect = null;
    c.tick(at(22,8000), []);
    assert(!c.flags.ilsPending && !c.flags.ilsReady, 'aucune autorisation ILS trop haut');
    c.tick(at(22,5000), []);
    assert.match(out.at(-1).text, /autorisé approche ILS piste 27R.*5000 ft/);
    const p = approach.ilsProfile('LFPG', '27R');
    assert.strictEqual(approach.interceptAltitude(p, { ahead: 22, cross: 0, heading: 0 }, { ialt: 13000 }), null);
    assert(!approach.readyForIls(p, { ahead: 15, cross: 0, heading: 0 }, { ialt: 5000 }));
    assert.strictEqual(pilot.parse('confirm assigned flight level').intent, 'confirmlevel');
  });

  await test('Bordeaux ILS 23 : paliers d’interception et collationnement de Max', async () => {
    let now = 100000;
    const c = new Controller({ delay: 0, copilotDelay: 0, speechMsPerChar: 0, now: () => now, settings: { copilotMode: true } });
    const lfbd = { icao: 'LFBD', lat: 44.829, lon: -0.714, alt: 166, ilsRunways: ['23'],
      runways: [{ lat: 44.828, lon: -0.723, hdg: 225, lengthM: 3100, widthM: 45, primary: '23', secondary: '05' }],
      freqs: [{ type: 'approach', mhz: 119.275, name: 'AQUITAINE APPROACH' },
        { type: 'tower', mhz: 118.305, name: 'AQUITAINE TOWER' }, { type: 'ground', mhz: 121.730, name: 'AQUITAINE GROUND' }] };
    c.setPlan({ callsign: 'LAT5799', origin: LFPG, dest: { ...lfbd, runway: '23' }, initialFl: 290, fixes: [], steps: [] });
    c.setAirports(LFPG, lfbd); c.runways();
    c.phase = 'descent'; c.station = 'center'; c.centerCur = 'Bordeaux'; c.centerChannel = 130.230; c.clearedFt = 9000;
    const rwy = c.arrRwy;
    const out = []; c.on('tx', m => out.push(m));
    const at = (nm, ialt, side = 0, hdg = 225) => {
      const along = geo.dest(rwy.threshold, 45, nm);
      return { ...(side ? geo.dest(along, 315, side) : along), ialt, agl: ialt - 166, gs: 190,
        hdg, magHdg: hdg, onGround: false };
    };
    // Windows peut traiter une chaîne de timers à 0 ms en plusieurs passages.
    // Attendre l’état attendu, pas une durée présumée, sans toucher au moteur.
    const until = async (ready, description) => {
      const deadline = Date.now() + 2000;
      while (!ready() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      assert(ready(), description);
    };
    c.tick(at(40,9000), []);
    await until(() => c.phase === 'approach' && !c.flags.needCheckin && !c.expect && out.some(m => m.byCopilot && m.station === 'Aquitaine Approche'), 'premier contact approche');
    assert(out.some(m => /contactez Aquitaine Approche 119.275/.test(m.text)));
    assert(out.some(m => m.byCopilot && m.station === 'Aquitaine Approche'));
    now += 5000;
    c.tick(at(32,9000), []);
    await until(() => !c.expect && out.some(m => m.byCopilot && /descendons à 5000 ft/i.test(m.text)), 'collationnement de la descente à 5000 ft');
    assert.match(out.find(m => /descendez à 5000 ft/.test(m.text)).text, /attendez le guidage ILS/);
    assert(out.some(m => m.byCopilot && /descendons à 5000 ft/i.test(m.text)));
    now += 50000;
    c.tick(at(20,5000,2), []);
    await until(() => !c.expect && out.some(m => m.byCopilot && /descendons à 3000 ft/i.test(m.text)), 'collationnement du vecteur et des 3000 ft');
    assert(out.some(m => /prenez le cap.*descendez à 3000 ft/.test(m.text)));
    assert(out.some(m => m.byCopilot && /descendons à 3000 ft/i.test(m.text)));
    now += 5000;
    c.tick(at(17,4300), []);
    assert(!c.flags.ilsReady, 'attendre l’altitude d’interception');
    c.tick(at(17,3000,0,45), []);
    assert(!c.flags.ilsReady, 'refuser une arrivée sur le cap opposé');
    c.tick(at(17,3000), []);
    await until(() => c.flags.ilsReady, 'autorisation ILS collationnée');
    assert(c.flags.ilsReady);
    assert(out.some(m => m.byCopilot && /maintenons 3000 ft/.test(m.text) && /3 mille pieds/.test(m.say)));
    now += 5000;
    c.tick(at(10,3000), []);
    await until(() => out.some(m => m.byCopilot && m.station === 'Mérignac Tour'), 'premier contact tour');
    assert(out.some(m => /contactez la Tour 118.305/.test(m.text)));
    assert(out.some(m => m.byCopilot && m.station === 'Mérignac Tour'));
    assert.strictEqual(c.stationInfo('ground','arr').name, 'Mérignac Sol');
  });

  await test('liaison copilote : état et demande de palier', async () => {
    const http = require('http');
    const { Liaison, PORT } = require('../src/liaison');
    let t = Date.UTC(2026, 11, 11, 16, 0);
    const c = new Controller({ delay: 0, now: () => t });
    const out = []; c.on('tx', (m) => out.push(m));
    c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG, LFML);
    c.phase = 'cruise'; c.station = 'center'; c.clearedLevel = 350; c.clearedFt = 35000; c.flags.step0 = true;
    c.lastUser = { lat: 46.85, lon: 4.10, onGround: false, gs: 450, ialt: 35000, agl: 34000 };
    const L = new Liaison({ ctl: c, version: 'test' });
    L.start(); await new Promise((r) => setTimeout(r, 100));
    const req = (method, path, body, headers) => new Promise((res, rej) => {
      const r = http.request({ host: '127.0.0.1', port: PORT, path, method, headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}) }, (x) => {
        let d = ''; x.on('data', (k) => { d += k; }); x.on('end', () => res({ code: x.statusCode, json: JSON.parse(d) }));
      });
      r.on('error', rej); r.end(body ? JSON.stringify(body) : undefined);
    });
    try {
      const e = await req('GET', '/copilote/etat');
      assert.strictEqual(e.code, 200);
      assert.strictEqual(e.json.clearedFt, 35000);
      assert.deepStrictEqual(e.json.stepOffer, { fix: 'MTL', fl: 370 });
      assert(L.connected, 'copilote vu comme relié');
      const d = await req('POST', '/copilote/demande', { kind: 'level', fl: 370 });
      assert.strictEqual(d.code, 200);
      await new Promise((r) => setTimeout(r, 10));
      assert(out.some((m) => m.kind === 'me' && /demandons niveau 370/.test(m.text)), 'demande du copilote envoyée');
      assert(/montez niveau 370/.test(out[out.length - 1].text), out[out.length - 1].text);
      assert.strictEqual((await req('GET', '/copilote/etat')).json.clearedFt, 37000);
      assert.strictEqual((await req('GET', '/copilote/etat', null, { Origin: 'https://exemple.com' })).code, 403, 'pages web refusées');
    } finally { L.stop(); }
  });

  await test('repoussage : sens donné vers la piste de départ', async () => {
    const c = new Controller({ delay: 0 });
    const out = []; c.on('tx', (m) => out.push(m));
    c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG, LFML);
    c.phase = 'cleared';
    // piste au nord-est de l'avion, avion garé nez au sud : poussé pour finir face à l'est
    c.depRwy = { name: '09L', hdg: 90, threshold: { lat: 49.03, lon: 2.6 } };
    c.lastUser = { lat: 49.0, lon: 2.55, hdg: 180, onGround: true, gs: 0 };
    c.givePushback();
    assert(/repoussage et mise en route approuvés, face à l’est/.test(out[out.length - 1].text), out[out.length - 1].text);
    c.lastUser.hdg = 90; // nez à l'est, piste au nord : face au nord
    assert.strictEqual(c.pushDirection('fr'), 'face au nord');
    assert.strictEqual(c.pushDirection('en'), 'facing north');
    c.lastUser.hdg = null; assert.strictEqual(c.pushDirection('fr'), null, 'sans cap : pas de sens');
  });

  await test('roulage : itinéraire par les taxiways (via) et poste libre à l’arrivée', async () => {
    const { TaxiNet } = require('../src/taxi');
    const RWm = require('../src/runways');
    const ref = { lat: 43.6, lon: 1.36 };
    const rwy = { lat: ref.lat, lon: ref.lon, hdg: 0, lengthM: 3000, widthM: 45, primary: '36', secondary: '18' };
    const pts = [[200, 1500], [200, 500], [200, -500], [200, -1500], [80, -1500, 2], [0, -1500], [0, 1500], [400, 1000]];
    const raw = (swap, linked = true) => ({ lat: ref.lat, lon: ref.lon,
      points: pts.map(([x, z, t]) => (swap ? { type: t || 1, x: z, z: x } : { type: t || 1, x, z })),
      parkings: [{ type: 9, name: 13, number: 12, hdg: 90, radius: 20, ...(swap ? { x: 1000, z: 450 } : { x: 450, z: 1000 }) }],
      paths: [{ type: 1, start: 0, end: 1, nameIndex: 1 }, { type: 1, start: 1, end: 2, nameIndex: 1 }, { type: 1, start: 2, end: 3, nameIndex: 1 },
        { type: 1, start: 3, end: 4, nameIndex: 2 }, { type: 1, start: 4, end: 5, nameIndex: 2 }, { type: 2, start: 5, end: 6, nameIndex: 0, rwyName: '36' },
        { type: 1, start: 1, end: 7, nameIndex: 3 }, ...(linked ? [{ type: 3, start: 7, end: 0, nameIndex: 0 }] : [])],
      names: ['', 'T', 'S4', 'K'] });
    const end36 = RWm.ends([rwy]).find((e) => e.name === '36');
    for (const swap of [false, true]) {
      const net = new TaxiNet(raw(swap), [rwy]);
      const atGate = { lat: ref.lat + 1000 / 110540, lon: ref.lon + 400 / (111320 * Math.cos(ref.lat * Math.PI / 180)) };
      const r = net.toRunway(atGate, end36);
      assert(r, 'itinéraire trouvé (axes ' + (swap ? 'inversés' : 'normaux') + ')');
      assert.deepStrictEqual(r.via.map((v) => v.twy || v.rwy), ['K', 'T', 'S4']);
      const s = net.toStand({ lat: ref.lat - 1500 / 110540, lon: ref.lon }, () => false, 18);
      assert.strictEqual(s.stand, 'B12');
    }
    // poste sans chemin « parking » (certaines scènes) : rejoint par le point de roulage le plus proche
    const s2 = new TaxiNet(raw(false, false), [rwy]).toStand({ lat: ref.lat - 1500 / 110540, lon: ref.lon }, () => false, 18);
    assert.strictEqual(s2.stand, 'B12');
    assert.strictEqual(s2.standLinked, false);
    assert(geo.nm(s2.points.at(-1), s2.standPos) * geo.M_PER_NM > 25, 'ne pas tracer un raccord inventé vers le poste');
    // dans la clearance du sol
    const c = new Controller({ delay: 0 });
    const out = []; c.on('tx', (m) => out.push(m));
    c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG, LFML);
    c.taxiNets.set(LFPG.icao, new TaxiNet(raw(false), [rwy]));
    c.phase = 'push'; c.depRwy = end36; c.runways = () => {};
    c.lastUser = { lat: ref.lat + 1000 / 110540, lon: ref.lon + 400 / (111320 * Math.cos(ref.lat * Math.PI / 180)), onGround: true, gs: 0, hdg: 90 };
    c.giveTaxi();
    const m = out[out.length - 1];
    assert(/roulez point d’arrêt piste 36, via K, T, S4/.test(m.text), m.text);
    assert(/via Kilo, Tango, Sierra 4/.test(m.say), m.say);
    assert(c.view().taxi && c.view().taxi.points.length > 3, 'itinéraire pour la carte');
  });

  await test('Bordeaux B10 : dernière voie ≠ poste de la scène, immobilisation confirmée uniquement au vrai poste', () => {
    const { TaxiNet } = require('../src/taxi');
    const { Liaison } = require('../src/liaison');
    const arr = { icao:'LFBD', lat:44.83, lon:-0.70, runways:[], freqs:[] };
    const plac = (x,y) => ({ lat: arr.lat + y / 110540, lon: arr.lon + x / (111320 * Math.cos(arr.lat * Math.PI / 180)) });
    const raw = { ...arr, points: [{ type:1,x:0,z:0 },{ type:1,x:0,z:90 },{ type:1,x:0,z:180 }],
      parkings:[{ type:9,name:13,number:10,radius:20,x:70,z:180 }],
      paths:[{type:1,start:0,end:1,nameIndex:1},{type:1,start:1,end:2,nameIndex:1}], names:['','B'] };
    const net = new TaxiNet(raw, []);
    let now = Date.now();
    const c = new Controller({ delay:0, now:() => now });
    c.setPlan({ callsign:'LAT351', generatedAt:1, origin:{ icao:'LFPG' }, dest:arr, fixes:[], steps:[] });
    c.setAirports(null, arr);
    c.taxiNets.set('LFBD',net);
    c.phase='landed'; c.station='ground'; c.stationAptKey='arr';
    const pos = (x,y,gs=0,onGround=true) => ({ ...plac(x,y), gs, onGround, engines:false, parkingBrake:true, at:now });
    c.lastUser=pos(0,0);
    const tx = c.onCheckin();
    assert.match(tx.text, /poste B10.*raccord non vérifié/);
    const packet = new Liaison({ ctl:c }).trackerTaxiArrival();
    assert.equal(packet.stand,'B10');
    assert.equal(packet.dest,'LFBD');
    assert.equal(packet.standLinked,false);
    assert(geo.nm(packet.points.at(-1), packet.standPos)*geo.M_PER_NM>65);
    const tick = (x,y,gs,onGround) => { now += 2000; c.tick(pos(x,y,gs,onGround),[]); };
    for(let i=0;i<13;i++) tick(0,180,0,true);
    assert.equal(c.phase,'parking','l’avion arrêté à l’accès B10 n’est pas à B10');
    for(let i=0;i<13;i++) tick(70,180,5,true);
    assert.equal(c.phase,'parking','un passage en mouvement n’est pas une arrivée');
    for(let i=0;i<13;i++) tick(70,180,0,false);
    assert.equal(c.phase,'parking','pas de validation avec télémétrie en vol');
    for(let i=0;i<12;i++) tick(70,180,0,true);
    assert.equal(c.phase,'done');
    c.reset();
  });

  await test('en route : passage d’un centre de contrôle au suivant', async () => {
    const c = new Controller({ delay: 0 });
    const out = []; c.on('tx', (m) => out.push(m));
    c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG, LFML);
    c.phase = 'cruise'; c.station = 'center'; c.stationAptKey = null; c.centerCur = 'Paris'; c.centerAt = 0; c.flags.needCheckin = false;
    const u = { lat: 44.5, lon: 4.8, ialt: 36000, onGround: false, gs: 450 };
    c.lastUser = u;
    assert.strictEqual(c.centerHandoff(u), true);
    const m = out[out.length - 1];
    assert(/contactez Marseille Contrôle/.test(m.text), m.text);
    assert(/Paris/.test(m.station), 'dit par le centre actuel : ' + m.station);
    assert.strictEqual(c.centerCur, 'Marseille'); assert(c.flags.needCheckin, 'le pilote doit se présenter');
    assert(/Marseille/.test(c.current(u).name));
    // pas de va-et-vient : trop tôt pour un nouveau changement
    c.flags.needCheckin = false;
    assert.strictEqual(c.centerHandoff({ lat: 48.9, lon: 2.4 }), false);    // centre étranger : nom et langue de son pays
    assert.strictEqual(c.stationInfo('center', null, null).lang, 'fr');
    c.centerCur = 'London';
    const lon = c.stationInfo('center', null, null);
    assert.strictEqual(lon.name, 'London Control'); assert.strictEqual(lon.lang, 'en');
  });

  await test('GSX : préparer le poste donné par le sol', async () => {
    const { GsxRemote, standRegex } = require('../src/gsx');
    assert(standRegex('B12').test('Gate B 12 (Medium)') && standRegex('B12').test('Stand B-12') && !standRegex('B12').test('Gate B 120') && !standRegex('B12').test('AB12'));
    assert(standRegex('79').test('Gate 79') && !standRegex('79').test('Gate 179'));
    const picks = [];
    const mk = (gateOk) => class FakeWS {
      constructor() { setTimeout(() => this.onopen && this.onopen(), 5); }
      reply(o) { setTimeout(() => this.onmessage({ data: JSON.stringify(o) }), 5); }
      send(raw) {
        const m = JSON.parse(raw);
        if (m.type === 'subscribe') return this.reply({ type: 'snapshot', menuShown: false });
        if (m.verb === 'gate.select') return this.reply({ type: 'result', id: m.id, ok: gateOk, error: gateOk ? null : { code: 'unknown_gate' } });
        if (m.verb === 'menu.open') { this.reply({ type: 'patch', path: '/menu', value: { title: 'Select Position at LFPG', entries: ['Gate A 1', 'Gate B 12 (Medium)', 'Gate B 120'] } }); return this.reply({ type: 'patch', path: '/menuShown', value: true }); }
        if (m.verb === 'menu.pick') { picks.push(m.args.index); return this.reply({ type: 'result', id: m.id, ok: true }); }
      }
      close() {}
    };
    const g = new GsxRemote(() => {}, { WebSocket: mk(false) });
    assert.strictEqual((await g.selectStand('B12')).ok, false, 'pas encore relié');
    g.start(); await new Promise((r) => setTimeout(r, 30));
    const r = await g.selectStand('B12');
    assert(r.ok && /Gate B 12/.test(r.how), JSON.stringify(r));
    assert.deepStrictEqual(picks, [1]);
    g.stop();
    const g2 = new GsxRemote(() => {}, { WebSocket: mk(true) }); g2.start(); await new Promise((r) => setTimeout(r, 30));
    assert.deepStrictEqual(await g2.selectStand('B12'), { ok: true, how: 'commande directe' });
    g2.stop();
  });

  await test('langue : celle du poste actuel (approche de Heathrow en anglais après Paris)', async () => {
    const c = new Controller({ delay: 0 });
    c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG, { icao: 'EGLL', name: 'LONDON HEATHROW', lat: 51.47, lon: -0.46, alt: 83, runways: [], freqs: [] });
    c.station = 'center'; c.centerCur = 'Paris'; assert.strictEqual(c.lang(), 'fr');
    c.centerCur = 'London'; assert.strictEqual(c.lang(), 'en');
    c.station = 'approach'; c.stationAptKey = 'arr'; c.stationApt = 'LFPG';
    assert.strictEqual(c.lang(), 'en');
    assert.doesNotMatch(c.checkinText(), /hello|good evening/);
  });

  await test('pistes comme au vrai : une pour décoller, une pour atterrir', async () => {
    const EGLL = { icao: 'EGLL', runways: [
      { lat: 51.4775, lon: -0.4614, hdg: 90, lengthM: 3902, widthM: 50, primary: '09L', secondary: '27R' },
      { lat: 51.4647, lon: -0.4590, hdg: 90, lengthM: 3660, widthM: 50, primary: '09R', secondary: '27L' }] };
    const west = { dir: 260, kt: 12 }, east = { dir: 80, kt: 10 };
    const morning = Date.UTC(2026, 11, 14, 10), evening = Date.UTC(2026, 11, 14, 18);
    const d1 = RW.chooseFor('dep', EGLL, west, { time: morning }).name, a1 = RW.chooseFor('arr', EGLL, west, { time: morning }).name;
    assert.notStrictEqual(d1, a1, 'Heathrow : pas la même piste pour décoller et atterrir');
    assert(['27L', '27R'].includes(d1) && ['27L', '27R'].includes(a1));
    assert.strictEqual(RW.chooseFor('dep', EGLL, west, { time: evening }).name, a1, 'échange des pistes à 15 h');
    assert.strictEqual(RW.chooseFor('dep', EGLL, east, {}).name, '09R');
    assert.strictEqual(RW.chooseFor('arr', EGLL, east, {}).name, '09L');
    // Charles de Gaulle : décollages sur les pistes intérieures
    assert(['27L', '26R'].includes(RW.chooseFor('dep', LFPG, west, {}).name));
    // aéroport inconnu à deux pistes parallèles : séparées
    const X = { icao: 'XXXX', runways: [{ lat: 0, lon: 0, hdg: 90, lengthM: 3000, primary: '09L', secondary: '27R' }, { lat: -0.01, lon: 0, hdg: 90, lengthM: 2500, primary: '09R', secondary: '27L' }] };
    assert.notStrictEqual(RW.chooseFor('dep', X, west, {}).name, RW.chooseFor('arr', X, west, {}).name);
    // une seule piste : la même
    assert.strictEqual(RW.chooseFor('dep', LFML, { dir: 310, kt: 15 }, {}).name, '31R');
  });

  await test('annuler le vol : plus de plan ni de réponse en attente', async () => {
    const c = new Controller({ delay: 50 });
    const out = []; c.on('tx', (m) => out.push(m));
    c.setPlan(simbrief.parse(OFP)); c.setAirports(LFPG, LFML);
    c.pilotSays('demandons clearance');
    const n0 = out.length;
    assert.strictEqual(c.cancel(), simbrief.parse(OFP).callsign);
    assert.strictEqual(c.plan, null); assert.strictEqual(c.phase, 'noplan');
    await new Promise((r) => setTimeout(r, 150));
    assert.strictEqual(out.filter((m) => m.kind === 'atc').length, out.slice(0, n0).filter((m) => m.kind === 'atc').length, 'réponse annulée');
    c.setPlan(simbrief.parse(OFP));
    assert.strictEqual(c.phase, 'gate'); assert.strictEqual(c.stationAptKey, 'dep');
  });

  console.log('\n' + n + ' tests réussis');
})().catch((e) => { console.error(e); process.exit(1); });
