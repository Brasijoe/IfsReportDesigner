// Testlauf: Unit-Tests im echten Chromium + End-to-End gegen eine nachgebaute IFS-Instanz.
//   node tests/run.mjs                 alles
//   RD_SAMPLES=<ordner> node tests/run.mjs   zusätzlich mit echten IFS-Beispieldateien (rd-test.json)
// Screenshots landen in tests/output/.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';
import { createMockIfs, IFS } from './e2e/mock-ifs.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'output');
fs.mkdirSync(OUT, { recursive: true });
const DEFAULT_SAMPLES = '/mnt/project-files/samples/CUSTOMER_ORDER_CONF_REP';
const samplesDir = process.env.RD_SAMPLES || (fs.existsSync(path.join(DEFAULT_SAMPLES, 'rd-test.json')) ? DEFAULT_SAMPLES : null);
const only = process.argv[2]; // "unit" | "e2e"

let failed = 0;
const report = (name, ok, err) => {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : '\n    ' + String(err).replace(/\n/g, '\n    ')}`);
};

const { server, url } = await startServer({ samplesDir });
const browser = await chromium.launch({ args: ['--disable-web-security'] });

try {
  if (!only || only === 'unit') {
    console.log('\n# Unit (Chromium)');
    const page = await browser.newPage();
    page.on('pageerror', (e) => report('Seitenfehler', false, e.message));
    const files = ['lib.test.js', ...(samplesDir ? ['sample.test.js'] : [])];
    await page.goto(`${url}/tests/unit.html?files=${files.join(',')}`);
    await page.waitForFunction(() => window.__results, null, { timeout: 60000 });
    for (const r of await page.evaluate(() => window.__results)) report(r.name, r.ok, r.error);
    if (!samplesDir) console.log('  (echte IFS-Beispieldateien nicht gefunden – Test übersprungen)');
    await page.close();
  }

  if (!only || only === 'e2e') {
    console.log('\n# End-to-End (Side Panel → nachgebaute IFS-Instanz → Designer)');
    const mock = createMockIfs({ fixtures: path.join(HERE, 'fixtures'), samplesDir });
    const ctx = await browser.newContext({ viewport: { width: 400, height: 1100 }, deviceScaleFactor: 1 });
    await ctx.addInitScript({ path: path.join(HERE, 'e2e', 'chrome-mock.js') });
    await ctx.route(`${IFS}/**`, mock.handler);
    const errors = [];
    ctx.on('page', (p) => {
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    });
    const sp = await ctx.newPage();
    const step = async (name, fn) => {
      try {
        await fn();
        report(name, true);
      } catch (e) {
        report(name, false, e.message.split('\n').slice(0, 6).join('\n'));
        await sp.screenshot({ path: path.join(OUT, 'fehler-sidepanel.png'), fullPage: true }).catch(() => {});
        throw e;
      }
    };
    const pillText = () => sp.locator('#conn-pill').innerText();

    try {
      await sp.goto(`${url}/src/sidepanel/sidepanel.html`);
      await step('Master-Passwort festlegen', async () => {
        await sp.fill('#mp-new', 'master-pass-1');
        await sp.fill('#mp-new2', 'master-pass-1');
        await sp.click('#mp-set');
        await sp.waitForSelector('#conn-form:not([hidden])');
      });
      await step('Realm erkennen (Login-Weiterleitung)', async () => {
        await sp.fill('#f-url', 'ifs.test/main/ifsapplications/web/');
        await sp.click('#f-realm-detect');
        await sp.waitForFunction(() => document.getElementById('f-realm').value === 'demo');
      });
      await sp.screenshot({ path: path.join(OUT, '1-verbindung.png'), fullPage: true });
      await step('Falsches Secret wird abgelehnt, nichts gespeichert', async () => {
        await sp.fill('#f-client', 'rd-client');
        await sp.fill('#f-secret', 'falsch');
        await sp.fill('#f-company', 'NC LABS');
        await sp.click('#f-save');
        await sp.waitForSelector('#conn-msg .msg.error');
        if ((await pillText()) === 'verbunden') throw new Error('trotz Fehler verbunden');
      });
      await step('Verbinden mit IAM-Client', async () => {
        await sp.fill('#f-secret', ' test-secret ');
        await sp.click('#f-save');
        await sp.waitForFunction(() => document.getElementById('conn-pill').textContent === 'verbunden');
      });
      await step('Secret liegt nur verschlüsselt im Speicher', async () => {
        const dump = await sp.evaluate(() => JSON.stringify(localStorage));
        if (dump.includes('test-secret')) throw new Error('Secret im Klartext gespeichert');
        if (!dump.includes('ciphertext')) throw new Error('kein verschlüsseltes Secret gefunden');
        const perms = await sp.evaluate(() => window.__permissionRequests);
        if (!perms.some((p) => p.origins.includes('https://ifs.test/*'))) throw new Error('Host-Berechtigung nicht angefragt');
      });
      await step('Report suchen und wählen; .rdl-Layout wird vorgewählt', async () => {
        await sp.click('#report-combo input');
        await sp.fill('#report-combo input', 'demo');
        await sp.click('#report-combo .combo-option:has-text("DEMO_INVOICE_REP")');
        await sp.waitForFunction(() => document.querySelector('#layout-combo input').value === 'DemoInvoiceRep.rdl');
      });
      await step('Parameter aus $metadata als Felder', async () => {
        await sp.waitForSelector('#param-ParamInvoiceNo');
        const names = await sp.$$eval('[data-param]', (els) => els.map((e) => e.dataset.param));
        if (names.join() !== 'ParamInvoiceNo,ParamCompany,ParamPrintMode') throw new Error('Parameter: ' + names.join());
        await sp.fill('#param-ParamInvoiceNo', 'INV-42');
        await sp.selectOption('#param-ParamPrintMode', 'Copy');
      });
      await sp.screenshot({ path: path.join(OUT, '2-report-parameter.png'), fullPage: true });

      let designer;
      await step('Report bestellen → Druck NO_PRINTOUT → volles XML → Designer öffnet sich', async () => {
        const popup = ctx.waitForEvent('page', { timeout: 30000 });
        await sp.click('#run-order');
        designer = await popup;
        await designer.setViewportSize({ width: 1600, height: 1000 });
        await designer.waitForSelector('#paper .rd-page', { timeout: 20000 });
        await designer.waitForFunction(() => document.getElementById('pdf-frame').src.startsWith('blob:'));
      });
      await sp.screenshot({ path: path.join(OUT, '3-daten-geholt.png'), fullPage: true });
      await step('IFS-Aufrufe wie erwartet (Firma, Parameter, ETags, nur NO_PRINTOUT)', async () => {
        const s = mock.state;
        if (s.created.GlobalCompanyId !== 'NC LABS' || s.created.ReportId !== 'DEMO_INVOICE_REP' || s.created.ScheduleOption !== 'Daily') throw new Error('POST-Body: ' + JSON.stringify(s.created));
        if (JSON.stringify(s.params) !== JSON.stringify({ ParamInvoiceNo: 'INV-42', ParamPrintMode: 'Copy' })) throw new Error('PATCH: ' + JSON.stringify(s.params));
        if (s.patchEtag !== 'W/"1"' || s.orderEtag !== 'W/"2"') throw new Error(`ETags ${s.patchEtag} / ${s.orderEtag}`);
        const prints = mock.log.filter((l) => /ReportPrintRequest/.test(l.path)).map((l) => JSON.parse(l.body));
        if (!prints.length || prints.some((b) => b.LogicalPrinter !== 'No Printout')) throw new Error('Druckaufrufe: ' + JSON.stringify(prints));
        if (mock.state.unknown.length) throw new Error('Unbekannte Aufrufe: ' + mock.state.unknown.join(', '));
      });
      await step('Designer: echte Daten + Beschriftungen aus vollem XML', async () => {
        const txt = await designer.locator('#paper').innerText();
        for (const s of ['Invoice Number:', 'INV-42', 'Widget', 'Gadget', '1,000.00', '(1,234.50)', 'Page 1 (1)']) if (!txt.includes(s)) throw new Error('fehlt: ' + s);
        const src = await designer.locator('#d-source').innerText();
        if (!/volles XML/.test(src)) throw new Error('Quelle: ' + src);
      });
      await step('Designer: Element anklicken zeigt XPath im Inspektor', async () => {
        await designer.click('#paper .rd-text:has-text("INV-42")');
        const t = await designer.locator('#inspect').innerText();
        if (!t.includes('/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP/tns:INVOICE_NO')) throw new Error('Inspektor: ' + t);
      });
      await step('Designer: Logo aus IFS „Report Images“ statt Platzhalter', async () => {
        await designer.waitForFunction(() => { const i = document.querySelector('#paper img.rd-img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 10000 });
      });
      await designer.screenshot({ path: path.join(OUT, '4-designer-demo.png') });
      await step('Designer: „Nur Beispiel“ füllt aus dem Schema', async () => {
        await designer.click('[data-data="sample"]');
        await designer.waitForFunction(() => document.querySelectorAll('#paper tbody tr.rd-repeat').length === 3);
      });
      await step('Designer: „Ausgeblendete zeigen“ markiert bedingte Elemente', async () => {
        await designer.click('[data-data="ifs"]');
        await designer.click('[data-cond="show"]');
        await designer.waitForSelector('#paper .rd-hidden:has-text("Hidden note")');
        await designer.click('[data-cond="apply"]');
      });

      if (mock.hasSamples) {
        await step('Echtes IFS-Layout: Archiv-Eintrag 388 laden (Fallback auf Daten-XML)', async () => {
          await sp.click('#report-combo input');
          await sp.fill('#report-combo input', 'CUSTOMER');
          await sp.click('#report-combo .combo-option:has-text("CUSTOMER_ORDER_CONF_REP")');
          await sp.waitForFunction(() => /\.rdl$/.test(document.querySelector('#layout-combo input').value));
          await sp.fill('#opt-rk', '388');
          await sp.click('#run-archive');
          await designer.waitForFunction(() => /ResultKey 388/.test(document.getElementById('d-sub').textContent), null, { timeout: 30000 });
          await designer.waitForFunction(() => document.querySelector('#paper').innerText.includes('DHL Logistics'), null, { timeout: 20000 });
          const src = await designer.locator('#d-source').innerText();
          if (!/Daten-XML/.test(src)) throw new Error('Quelle: ' + src);
          await designer.waitForFunction(() => { const i = document.querySelector('#paper .rd-head img.rd-img'); return i && i.naturalWidth > 0; }, null, { timeout: 10000 }).catch(async (e) => {
            const info = await designer.$$eval('#paper .rd-graphic', (ns) => ns.slice(0, 3).map((n) => n.dataset.imgCandidates + ' ' + n.className + ' ' + n.innerHTML.slice(0, 80)));
            throw new Error('Logo fehlt: ' + info.join(' | ') + ' unknown=' + mock.state.unknown.join(','));
          });
          await designer.click('.tabs [data-tab="notes"]');
        });
        await designer.waitForTimeout(800);
        await designer.screenshot({ path: path.join(OUT, '5-designer-ifs-layout.png') });
        await designer.click('[data-data="mixed"]');
        await designer.waitForTimeout(500);
        await designer.screenshot({ path: path.join(OUT, '6-designer-ifs-layout-beispielzeilen.png') });
      }
      await step('Keine Skriptfehler', async () => {
        if (errors.length) throw new Error(errors.join('\n'));
      });
    } catch {
      /* bereits gemeldet */
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} Test(s) fehlgeschlagen.` : '\nAlle Tests bestanden.');
process.exit(failed ? 1 : 0);
