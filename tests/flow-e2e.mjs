// Flow-Seite gegen eine nachgebaute Flow-Admin-API: Token, Package, Test-App anlegen,
// Regeln (nur neu anlegen, kein Commit von Flows, If-Match, Zurücklesen).
//   node tests/flow-e2e.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';
import { createMockFlow, fakeJwt, FLOW, ORG } from './e2e/mock-flow.mjs';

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
  const errors = [];
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}/src/flow/flow.html`);
  await page.waitForSelector('#flow-pill');
  await page.waitForFunction(() => document.getElementById('flow-pill').textContent.includes('kein'));
  check('Ohne Token: Hinweis sichtbar, Testkarte gesperrt', await page.isVisible('#flow-hint') && await page.locator('#card-test.is-disabled').count() === 1);

  // Token so ablegen, wie es der Service Worker tut
  await page.evaluate(([token, orgId]) => chrome.storage.session.set({ 'rd.flowToken': { token, expiresAt: Date.now() + 3600e3, orgId } }), [fakeJwt(), ORG]);
  await page.click('#flow-refresh');
  await page.waitForFunction(() => document.getElementById('flow-pill').textContent === 'verbunden');
  check('Mit Token verbunden, Organisation gewählt', (await page.inputValue('#f-org')) === ORG);

  // Package anlegen (Inline-Bestätigung)
  await page.click('#pkg-new');
  await page.click('#pkg-new-yes');
  await page.waitForSelector('#flow-msg .msg.ok');
  const pkg = mock.state.packages.find((p) => p.name === 'IFS Report Designer');
  check('Package angelegt und gewählt, mit [rd]-Markierung', !!pkg && (await page.inputValue('#f-pkg')) === pkg.id && /\[rd role=package v=1\]/.test(pkg.description));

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
  check('4 Steps: start, script, user, end', steps.map((s) => s.stepType).join(',') === 'start,script,user,end');
  const script = steps.find((s) => s.stepType === 'script');
  check('Script-Step mit File-System-Connector', script && script.configuration.connector.id === 'con-fs' && script.configuration.targetVariableName === 'testPdfs');
  check('Script ruft convertHtmlToPdf und mergePdfs auf', script && /FileSystem\.convertHtmlToPdf/.test(script.configuration.script) && /FileSystem\.mergePdfs/.test(script.configuration.script));
  const user = steps.find((s) => s.stepType === 'user');
  check('User-Step zeigt testPdfs als Dateiliste', user && user.configuration.controls[0].type === 'file-gallery' && user.configuration.controls[0].source.path === 'testPdfs');
  const arrows = app.data.filter((e) => e.type === 'arrow-created');
  const btnArrow = user.configuration.buttons[0].arrowId;
  check('3 Pfeile, Button-Pfeil zeigt auf End', arrows.length === 3 && arrows.some((a) => a.id === btnArrow && steps.find((s) => s.id === a.toStep).stepType === 'end'));
  check('attribution.userId ist die Flow-Benutzer-GUID', script.configuration.attribution.userId === 'dd72d790-0000-4000-8000-000000000002');
  const save = mock.state.writes.find((w) => w.method === 'POST' && /\/designer$/.test(w.path));
  check('Designer-POST mit If-Match', save && save.ifMatch === '"e1"');
  check('Nichts committet', mock.state.commits.length === 0 && !mock.state.writes.some((w) => /commit|validate|branches/.test(w.path)));
  check('Kein DELETE/PATCH/PUT', !mock.state.writes.some((w) => ['DELETE', 'PATCH', 'PUT'].includes(w.method)));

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
  it.data = [{ type: 'step-created', id: 'x', stepType: 'start' }];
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
