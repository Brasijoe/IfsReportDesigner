// Flow-Seite gegen eine nachgebaute Flow-Admin-API: Token, Package, Test-App anlegen,
// Regeln (nur neu anlegen, kein Commit von Flows, If-Match, Zurücklesen).
//   node tests/flow-e2e.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';
import { createMockFlow, fakeJwt, FLOW, ORG } from './e2e/mock-flow.mjs';
import { createMockIfs, IFS } from './e2e/mock-ifs.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'output');
fs.mkdirSync(OUT, { recursive: true });

let failed = 0;
const check = (name, ok, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${name}${info ? ' – ' + info : ''}`);
};

console.log('\n# Flow (Seite → nachgebaute Flow-Admin-API)');
const { server, url } = await startServer({});
const browser = await chromium.launch({ args: ['--disable-web-security'] });
const mock = createMockFlow();
try {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 1000 } });
  await ctx.addInitScript({ path: path.join(HERE, 'e2e', 'chrome-mock.js') });
  await ctx.route(`${FLOW}/**`, mock.handler);
  const ifsMock = createMockIfs({ fixtures: path.join(HERE, 'fixtures') });
  await ctx.route(`${IFS}/**`, ifsMock.handler);
  const errors = [];
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}/src/flow/flow.html`);
  await page.waitForSelector('#flow-pill');
  await page.waitForFunction(() => document.getElementById('flow-pill').textContent.includes('kein'));
  check('Ohne Token: Hinweis sichtbar, Testkarte gesperrt', await page.isVisible('#flow-hint') && await page.locator('#card-test.is-disabled').count() === 1);

  check('Hinweis: kein Flow-Tab offen', /Kein Flow-Designer-Tab offen/.test(await page.innerText('#flow-hint')));
  // Flow-Tab offen, Service Worker hat nichts gesehen: Token wird aus dem Tab gelesen (ungültige Kandidaten zuerst)
  await page.evaluate(([token, orgId]) => {
    window.__flowTabs = [{ id: 7, url: `https://build.novacura.com/admin/design/designer/organizations/${orgId}/items/x` }];
    window.__flowTabTokens = ['eyJhbGciOiJub25lIn0.eyJleHAiOjF9.x', token];
  }, [fakeJwt(), ORG]);
  await page.click('#flow-refresh');
  await page.waitForFunction(() => document.getElementById('flow-pill').textContent === 'verbunden');
  check('Token aus dem Flow-Tab gelesen, verbunden, Organisation gewählt', (await page.inputValue('#f-org')) === ORG && (await page.evaluate(() => chrome.storage.session.get('rd.flowToken')))['rd.flowToken'].from === 'tab');

  // Package anlegen (Inline-Bestätigung)
  await page.click('#pkg-new');
  await page.click('#pkg-new-yes');
  await page.waitForSelector('#flow-msg .msg.ok');
  const pkg = mock.state.packages.find((p) => p.name === 'IFS Report Designer');
  check('Package angelegt und gewählt, mit [rd]-Markierung', !!pkg && (await page.inputValue('#f-pkg')) === pkg.id && /\[rd role=package v=1\]/.test(pkg.description));

  // Package-Auswahl mit Sofort-Filter
  await page.fill('#pkg-combo input', 'ander');
  const opts = await page.$$eval('#pkg-combo .combo-option', (els) => els.map((e) => e.textContent));
  await page.click('#pkg-combo .combo-option:has-text("Andere Sachen")');
  check('Package-Filter: nur Treffer, Auswahl setzt Package', opts.length === 1 && (await page.inputValue('#f-pkg')) === 'pkg-other', opts.join('|'));
  // Jede Auswahlliste hat einen Sofort-Filter; Auswahl im Filter setzt das <select> und löst change aus
  const plain = await page.$$eval('select:not([hidden])', (els) => els.filter((e) => !(e.nextElementSibling && e.nextElementSibling.classList.contains('combo-select'))).map((e) => e.id));
  check('Alle Auswahllisten mit Sofort-Filter', plain.length === 0, plain.join(','));
  const typeBox = page.locator('#rt-ifs + .combo-select input');
  await typeBox.click();
  await typeBox.fill('cloud');
  await page.waitForFunction(() => document.querySelectorAll('#rt-ifs + .combo-select .combo-option').length === 1, null, { timeout: 3000 }).catch(() => {});
  const typeOpts = await page.$$eval('#rt-ifs + .combo-select .combo-option', (els) => els.map((e) => e.textContent));
  await page.click('#rt-ifs + .combo-select .combo-option');
  check('Sofort-Filter: filtert und setzt Wert', typeOpts.length === 1 && (await page.inputValue('#rt-ifs')) === 'con-ifs', typeOpts.join('|'));
  await page.evaluate(() => { document.getElementById('rt-ifs').value = ''; });
  check('Sofort-Filter folgt dem Wert aus dem Code', !/IFS Cloud/.test(await typeBox.inputValue()), await typeBox.inputValue());
  await page.click('#pkg-combo input');
  await page.fill('#pkg-combo input', 'report');
  await page.waitForFunction(() => document.querySelectorAll('#pkg-combo .combo-option').length === 1, null, { timeout: 5000 }).catch(() => {});
  // per Tastatur (Pfeil runter + Enter), unabhängig davon, ob die Liste gerade aufgeklappt ist
  await page.locator('#pkg-combo input').press('ArrowDown');
  await page.locator('#pkg-combo input').press('Enter');
  await page.waitForFunction((id) => document.getElementById('f-pkg').value === id, pkg.id);

  // Test-App anlegen
  await page.waitForSelector('#card-test:not(.is-disabled)');
  check('File-System-Connector vorausgewählt', (await page.inputValue('#t-conn')) === 'con-fs');
  await page.click('#t-create');
  await page.waitForSelector('#t-msg .msg', { timeout: 20000 });
  const msg = await page.locator('#t-msg').innerText();
  check('Test-App angelegt (Meldung)', /angelegt und gespeichert/.test(msg), msg.slice(0, 200));
  const app = [...mock.state.items.values()].find((i) => i.type === 'application');
  check('App liegt im Package, Typ application', app && app.packageId === pkg.id);
  const steps = app ? app.data.filter((e) => e.type === 'step-created') : [];
  check('4 Steps: start, script, user, end (Start-Step der neuen App übernommen)', steps.map((s) => s.stepType).join(',') === 'start,script,user,end' && app.data.filter((e) => e.type === 'step-created' && e.stepType === 'start').length === 1);
  const script = steps.find((s) => s.stepType === 'script');
  check('Script-Step mit File-System-Connector', script && script.configuration.connector.id === 'con-fs' && script.configuration.targetVariableName === 'testPdfs');
  check('Script ruft convertHtmlToPdf und mergePdfs auf', script && /FileSystem\.convertHtmlToPdf/.test(script.configuration.script) && /FileSystem\.mergePdfs/.test(script.configuration.script));
  const user = steps.find((s) => s.stepType === 'user');
  check('User-Step zeigt testPdfs als Dateiliste', user && user.configuration.controls[0].type === 'file-gallery' && user.configuration.controls[0].source.path === 'testPdfs');
  const deleted = new Set(app.data.filter((e) => e.type === 'arrow-deleted').map((e) => e.id));
  const arrows = app.data.filter((e) => e.type === 'arrow-created' && !deleted.has(e.id));
  check('Vorbelegter Pfeil Start→Platzhalter wird gelöscht', deleted.size === 1);
  const ph = app.data.find((e) => e.type === 'placeholder-created');
  check('Vorbelegter Platzhalter (Dummy-Schritt) wird gelöscht', ph && app.data.some((e) => e.type === 'step-deleted' && e.stepId === ph.id));
  const btnArrow = user.configuration.buttons[0].arrowId;
  check('3 Pfeile, Button-Pfeil zeigt auf End', arrows.length === 3 && arrows.some((a) => a.id === btnArrow && steps.find((s) => s.id === a.toStep).stepType === 'end'));
  check('attribution.userId ist die Flow-Benutzer-GUID', script.configuration.attribution.userId === 'dd72d790-0000-4000-8000-000000000002');
  const save = mock.state.writes.find((w) => w.method === 'POST' && /\/designer$/.test(w.path));
  check('Designer-POST mit If-Match', save && save.ifMatch === '"e1"');
  check('Nichts committet', mock.state.commits.length === 0 && !mock.state.writes.some((w) => /commit|validate|branches/.test(w.path)));

  // Zweite App: eindeutiger Name, keine Wiederverwendung
  await page.fill('#t-name', app.name);
  await page.click('#t-create');
  await page.waitForFunction(() => document.querySelectorAll('#t-msg .msg').length && /\(2\)/.test(document.getElementById('t-msg').innerText));
  check('Gleicher Name → neue App „(2)“ statt Überschreiben', [...mock.state.items.values()].filter((i) => i.type === 'application').length === 2);

  // Vorschau
  await page.click('summary');
  await page.click('#t-variants button:nth-child(4)');
  const frame = page.frameLocator('#t-frame');
  await frame.locator('h1').waitFor();
  check('Vorschau zeigt Testfall im iframe', (await frame.locator('h1').innerText()).includes('CSS2'));

  // 3. Report veröffentlichen: Auftrag + Arbeitskopie wie nach dem Designer, IFS-Token im Cache
  await page.evaluate(async (ifs) => {
    const { normalizeReportXml, parseXml } = await import('/src/lib/xml-utils.js');
    const { parseXsd } = await import('/src/lib/xsd-sample.js');
    const { shapeFromModel } = await import('/src/lib/data-json.js');
    const { importRdl } = await import('/src/lib/rdl-import.js');
    const fx = (f) => fetch('/tests/fixtures/' + f).then((r) => r.text());
    const shape = shapeFromModel(parseXsd(await fx('demo.xsd')));
    const { design } = importRdl(parseXml(await fx('demo.rdl')), { shape });
    await chrome.storage.session.set({ 'rd.tokens': { [ifs]: { token: 'tok-1', expiresAt: Date.now() + 3600e3 } }, 'rd.job': { baseUrl: ifs, reportId: 'DEMO_INVOICE_REP', layoutName: 'DemoInvoiceRep.rdl', xmlKind: 'full', numberFormatting: 'de-DE', xml: await fx('demo-full.xml') } });
    await chrome.storage.local.set({ 'rd.work.DEMO_INVOICE_REP.DemoInvoiceRep.rdl': { design, savedAt: new Date().toISOString() } });
  }, IFS);
  await page.reload();
  await page.waitForFunction(() => document.getElementById('flow-pill').textContent === 'verbunden');
  check('Flow-Seite: Karte „Report veröffentlichen“ ist entfernt (steht jetzt im Designer)', (await page.locator('#card-pub, #pub-go').count()) === 0);

  // Veröffentlichen / Kopieren / Aus Flow laden: im Designer (Knopf „Flow“)
  const d = await ctx.newPage();
  d.on('pageerror', (e) => errors.push(e.message));
  await d.setViewportSize({ width: 1500, height: 950 });
  await d.goto(`${url}/src/designer/designer.html`);
  await d.waitForSelector('#paper .rd-page', { timeout: 20000 });
  await d.waitForFunction(() => !document.getElementById('flow-open').disabled);
  await d.click('#flow-open');
  await d.waitForFunction(() => /Package/.test(document.getElementById('flow-conn').innerText), null, { timeout: 10000 });
  check('Designer: Flow-Dialog zeigt das gewählte Package', /IFS Report Designer/.test(await d.innerText('#flow-conn')) || /Package:/.test(await d.innerText('#flow-conn')), await d.innerText('#flow-conn'));
  await d.click('#pub-code');
  await d.waitForSelector('#pub-msg .msg', { timeout: 20000 });
  check('Code ansehen: FlowScript erzeugt, nichts geschrieben', /KB FlowScript/.test(await d.innerText('#pub-msg')) && /function render\(/.test(await d.innerText('#pub-pre')) && !mock.state.writes.some((w) => /assets|designerXml/.test(w.path)), await d.innerText('#pub-msg'));
  await d.fill('#pub-layout', 'DemoInvoiceRep.irg');
  await d.click('#pub-go');
  await d.waitForFunction(() => /RdReports|Fehler|nicht/.test(document.getElementById('pub-msg').innerText), null, { timeout: 20000 });
  const pubMsg = await d.innerText('#pub-msg');
  const mod = [...mock.state.items.values()].find((i) => i.type === 'module' && i.name === 'RdReports');
  check('Modul RdReports angelegt und committet', /angelegt und committet/.test(pubMsg) && mod && mock.state.commits.some((c) => c.id === mod.id), pubMsg);
  check('Modul-Code enthält Report und Layout, mit [rd]-Markierung', mod && /DEMO_INVOICE_REP/.test(mod.xml) && /DemoInvoiceRep\.irg/.test(mod.xml) && /\[rd role=reports v=1\]/.test(mod.description));
  await d.click('#pub-go');
  await d.waitForFunction(() => /aktualisiert/.test(document.getElementById('pub-msg').innerText), null, { timeout: 20000 });
  check('Zweites Veröffentlichen ersetzt den Eintrag (ein Modul, Report einmal)', [...mock.state.items.values()].filter((i) => i.name === 'RdReports').length === 1 && (await d.innerText('#pub-msg')).match(/DEMO_INVOICE_REP/g).length === 1);

  // Aus Flow laden: Design aus RdReports zurück als benanntes Design und in den Editor
  await d.click('[data-fl="from"]');
  await d.click('#pub-from-list');
  await d.waitForFunction(() => /gefunden/.test(document.getElementById('pub-from-msg').innerText), null, { timeout: 10000 });
  await d.click('#pub-from-load');
  await d.waitForFunction(() => /gespeichert/.test(document.getElementById('pub-from-msg').innerText), null, { timeout: 10000 });
  const loaded = await d.evaluate(async () => ((await chrome.storage.local.get('rd.designs'))['rd.designs'] || {}).DEMO_INVOICE_REP || {});
  const lname = Object.keys(loaded).find((n) => /^Flow: DemoInvoiceRep\.irg/.test(n));
  check('Aus Flow laden: als benanntes Design gespeichert und in den Editor geladen', !!lname && loaded[lname].design && loaded[lname].design.body && /In den Editor geladen/.test(await d.innerText('#pub-from-msg')), Object.keys(loaded).join('|'));
  await d.click('#pub-from-load');
  await d.waitForFunction(() => /\(2\)/.test(document.getElementById('pub-from-msg').innerText), null, { timeout: 10000 });
  check('Aus Flow laden überschreibt nichts (zweiter Name)', Object.keys(await d.evaluate(async () => ((await chrome.storage.local.get('rd.designs'))['rd.designs'] || {}).DEMO_INVOICE_REP || {})).length === 2);

  // Als externes Layout kopieren: IFS-Layout (ExternalReport, leer) + Design + sofort in Flow
  await d.click('[data-fl="copy"]');
  check('Kopieren: Name aus dem Quell-Layout vorgeschlagen', (await d.inputValue('#pub-copy-name')) === 'DemoInvoiceRepFlow.irg', await d.inputValue('#pub-copy-name'));
  await d.fill('#pub-copy-name', 'DemoInvoiceRep.irg');
  await d.click('#pub-copy');
  await d.waitForFunction(() => /gibt es|angelegt|Fehler/.test(document.getElementById('pub-copy-msg').innerText), null, { timeout: 10000 });
  check('Kopieren: bestehender Name wird abgelehnt, nichts angelegt', /gibt es/.test(await d.innerText('#pub-copy-msg')) && !ifsMock.log.some((l) => /NewLayoutFile/.test(l.path) && l.method !== 'GET'), await d.innerText('#pub-copy-msg'));
  await d.fill('#pub-copy-name', 'DemoInvoiceRepFlow.irg');
  await d.fill('#pub-copy-title', 'Flow Test');
  await d.click('#pub-copy');
  await d.waitForFunction(() => /veröffentlicht|Fehler|aber/.test(document.getElementById('pub-copy-msg').innerText), null, { timeout: 20000 });
  const copyMsg = await d.innerText('#pub-copy-msg');
  const patch = ifsMock.log.find((l) => l.method === 'PATCH' && /NewLayoutFile/.test(l.path));
  check('Kopieren: Layout in IFS als ExternalReport angelegt (Virtual + UploadNewLayoutFile)', /in IFS angelegt/.test(copyMsg) && patch && JSON.parse(patch.body).LayoutType === 'ExternalReport' && JSON.parse(patch.body).LayoutTitle === 'Flow Test' && ifsMock.state.layoutUploads === 1, copyMsg);
  const copied = await d.evaluate(async () => ({ named: ((await chrome.storage.local.get('rd.designs'))['rd.designs'] || {}).DEMO_INVOICE_REP || {}, work: (await chrome.storage.local.get('rd.work.DEMO_INVOICE_REP.DemoInvoiceRepFlow.irg'))['rd.work.DEMO_INVOICE_REP.DemoInvoiceRepFlow.irg'] }));
  check('Kopieren: Design als „Extern: …“ und als Arbeitskopie des neuen Layouts gespeichert', copied.named['Extern: DemoInvoiceRepFlow.irg'] && copied.work && copied.work.design && copied.work.design.body);
  const modAfterCopy = [...mock.state.items.values()].find((i) => i.type === 'module' && i.name === 'RdReports');
  check('Kopieren: sofort in RdReports veröffentlicht (Gateway-Layout = neuer Name)', /DemoInvoiceRepFlow\.irg/.test(modAfterCopy.xml) && (await d.inputValue('#pub-layout')) === 'DemoInvoiceRepFlow.irg');
  await d.waitForFunction(() => /Layout DemoInvoiceRepFlow\.irg/.test(document.getElementById('d-sub').textContent), null, { timeout: 10000 });
  const job2 = await d.evaluate(async () => (await chrome.storage.session.get('rd.job'))['rd.job']);
  check('Kopieren: Designer arbeitet am neuen Layout, Vorlage/Druck bleibt das .rdl', job2.layoutName === 'DemoInvoiceRepFlow.irg' && job2.layoutExternal === true && job2.sourceLayout === 'DemoInvoiceRep.rdl', JSON.stringify({ l: job2.layoutName, e: job2.layoutExternal, s: job2.sourceLayout }));
  await d.screenshot({ path: path.join(OUT, 'designer-flow-dialog.png') });
  await d.close();

  // 3. Laufzeit-Flow
  await page.selectOption('#rt-ifs', 'con-ifs');
  const commitsBefore = mock.state.commits.length;
  await page.click('#rt-go');
  await page.waitForSelector('#rt-msg .msg', { timeout: 20000 });
  const rtMsg = await page.innerText('#rt-msg');
  const auto = [...mock.state.items.values()].find((i) => i.type === 'component' && /Report-Gateway/.test(i.name));
  const rtTag = mock.state.tags.find((t) => t.name === 'IfsReportGateway');
  const gw = [...mock.state.items.values()].find((i) => i.type === 'module' && i.name === 'RdGateway');
  check('Laufzeit-Flow als Component angelegt, Tag IfsReportGateway gesetzt', /angelegt, getaggt und gespeichert/.test(rtMsg) && rtTag && auto && auto.tagIds.includes(rtTag.id) && auto && auto.data.some((e) => e.type === 'step-created'), rtMsg);
  const tagOf = (n) => (mock.state.tags.find((t) => t.name === n) || {}).id;
  const rmod = [...mock.state.items.values()].find((i) => i.type === 'module' && i.name === 'RdReports');
  check('Module tragen eigene Tags (IfsReportDesigns, IfsReportGatewayCalls)', rmod && tagOf('IfsReportDesigns') && rmod.tagIds.includes(tagOf('IfsReportDesigns')) && gw && tagOf('IfsReportGatewayCalls') && gw.tagIds.includes(tagOf('IfsReportGatewayCalls')));
  check('RdGateway angelegt und committet, Automation nicht committet', gw && mock.state.commits.length === commitsBefore + 1 && mock.state.commits.at(-1).id === gw.id && !mock.state.commits.some((c) => c.id === auto.id));
  const rtSteps = auto ? auto.data.filter((e) => e.type === 'step-created') : [];
  const rtScripts = rtSteps.filter((s) => s.stepType === 'script').map((s) => s.configuration.script).join('\n');
  check('Laufzeit: Logos über getImages, ein PDF mit <pagebreak />', /RdGateway\.getImages/.test(rtScripts) && /report\.html/.test(rtScripts) && !/mergePdfs/.test(rtScripts));
  check('RdReports: Seitenumbruch durch Flow und images()', mod && /rdPageCount\(count\(all\)/.test(mod.xml) && /function images\(/.test(mod.xml));
  check('Laufzeit: getFullXml, render, convertHtmlToPdf, uploadPdf', /getFullXml/.test(rtScripts) && /RdReports\.render/.test(rtScripts) && /convertHtmlToPdf/.test(rtScripts) && /uploadPdf/.test(rtScripts));
  const rtStart = rtSteps.filter((x) => x.stepType === 'start');
  const cfg = auto && auto.data.find((e) => e.type === 'configuration-changed');
  check('Laufzeit: vorhandener Start-Step übernommen, Gateway-Parameter gesetzt, Pfeil ab Start', rtStart.length === 1 && cfg && cfg.stepId === rtStart[0].id && /printJobKey/.test(cfg.configuration.startConfiguration.expression) && auto.data.some((e) => e.type === 'arrow-created' && e.fromStep === rtStart[0].id));
  check('Laufzeit: beide Module eingebunden', auto && auto.data.filter((e) => e.type === 'module-added').length === 2);
  await page.click('#rt-go');
  await page.waitForFunction(() => /vorhanden und wird genutzt/.test(document.getElementById('rt-msg').innerText), null, { timeout: 20000 });
  check('Zweiter Klick: getaggter Flow wird genutzt, nichts Neues, RdGateway unverändert', [...mock.state.items.values()].filter((i) => i.type === 'component' && /Report-Gateway/.test(i.name)).length === 1 && mock.state.tags.filter((t) => t.name === 'IfsReportGateway').length === 1 && mock.state.commits.length === commitsBefore + 1);
  // Testlauf: neue App mit dem XML aus der Extension, gleiche Schritte, kein GetFullXml/Upload
  const appsBefore = [...mock.state.items.values()].filter((i) => i.type === 'application').length;
  await page.click('#rt-test');
  await page.waitForSelector('#rt-test-msg .msg', { timeout: 20000 });
  const tMsg = await page.innerText('#rt-test-msg');
  const tApp = [...mock.state.items.values()].find((i) => i.type === 'application' && /Laufzeit DEMO_INVOICE_REP/.test(i.name));
  const tScripts = tApp ? tApp.data.filter((e) => e.type === 'step-created' && e.stepType === 'script').map((e) => e.configuration.script).join('\n') : '';
  check('Test-App angelegt: XML aus der Extension, render + PDF, ohne GetFullXml/Upload', /Test-App .* angelegt/.test(tMsg) && tApp && [...mock.state.items.values()].filter((i) => i.type === 'application').length === appsBefore + 1
    && /rdTest\.xml/.test(tScripts) && /RdReports\.renderWith\(rdTest\.reportKey/.test(tScripts) && /RdReports\.extraKeys\(rdTest\.reportKey/.test(tScripts) && /convertHtmlToPdf/.test(tScripts) && !/getFullXml|uploadPdf/.test(tScripts) && /INVOICE/.test(tScripts), tMsg);
  check('Test-App: PDF im User-Step', tApp && tApp.data.some((e) => e.type === 'step-created' && e.stepType === 'user' && e.configuration.controls[0].source.path === 'testPdfs'));
  check('Kein DELETE/PATCH/PUT außer Modul-Branch', !mock.state.writes.some((w) => ['DELETE', 'PATCH'].includes(w.method) || (w.method === 'PUT' && !/branches/.test(w.path))));
  await page.screenshot({ path: path.join(OUT, 'flow-seite.png'), fullPage: true });
  check('Keine Skriptfehler', errors.length === 0, errors.join(' | '));
  await ctx.close();
} catch (e) {
  check('Ablauf', false, e.stack);
} finally {
  await browser.close();
  server.close();
}

// Bibliothek direkt: saveNewFlow verweigert bestehende Steps und leere Flows
{
  const { createFlowClient } = await import('../src/lib/flow-connect.js');
  const m = createMockFlow();
  const it = m.newItem({ kind: 'products', packageId: 'p', name: 'Alt', type: 'application' });
  it.data = [{ type: 'step-created', id: 'x', stepType: 'start' }, { type: 'step-created', id: 'y', stepType: 'script' }];
  const fetchImpl = async (u, o = {}) => {
    let res;
    const route = { request: () => ({ url: () => u, method: () => o.method || 'GET', headers: () => Object.fromEntries(Object.entries(o.headers || {}).map(([k, v]) => [k.toLowerCase(), v])), postData: () => o.body }), fulfill: (r) => { res = r; } };
    await m.handler(route);
    return new Response(res.status === 204 ? null : res.body, { status: res.status, headers: res.headers || {} });
  };
  const c = createFlowClient({ getToken: async () => 't', fetchImpl });
  const ev = [{ type: 'step-created', id: 'a', stepType: 'start' }];
  const r1 = await c.saveNewFlow(ORG, it.id, { data: ev }).then(() => 'ok', (e) => e.message);
  check('saveNewFlow: bestehender Flow wird nicht überschrieben', /nie überschrieben/.test(r1) && m.state.writes.length === 0, r1);
  const it2 = m.newItem({ kind: 'products', packageId: 'p', name: 'Neu', type: 'application' });
  const r2 = await c.saveNewFlow(ORG, it2.id, { data: [] }).then(() => 'ok', (e) => e.message);
  check('saveNewFlow: leerer Flow wird nicht gespeichert', /Leerer Flow/.test(r2) && m.state.writes.length === 0);
  const r3 = await c.saveNewFlow(ORG, it2.id, { data: ev }).then((x) => x.steps, (e) => e.message);
  check('saveNewFlow: neuer Flow gespeichert und zurückgelesen', r3 === 1, String(r3));
}

process.exit(failed ? 1 : 0);
