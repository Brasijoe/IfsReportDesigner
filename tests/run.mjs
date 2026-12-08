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
    const files = ['lib.test.js', 'design.test.js', 'flow.test.js', ...(samplesDir ? ['sample.test.js'] : [])];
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
      p.on('pageerror', (e) => errors.push(e.stack || e.message));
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
      await step('Report suchen und wählen; externes Layout steht oben (gruppiert) und ist vorgewählt', async () => {
        await sp.click('#report-combo input');
        await sp.fill('#report-combo input', 'demo');
        await sp.click('#report-combo .combo-option:has-text("DEMO_INVOICE_REP")');
        await sp.waitForFunction(() => document.querySelector('#layout-combo input').value === 'DemoInvoiceRep.irg');
        await sp.click('#layout-combo input');
        const groups = await sp.$$eval('#layout-combo .combo-group', (els) => els.map((e) => e.textContent));
        if (!/Extern/.test(groups[0] || '') || groups.length !== 2) throw new Error('Gruppen: ' + groups.join(' | '));
        await sp.screenshot({ path: path.join(OUT, '2b-layout-gruppen.png') });
        await sp.keyboard.press('Escape');
        if (!/Vorlage für das Design: DemoInvoiceRep\.rdl/.test(await sp.locator('#report-msg').innerText())) throw new Error('Vorlage-Hinweis fehlt');
        if (await sp.locator('#param-ParamInvoiceNo').count()) throw new Error('Parameter gehören nicht mehr ins Side Panel');
      });
      await sp.screenshot({ path: path.join(OUT, '2-report-layout.png'), fullPage: true });

      let designer;
      const opt = async () => { if (await designer.locator('#opt-panel').isHidden()) await designer.click('#opt-toggle'); };
      await step('Designer öffnen: direkt die Übersicht mit Beispieldaten', async () => {
        const popup = ctx.waitForEvent('page', { timeout: 30000 });
        await sp.click('#open-designer');
        designer = await popup;
        await designer.setViewportSize({ width: 1600, height: 1000 });
        await designer.waitForSelector('#paper .rd-page', { timeout: 20000 });
        const src = await designer.locator('#d-source').innerText();
        if (!/Beispieldaten/.test(src)) throw new Error('Quelle: ' + src);
        if (!/Vorlage DemoInvoiceRep\.rdl/.test(await designer.locator('#d-sub').innerText())) throw new Error('Untertitel: ' + (await designer.locator('#d-sub').innerText()));
        if (mock.log.some((l) => /ReportPrintRequest|VirtualOrderReport/.test(l.path))) throw new Error('ohne Klick schon bestellt/gedruckt');
      });
      await designer.screenshot({ path: path.join(OUT, '3-designer-beispieldaten.png') });
      await step('Mit echten Daten füllen: Dialog mit Parametern, Pflichtfeld markiert, NO_PRINTOUT-Hinweis', async () => {
        await designer.click('#fill-real');
        await designer.waitForSelector('#param-ParamInvoiceNo');
        const names = await designer.$$eval('[data-param]', (els) => els.map((e) => e.dataset.param));
        if (names.join() !== 'ParamInvoiceNo,ParamCompany,ParamPrintMode') throw new Error('Parameter: ' + names.join());
        if (!(await designer.locator('label[for="param-ParamInvoiceNo"] .req').count())) throw new Error('Pflichtfeld nicht markiert');
        if (await designer.locator('label[for="param-ParamCompany"] .req').count()) throw new Error('optionales Feld als Pflicht markiert');
        if (!/NO_PRINTOUT/.test(await designer.locator('#fill-dlg .msg.info').innerText())) throw new Error('Hinweis NO_PRINTOUT fehlt');
        if (!/DemoInvoiceRep\.rdl/.test(await designer.locator('#fill-print-layout').innerText())) throw new Error('Druck-Layout: ' + (await designer.locator('#fill-print-layout').innerText()));
        await designer.click('#run-order');
        await designer.waitForSelector('#param-ParamInvoiceNo >> xpath=.. >> nth=0');
        if (!(await designer.locator('.field.missing #param-ParamInvoiceNo').count())) throw new Error('fehlendes Pflichtfeld nicht gemeldet');
        if (mock.log.some((l) => /VirtualOrderReport/.test(l.path))) throw new Error('trotz fehlendem Pflichtfeld bestellt');
        await designer.fill('#param-ParamInvoiceNo', 'INV-42');
        await designer.selectOption('#param-ParamPrintMode', 'Copy');
        await designer.click('[data-fill="rk"]');
        if (!(await designer.locator('#opt-rk').isVisible())) throw new Error('ResultKey-Feld fehlt');
        await designer.click('[data-fill="order"]');
      });
      await designer.screenshot({ path: path.join(OUT, '3b-echte-daten-dialog.png') });
      await step('Bestellen → Druck NO_PRINTOUT (mit .rdl-Vorlage, nie extern) → volles XML → Vorschau gefüllt', async () => {
        await designer.click('#run-order');
        await designer.waitForFunction(() => !document.getElementById('fill-dlg').open, null, { timeout: 30000 }).catch(async () => { throw new Error('Dialog: ' + (await designer.locator('#fill-dlg').innerText())); });
        await designer.waitForFunction(() => /ResultKey/.test(document.getElementById('d-sub').textContent), null, { timeout: 20000 });
        await designer.waitForFunction(() => document.getElementById('pdf-frame').src.startsWith('blob:'), null, { timeout: 20000 });
        const prints = mock.log.filter((l) => /ReportPrintRequest/.test(l.path)).map((l) => JSON.parse(l.body));
        if (!prints.length || prints.some((b) => b.LayoutName !== 'DemoInvoiceRep.rdl')) throw new Error('Druck-Layout: ' + JSON.stringify(prints.map((b) => b.LayoutName)));
      });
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
        if (!/mit Beschriftungen/.test(src)) throw new Error('Quelle: ' + src);
      });
      await step('Designer: Element anklicken zeigt den JSON-Ausdruck (aus XPath umgesetzt)', async () => {
        await opt(); await designer.check('#ed-pro'); // Ausdrücke sind nur im Profi-Modus sichtbar
        await designer.waitForFunction(() => document.querySelectorAll('#paper .rd-bound[title*="data."]').length > 0, null, { timeout: 5000 }).catch(() => { throw new Error('Profi-Modus mit echten Daten: keine markierten Felder auf der Seite'); });
        await designer.click('#paper .rd-text:has-text("INV-42")');
        await designer.waitForSelector('#inspect .props');
        const v = await designer.locator('#inspect textarea').last().inputValue().catch(() => '');
        const all = await designer.$$eval('#inspect textarea, #inspect input', (els) => els.map((e) => e.value));
        if (!all.includes('data.INVOICE_NO')) throw new Error('Inspektor: ' + JSON.stringify(all) + v);
      });
      await step('Editor: Wert ändern, Rückgängig, Wiederholen', async () => {
        const ta = designer.locator('#inspect .field:has(label:has-text("Wert")) textarea');
        await ta.fill("concat('Nr. ', data.INVOICE_NO)");
        await ta.press('Enter');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Nr. INV-42'), null, { timeout: 5000 }).catch(async (e) => {
          await designer.screenshot({ path: path.join(OUT, 'fehler-designer.png') });
          throw new Error(e.message + ' | ' + (await designer.locator('#d-msg').innerText()) + ' | ' + errors.join(' / ') + ' | ' + (await designer.locator('#inspect').innerText()).slice(0, 300));
        });
        const dbg = async () => JSON.stringify({ active: await designer.evaluate(() => document.activeElement && document.activeElement.outerHTML.slice(0, 80)), undo: await designer.locator('#ed-undo').isDisabled(), st: await designer.locator('#ed-status').innerText() });
        const d1 = await dbg();
        await designer.click('#ed-undo');
        await designer.waitForFunction(() => !document.getElementById('paper').innerText.includes('Nr. INV-42'), null, { timeout: 5000 }).catch(async (e) => { throw new Error('undo-button ' + d1 + ' ' + (await dbg())); });
        await designer.click('#ed-redo');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Nr. INV-42'), null, { timeout: 5000 });
        await designer.click('#paper .rd-text:has-text("Nr. INV-42")');
        await designer.keyboard.press('Control+z');
        await designer.waitForFunction(() => !document.getElementById('paper').innerText.includes('Nr. INV-42'), null, { timeout: 5000 }).catch(async (e) => { throw new Error('undo-key ' + (await dbg())); });
        await designer.keyboard.press('Control+y');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Nr. INV-42'));
      });
      await step('Editor: ungültiger Ausdruck wird abgelehnt', async () => {
        const ta = designer.locator('#inspect .field:has(label:has-text("Wert")) textarea');
        await ta.fill('concat(data.');
        await designer.waitForSelector('#inspect .err:not([hidden])');
        await ta.press('Enter');
        if (!(await designer.locator('#paper').innerText()).includes('Nr. INV-42')) throw new Error('kaputter Ausdruck übernommen');
      });
      await step('Editor: Element ziehen verschiebt es (Position in cm)', async () => {
        const node = designer.locator('#paper .rd-text:has-text("Nr. INV-42")');
        const before = await designer.locator('#inspect .field:has(label:has-text("Links")) input').inputValue();
        const b = await node.boundingBox();
        await designer.mouse.move(b.x + 5, b.y + 5);
        await designer.mouse.down();
        await designer.mouse.move(b.x + 45, b.y + 25, { steps: 5 });
        await designer.mouse.up();
        await designer.waitForFunction((old) => { const i = document.querySelector('#inspect .field input'); const l = [...document.querySelectorAll('#inspect .field')].find((f) => /Links/.test(f.querySelector('label').textContent)); return l && l.querySelector('input').value !== old; }, before);
        const after = await designer.locator('#inspect .field:has(label:has-text("Links")) input').inputValue();
        if (!/cm$/.test(after)) throw new Error(`Links ${before} → ${after}`);
        // Ausrichtungslinien: beim Ziehen sichtbar, rasten an der linken Kante eines anderen Elements ein
        const other = designer.locator('#paper .rd-text:has-text("Customer: ACME Ltd")');
        const ob = await other.boundingBox();
        const nb = await node.boundingBox();
        await designer.mouse.move(nb.x + 5, nb.y + 5);
        await designer.mouse.down();
        await designer.mouse.move(nb.x + 5 + (ob.x - nb.x) + 2, nb.y + 5 + 10, { steps: 6 });
        const guides = await designer.locator('#paper .rd-guide').count();
        await designer.screenshot({ path: path.join(OUT, '10-ausrichtungslinien.png') });
        await designer.mouse.up();
        if (!guides) throw new Error('keine Ausrichtungslinie beim Ziehen');
        if (await designer.locator('#paper .rd-guide').count()) throw new Error('Linien bleiben nach dem Loslassen');
        const nb2 = await node.boundingBox();
        if (Math.abs(nb2.x - ob.x) > 0.6) throw new Error(`nicht eingerastet: ${nb2.x} vs ${ob.x}`);
      });
      await step('Editor: Text hinzufügen, Feld binden, löschen', async () => {
        await designer.click('#ed-add-text');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Neuer Text'));
        await designer.click('.tabs [data-tab="fields"]');
        await designer.fill('#fields-filter', 'CUSTOMER');
        await designer.click('#fields .fieldrow.bindable:has-text("data.CUSTOMER")');
        await designer.waitForFunction(() => !document.getElementById('paper').innerText.includes('Neuer Text') && document.getElementById('paper').innerText.split('ACME Ltd').length === 3);
        // Strg+C / Strg+V: Kopie mit neuer ID, Strg+Z nimmt sie zurück
        await designer.evaluate(() => document.activeElement && document.activeElement.blur());
        const selBefore = await designer.evaluate(() => document.getElementById('ed-status').textContent);
        await designer.keyboard.press('Control+c');
        await designer.keyboard.press('Control+v');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.split('ACME Ltd').length === 4);
        const dup = await designer.evaluate(() => {
          const ids = [];
          const walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if (v.type && typeof v.id === 'string') ids.push(v.id); Object.values(v).forEach(walk); } };
          walk(window.__rd.S.design);
          return ids.filter((x, i) => ids.indexOf(x) !== i);
        });
        if (dup.length) throw new Error('doppelte IDs nach Einfügen: ' + dup.join(', '));
        await designer.keyboard.press('Control+z');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.split('ACME Ltd').length === 3);
        await designer.waitForFunction(() => !/Eingefügt/.test(document.getElementById('ed-status').textContent), null, { timeout: 4000 }).catch(async () => { throw new Error('Status bleibt: ' + JSON.stringify(await designer.evaluate(() => ({ t: document.getElementById('ed-status').textContent, n: document.getElementById('ed-status').dataset.note })))); });
        if (!/Gewählt/.test(selBefore)) throw new Error('kein Element gewählt: ' + selBefore);
        await designer.click('#ed-delete');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.split('ACME Ltd').length === 2);
        await designer.fill('#fields-filter', '');
      });
      await step('Zusatzfelder: anlegen (Ebene, Schlüssel, Platzhalter), in Feldliste, binden, Vorschau', async () => {
        await designer.click('.tabs [data-tab="fields"]');
        await designer.click('#extra-open');
        await designer.waitForSelector('#extra-dlg[open]');
        // Listen-Ebene: Schlüssel werden vorgeschlagen oder gewählt
        await designer.fill('#x-name', 'X_LINE_NOTE');
        await designer.click('#x-level input');
        await designer.fill('#x-level input', 'je Zeile');
        await designer.waitForTimeout(50);
        await designer.press('#x-level input', 'ArrowDown');
        await designer.press('#x-level input', 'Enter');
        await designer.waitForFunction(() => document.querySelectorAll('#x-keys input').length > 0);
        if (!(await designer.$$eval('#x-keys input:checked', (n) => n.length))) await designer.click('#x-keys input >> nth=0');
        await designer.fill('#x-ph', '[Zeilennotiz]');
        await designer.click('#x-save');
        await designer.waitForSelector('#x-msg .msg.ok');
        // Kopf-Ebene: ohne Schlüssel
        await designer.click('#x-new');
        await designer.fill('#x-name', 'X_HEAD_NOTE');
        await designer.click('#x-level input');
        await designer.fill('#x-level input', 'Kopf');
        await designer.waitForTimeout(50);
        await designer.press('#x-level input', 'ArrowDown');
        await designer.press('#x-level input', 'Enter');
        await designer.fill('#x-ph', '[Kopfnotiz]');
        await designer.click('#x-save');
        await designer.waitForSelector('#x-msg .msg.ok');
        // Doppelter Name wird abgelehnt
        await designer.click('#x-new');
        await designer.fill('#x-name', 'X_HEAD_NOTE');
        await designer.click('#x-level input');
        await designer.fill('#x-level input', 'Kopf');
        await designer.waitForTimeout(50);
        await designer.press('#x-level input', 'ArrowDown');
        await designer.press('#x-level input', 'Enter');
        await designer.click('#x-save');
        await designer.waitForSelector('#x-msg .msg.error');
        if ((await designer.$$eval('#extra-list .x-item', (n) => n.length)) !== 2) throw new Error('zwei Zusatzfelder erwartet');
        await designer.screenshot({ path: path.join(OUT, '21-zusatzfelder.png') });
        await designer.click('#extra-dlg .dlg-head button');
        const ex = await designer.evaluate(() => window.__rd.S.design.extraFields);
        if (ex.length !== 2 || !ex[0].keys.length || ex[0].level === 'data' || ex[1].level !== 'data') throw new Error(JSON.stringify(ex));
        // Feldliste zeigt beide, Daten-JSON hat die Platzhalter
        await designer.fill('#fields-filter', 'NOTE');
        await designer.waitForFunction(() => document.querySelectorAll('#fields .fieldrow.extra').length >= 2);
        const js = await designer.evaluate(() => window.__rd.S.dataJson);
        if (js.data.X_HEAD_NOTE !== '[Kopfnotiz]') throw new Error('Platzhalter fehlt im JSON');
        // Binden: neuer Text → Zusatzfeld
        await designer.click('#ed-add-text');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Neuer Text'));
        await designer.click('#fields .fieldrow.extra:has-text("X_HEAD_NOTE")');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('[Kopfnotiz]'));
        await designer.click('#ed-delete');
        await designer.fill('#fields-filter', '');
        // Aufräumen: beide Zusatzfelder wieder löschen
        await designer.click('#extra-open');
        await designer.click('#extra-list .x-item .tb-del >> nth=0');
        await designer.click('#extra-list .x-item .tb-del >> nth=0');
        await designer.waitForFunction(() => !window.__rd.S.design.extraFields);
        await designer.click('#extra-dlg .dlg-head button');
      });
      await step('Übersetzungen: fester Text bekommt Sprachen per Code-Suche', async () => {
        await designer.click('#ed-add-text');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Neuer Text'));
        await designer.click('.tabs [data-tab="inspect"]');
        await designer.waitForSelector('#inspect .tr-add input');
        await designer.fill('#inspect .tr-add input', 'deut');
        await designer.waitForTimeout(50);
        await designer.press('#inspect .tr-add input', 'ArrowDown');
        await designer.press('#inspect .tr-add input', 'Enter');
        await designer.waitForSelector('#inspect .tr-row input');
        await designer.fill('#inspect .tr-row input', 'Neuer Text (DE)');
        await designer.press('#inspect .tr-row input', 'Tab');
        // eigener Code per Enter
        await designer.fill('#inspect .tr-add input', 'de-AT');
        await designer.press('#inspect .tr-add input', 'Enter');
        await designer.waitForFunction(() => document.querySelectorAll('#inspect .tr-row').length === 2);
        const tr = await designer.evaluate(() => { const S = window.__rd.S; return S.index.get(S.sel).el.translations; });
        if (!tr || tr.de !== 'Neuer Text (DE)' || !('de-AT' in tr)) throw new Error(JSON.stringify(tr));
        await designer.screenshot({ path: path.join(OUT, '22-uebersetzungen.png') });
        await designer.click('#ed-delete');
        await designer.waitForFunction(() => !document.getElementById('paper').innerText.includes('Neuer Text'));
      });
      const dragField = async (filter, rowText, toX, toY, during) => {
        await designer.click('.tabs [data-tab="fields"]');
        await designer.fill('#fields-filter', filter);
        const row = designer.locator(`#fields .fieldrow:has(.x:text-is("${rowText}"))`).first();
        const rb = await row.boundingBox();
        await designer.mouse.move(rb.x + 20, rb.y + rb.height / 2);
        await designer.mouse.down();
        await designer.mouse.move(rb.x - 40, rb.y + 10, { steps: 3 });
        await designer.mouse.move(toX, toY, { steps: 8 });
        await designer.mouse.move(toX + 1, toY, { steps: 1 });
        const res = during ? await during() : null;
        await designer.mouse.up();
        return res;
      };
      await step('Feld ins Layout ziehen: Einfügelinie unten, darunter liegende Elemente rücken nach, Rückgängig', async () => {
        await designer.click('.tabs [data-tab="fields"]');
        await designer.uncheck('#fields .fhead input[type=checkbox]');
        const target = designer.locator('#paper .rd-text:has-text("Nr. INV-42")');
        const tb = await target.boundingBox();
        const below = designer.locator('#paper .rd-text:has-text("Customer: ACME Ltd")');
        const bb0 = await below.boundingBox();
        const seen = await dragField('CUSTOMER', 'data.CUSTOMER', tb.x + tb.width / 2, tb.y + tb.height - 2, async () => {
          await designer.screenshot({ path: path.join(OUT, '11-feld-ziehen.png') });
          return { line: await designer.locator('#paper .rd-drop-line.h').count(), ghost: await designer.locator('#paper .rd-drop-ghost').count() };
        });
        if (!seen.line || !seen.ghost) throw new Error('keine Einfügelinie/Vorschau: ' + JSON.stringify(seen));
        await designer.waitForFunction(() => document.getElementById('paper').innerText.split('ACME Ltd').length === 3, null, { timeout: 5000 });
        if (await designer.locator('#paper .rd-drop-line, #paper .rd-drop-ghost').count()) throw new Error('Linien bleiben stehen');
        const nb = await designer.locator('#paper .rd-selected').boundingBox();
        if (Math.abs(nb.x - tb.x) > 1 || nb.y < tb.y + tb.height - 1) throw new Error(`neues Feld nicht unter dem Ziel: ${JSON.stringify(nb)} vs ${JSON.stringify(tb)}`);
        await designer.click('#ed-undo');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.split('ACME Ltd').length === 2);
        const bb1 = await below.boundingBox();
        if (Math.abs(bb1.y - bb0.y) > 0.5) throw new Error('Rückgängig stellt die Lage nicht her');
      });
      await step('Feld in Tabellenzelle ziehen: relativer Pfad, je Zeile wiederholt', async () => {
        const cell = designer.locator('#paper tbody tr.rd-repeat td').first();
        const cb = await cell.boundingBox();
        const before = (await designer.locator('#paper').innerText()).split('Widget').length;
        const seen = await dragField('ITEM', 'data.LINES.ITEM', cb.x + 4, cb.y + cb.height / 2, async () => designer.locator('#paper .rd-drop-cell').count());
        if (!seen) throw new Error('Zelle nicht hervorgehoben');
        await designer.waitForFunction((n) => document.getElementById('paper').innerText.split('Widget').length === n + 1, before, { timeout: 5000 }).catch(async () => {
          throw new Error('Felder: ' + (await designer.locator('#fields').innerText()).slice(0, 300) + ' | ' + (await designer.locator('#ed-status').innerText()));
        });
        await designer.click('.tabs [data-tab="inspect"]');
        const vals = await designer.$$eval('#inspect textarea, #inspect input', (els) => els.map((e) => e.value));
        if (!vals.includes('ITEM')) throw new Error('Ausdruck in der Zeile: ' + JSON.stringify(vals));
        await designer.click('#ed-undo');
      });
      await step('Bausteine: mehrere Felder mit Beschriftung, Liste als Tabelle mit Summe', async () => {
        await designer.click('.tabs [data-tab="fields"]');
        await designer.check('#fields .fhead input[type=checkbox]');
        await designer.fill('#fields-filter', '');
        const p0 = await designer.locator('#paper').innerText();
        const cnt = (t, s) => t.split(s).length - 1;
        await designer.click('#fields .fieldrow:has(.x:text-is("data.CUSTOMER"))', { modifiers: ['Control'] });
        await designer.click('#fields .fieldrow:has(.x:text-is("data.INVOICE_NO"))', { modifiers: ['Control'] });
        if ((await designer.locator('#fields .fieldrow.picked').count()) !== 2) throw new Error('Mehrfachauswahl');
        const head = designer.locator('#paper [data-rd-holder^="area:"]').first();
        const hb = await head.boundingBox();
        const row = designer.locator('#fields .fieldrow.picked').first();
        const rb = await row.boundingBox();
        if (!rb || !hb) { await designer.screenshot({ path: path.join(OUT, 'dbg-x3.png') }); throw new Error('DBG rb=' + JSON.stringify(rb) + ' hb=' + JSON.stringify(hb)); }
        await designer.mouse.move(rb.x + 20, rb.y + rb.height / 2);
        await designer.mouse.down();
        await designer.mouse.move(rb.x - 40, rb.y, { steps: 3 });
        await designer.mouse.move(hb.x + hb.width * 0.55, hb.y + hb.height - 12, { steps: 8 });
        await designer.mouse.move(hb.x + hb.width * 0.55 + 1, hb.y + hb.height - 12);
        await designer.mouse.up();
        await designer.waitForFunction((n) => document.getElementById('paper').innerText.split('ACME Ltd').length - 1 === n + 1, cnt(p0, 'ACME Ltd'), { timeout: 5000 }).catch(async () => {
          await designer.screenshot({ path: path.join(OUT, 'fehler-designer.png') });
          throw new Error('Mehrfach-Ablage: ' + (await designer.locator('#ed-status').innerText()) + ' | ' + (await designer.locator('#d-msg').innerText()) + ' | ' + errors.join(' / ') + ' | ' + (await designer.locator('#paper').innerText()).slice(0, 300));
        });
        const p1 = await designer.locator('#paper').innerText();
        if (cnt(p1, 'Invoice Number') !== cnt(p0, 'Invoice Number') + 1) throw new Error('Beschriftung aus IFS fehlt: ' + p1.slice(0, 400));
        if (cnt(p1, 'INV-42') !== cnt(p0, 'INV-42') + 1 || !/Customer\b/.test(p1.replace('Customer: ACME', ''))) throw new Error('Felder/Beschriftung fehlen');
        const out = await designer.evaluate(() => [...document.querySelectorAll('#paper [data-rd-holder^="area:"]')].flatMap((h) => { const hb = h.getBoundingClientRect(); return [...h.children].filter((c) => c.dataset.rdAbs).filter((c) => c.getBoundingClientRect().bottom > hb.bottom + 1).map((c) => c.textContent); }));
        if (out.length) throw new Error('Bereich nicht mitgewachsen, ragt heraus: ' + out.join(', '));
        await designer.screenshot({ path: path.join(OUT, '15-bausteine-felder.png') });
        await designer.click('#ed-undo');
        // Liste als Tabelle: Überschrift „Lines“ unter die bestehende Tabelle ziehen
        const sum = designer.locator('#fields details.fgroup.list > summary').first();
        const sb = await sum.boundingBox();
        const tb = await designer.locator('#paper table').last().boundingBox();
        // HTML5-Drag per Ereignissen (Playwright beendet Drags von <summary> vorzeitig)
        await designer.evaluate(({ x, y }) => {
          const dt = new DataTransfer();
          const src = document.querySelector('#fields details.fgroup.list > summary');
          const body = document.querySelector('#paper [data-rd-holder="body"]');
          const br = body.getBoundingClientRect();
          x = br.left + 20;
          y = br.bottom - 2;
          const tgt = document.elementFromPoint(x, y) || body;
          src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
          tgt.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
          tgt.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
          src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
        }, { x: tb.x + 30, y: tb.y + tb.height + 8 });
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Summe'), null, { timeout: 5000 }).catch(async () => {
          await designer.screenshot({ path: path.join(OUT, 'fehler-designer.png') });
          throw new Error('Tabelle: ' + (await designer.locator('#ed-status').innerText()) + ' | ' + (await designer.locator('#d-msg').innerText()) + ' | ' + errors.join(' / ') + ' | ' + (await designer.locator('#paper').innerText()).slice(0, 600));
        });
        const p2 = await designer.locator('#paper').innerText();
        if (cnt(p2, 'Widget') !== cnt(p0, 'Widget') + 1 || cnt(p2, 'Gadget') !== cnt(p0, 'Gadget') + 1) throw new Error('Tabellenzeilen: ' + p2);
        if (!p2.includes('1,234.50')) throw new Error('Summe fehlt: ' + p2);
        await designer.screenshot({ path: path.join(OUT, '16-bausteine-tabelle.png') });
        await designer.click('#ed-undo');
        await designer.waitForFunction(() => !document.getElementById('paper').innerText.includes('Summe'));
      });
      await step('Format übertragen: Rechtsklick „Format kopieren“, Klick überträgt, Esc beendet', async () => {
        const src = designer.locator('#paper .rd-text:has-text("Nr. INV-42")');
        const dst = designer.locator('#paper .rd-text:has-text("Customer: ACME Ltd")');
        const cs = (l) => l.evaluate((n) => { const c = getComputedStyle(n); return [c.fontSize, c.fontWeight, n.style.width, n.style.height].join('|'); });
        const want = await cs(src);
        if (want === (await cs(dst))) throw new Error('Testannahme: Formate schon gleich');
        const sb = await src.boundingBox();
        await src.dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: sb.x + 5, clientY: sb.y + 5, button: 2 });
        await designer.click('.rd-menu button:has-text("Format kopieren")');
        if (!(await designer.evaluate(() => document.body.classList.contains('rd-painting')))) throw new Error('Pinsel-Modus nicht aktiv');
        await dst.dispatchEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerId: 1 });
        const got = await cs(designer.locator('#paper .rd-text:has-text("Customer: ACME Ltd")'));
        if (got !== want) throw new Error(`Format: ${got} statt ${want} | ${await designer.locator('#ed-status').innerText()} | ${await designer.locator('#ed-undo').isDisabled()} ${errors.join('/')}`);
        await designer.keyboard.press('Escape');
        if (await designer.evaluate(() => document.body.classList.contains('rd-painting'))) throw new Error('Esc beendet nicht');
        await designer.click('#ed-undo');
      });
      await step('Wert-Assistent: Zusammensetzen und „Wenn … dann“ ohne Ausdruck', async () => {
        await designer.click('#ed-add-field');
        await designer.click('.tabs [data-tab="fields"]');
        await designer.fill('#fields-filter', 'CUSTOMER');
        await designer.click('#fields .fieldrow.bindable:has(.x:text-is("data.CUSTOMER"))');
        await designer.click('.tabs [data-tab="inspect"]');
        await designer.click('#inspect .rule .seg button:has-text("Zusammensetzen")');
        await designer.waitForSelector('#inspect .rule .row select');
        const second = designer.locator('#inspect .rule > .row').nth(1);
        await second.locator('select').selectOption('text');
        await designer.locator('#inspect .rule > .row').nth(1).locator('textarea').fill('GmbH');
        await designer.locator('#inspect .rule > .row').nth(1).locator('textarea').press('Tab');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('ACME Ltd GmbH'), null, { timeout: 5000 }).catch(async (e) => {
          await designer.screenshot({ path: path.join(OUT, 'fehler-designer.png') });
          throw new Error('Zusammensetzen: ' + (await designer.locator('#inspect').innerText()).slice(0, 500));
        });
        await designer.click('#inspect .rule .seg button:has-text("Wenn")');
        const c = designer.locator('#inspect .rule .case').first();
        await c.locator('.row').nth(1).locator('select').selectOption('eq');
        await designer.locator('#inspect .rule .case').first().locator('.row').nth(1).locator('input:not([role="combobox"])').first().fill('ACME Ltd');
        await designer.locator('#inspect .rule .case').first().locator('.row').nth(1).locator('input:not([role="combobox"])').first().press('Tab');
        const thenRow = designer.locator('#inspect .rule .case').first().locator('.row').last();
        await thenRow.locator('textarea').fill('Stammkunde');
        await thenRow.locator('textarea').press('Tab');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Stammkunde'), null, { timeout: 5000 });
        await designer.screenshot({ path: path.join(OUT, '12-wert-assistent.png') });
        await designer.click('#ed-delete');
        await designer.click('.tabs [data-tab="fields"]');
        await designer.fill('#fields-filter', '');
      });
      await step('Ohne Profi-Modus: Felder in Klartext, Feld wählen per Suche, „Sichtbar nur wenn …“', async () => {
        await opt(); await designer.uncheck('#ed-pro');
        await designer.click('.tabs [data-tab="fields"]');
        await designer.fill('#fields-filter', '');
        const ftxt = await designer.locator('#fields').innerText();
        for (const s of ['Kopfdaten', 'Invoice Number', 'INV-42', 'Lines', 'Qty']) if (!ftxt.includes(s)) throw new Error('Feldliste ohne ' + s + ': ' + ftxt.slice(0, 300));
        if (await designer.locator('#fields .fieldrow .x').first().isVisible()) throw new Error('technische Namen sichtbar');
        await designer.click('#ed-add-field');
        await designer.click('.tabs [data-tab="inspect"]');
        if (await designer.locator('#inspect textarea.mono, #inspect .field:has(label:has-text("Ausdruck"))').count()) throw new Error('Ausdrucksfeld ohne Profi-Modus');
        await designer.locator('#inspect .rule').first().locator('select.kind').selectOption('field');
        await designer.click('#inspect .rule >> nth=0 >> .picker');
        await designer.fill('.rd-pop input', 'custom');
        await designer.click('.rd-pop .pick-list button:has-text("Customer")');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.split('ACME Ltd').length === 3, null, { timeout: 5000 });
        const pk = await designer.locator('#inspect .rule').first().locator('.picker').innerText();
        if (!/Customer/.test(pk) || /data\./.test(pk)) throw new Error('Feldname nicht in Klartext: ' + pk);
        await designer.click('#inspect .rule:has-text("Sichtbar") .seg button:has-text("Nur wenn")');
        const vis = designer.locator('#inspect .rule:has-text("Sichtbar")');
        await vis.locator('.picker').click();
        await designer.fill('.rd-pop input', 'custom');
        await designer.click('.rd-pop .pick-list button:has-text("Customer")');
        await designer.locator('#inspect .rule:has-text("Sichtbar") .row.cond select').selectOption('eq');
        await designer.locator('#inspect .rule:has-text("Sichtbar") .row.cond input:not([role="combobox"])').fill('Jemand anderes');
        await designer.locator('#inspect .rule:has-text("Sichtbar") .row.cond input:not([role="combobox"])').press('Tab');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.split('ACME Ltd').length === 2, null, { timeout: 5000 });
        await designer.screenshot({ path: path.join(OUT, '13-ohne-profi-modus.png') });
        await designer.click('#ed-delete');
        await opt(); await designer.check('#ed-pro');
      });
      await step('Direkt auf der Seite: Doppelklick tippt Text, Mini-Leiste macht fett und größer', async () => {
        await designer.click('#ed-add-text');
        const n = designer.locator('#paper .rd-text:has-text("Neuer Text")');
        await n.dblclick();
        await designer.waitForSelector('#paper .rd-editing');
        await designer.keyboard.type('Vielen Dank für Ihren Auftrag');
        await designer.keyboard.press('Enter');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Vielen Dank für Ihren Auftrag'), null, { timeout: 5000 });
        await designer.waitForSelector('.rd-mini');
        const t = designer.locator('#paper .rd-text:has-text("Vielen Dank")');
        const fs0 = await t.evaluate((x) => parseFloat(getComputedStyle(x).fontSize));
        await designer.click('.rd-mini button[title="Fett"]');
        await designer.click('.rd-mini button[title="Schrift größer"]');
        await designer.waitForFunction((f) => { const x = [...document.querySelectorAll('#paper .rd-text')].find((n) => n.textContent.includes('Vielen Dank')); return x && getComputedStyle(x).fontWeight === '700' && parseFloat(getComputedStyle(x).fontSize) > f; }, fs0, { timeout: 5000 });
        await designer.screenshot({ path: path.join(OUT, '14-direkt-bearbeiten.png') });
        // Escape verwirft
        await t.dblclick();
        await designer.keyboard.type('weg damit');
        await designer.keyboard.press('Escape');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Vielen Dank') && !document.getElementById('paper').innerText.includes('weg damit'));
        await designer.click('.rd-mini button[title^="Löschen"]');
        await designer.waitForFunction(() => !document.getElementById('paper').innerText.includes('Vielen Dank'));
      });
      await step('Design speichern, prüfen (Schema gültig), HTML-Export für den Connector', async () => {
        await designer.click('.tabs [data-tab="design"]');
        await designer.fill('#ds-name', 'Test');
        await designer.click('#ds-save');
        await designer.waitForSelector('#ds-list .ds-item:has-text("Test")');
        const v = await designer.locator('#ds-valid').innerText();
        if (!/^Gültig/.test(v)) throw new Error('Prüfung: ' + v);
        await designer.click('.tabs [data-tab="html"]');
        await designer.waitForFunction(() => document.getElementById('hx-code').textContent.includes('Nr. INV-42'));
        const lint = await designer.locator('#hx-lint').innerText();
        if (!/bestanden/.test(lint)) throw new Error('CSS-2-Prüfung: ' + lint);
        const html = await designer.locator('#hx-code').textContent();
        for (const s of ['HTML 4.01', 'Nr. INV-42', 'Widget', 'data:image/', 'rd-band']) if (!html.includes(s)) throw new Error('HTML fehlt: ' + s + ' ' + (html.match(/.{0,200}<img.{0,100}|.{0,300}LOGO.{0,50}/) || [html.slice(0, 600)])[0]);
        if (/<script|<style|display:\s*flex|position:/i.test(html)) throw new Error('HTML nicht Connect-tauglich');
        await designer.click('[data-hx="flow"]');
        const flow = await designer.locator('#hx-code').textContent();
        if (!/convertHtmlToPdf\("DEMO_INVOICE_REP\.pdf", html, \{/.test(flow) || !/pageSize: "A4"/.test(flow)) throw new Error('FlowScript: ' + flow.slice(0, 300));
        await designer.click('[data-hx="html"]');
        await designer.click('[data-pv="export"]');
        await designer.waitForFunction(() => (document.getElementById('export-frame').srcdoc || '').includes('Nr. INV-42'));
        const ft = await designer.frameLocator('#export-frame').locator('body').innerText();
        for (const s of ['Invoice', 'Nr. INV-42', 'Widget', '1,000.00', '(1,234.50)', 'Customer: ACME Ltd', 'Page 1 (1)']) if (!ft.includes(s)) throw new Error('Connector-Vorschau fehlt: ' + s);
        await designer.screenshot({ path: path.join(OUT, '7-designer-connector-html.png') });
        await designer.click('[data-pv="edit"]');
        fs.writeFileSync(path.join(OUT, 'export-demo.html'), await designer.evaluate(() => document.getElementById('export-frame').srcdoc));
      });
      await step('Arbeitskopie überlebt Neuladen; Original .rdl zeigt XPath', async () => {
        await designer.reload();
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Nr. INV-42'), null, { timeout: 8000 }).catch(async (e) => {
          await designer.screenshot({ path: path.join(OUT, 'fehler-designer.png') });
          const keys = await designer.evaluate(() => Object.keys(localStorage).filter((k) => /rd\.work/.test(k)).map((k) => k + ' ' + (localStorage.getItem(k).includes('Nr. ') ? 'MIT' : 'OHNE') + ' ' + localStorage.getItem(k).length));
          throw new Error('nach Neuladen: ' + JSON.stringify(keys) + (await designer.locator('#d-msg').innerText()) + ' | ' + errors.join(' / ') + ' | ' + (await designer.locator('#paper').innerText()).slice(0, 200));
        });
        await opt(); await designer.click('[data-src="rdl"]');
        await designer.waitForFunction(() => !document.getElementById('paper').innerText.includes('Nr. INV-42'));
        await designer.click('#paper .rd-text:has-text("INV-42")');
        const t = await designer.locator('#inspect').innerText();
        if (!t.includes('/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP/tns:INVOICE_NO')) throw new Error('Inspektor: ' + t);
        await opt(); await designer.click('[data-src="design"]');
        await designer.click('.tabs [data-tab="inspect"]');
      });
      await step('Designer: Logo aus IFS „Report Images“ statt Platzhalter', async () => {
        await designer.waitForFunction(() => { const i = document.querySelector('#paper img.rd-img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 10000 });
      });
      await designer.screenshot({ path: path.join(OUT, '4-designer-demo.png') });
      await opt();
      await designer.screenshot({ path: path.join(OUT, '4b-vorschau-optionen.png') });
      await designer.click('#opt-toggle');
      await step('Designer: „Nur Beispiel“ füllt aus dem Schema, echte Beschriftungen bleiben (gemerkt)', async () => {
        await opt(); await designer.click('[data-data="sample"]');
        await designer.waitForFunction(() => document.querySelectorAll('#paper tbody tr.rd-repeat').length === 3);
        const pill = await designer.locator('#lbl-state').innerText();
        if (!/echt \(en\)/.test(pill)) throw new Error('Beschriftungen: ' + pill);
        if (!(await designer.locator('#paper').innerText()).includes('Invoice Number:')) throw new Error('echte Beschriftung fehlt');
      });
      await step('Beschriftungen: fehlen sie (andere Sprache), holt der Designer sie selbst (NO_PRINTOUT); auch das Original-.rdl zeigt sie', async () => {
        const before = mock.log.filter((l) => /ReportPrintRequest/.test(l.path)).length;
        await opt(); await designer.fill('#t-lang', 'de');
        await opt(); await designer.press('#t-lang', 'Enter');
        await designer.waitForFunction(() => document.getElementById('lbl-state').textContent === 'echt (de)', null, { timeout: 15000 }).catch(async (e) => { throw new Error((await designer.locator('#d-msg').innerText()) + ' | ' + (await designer.locator('#lbl-state').innerText()) + ' | ' + mock.log.slice(-5).map((l) => l.method + ' ' + l.path).join(' ; ')); });
        const prints = mock.log.filter((l) => /ReportPrintRequest/.test(l.path)).map((l) => JSON.parse(l.body));
        if (prints.length !== before + 1 || prints[prints.length - 1].LanguageCode !== 'de' || prints[prints.length - 1].LogicalPrinter !== 'No Printout') throw new Error('Druck: ' + JSON.stringify(prints.slice(-1)));
        if (await designer.locator('#paper .rd-ph').count()) throw new Error('Platzhalter-Markierung bleibt');
        // Original .rdl: liest per XPath aus dem XML – dort müssen die echten Texte stehen
        await opt(); await designer.click('[data-src="rdl"]');
        await designer.waitForFunction(() => document.getElementById('paper').innerText.includes('Invoice Number:'), null, { timeout: 5000 }).catch(async () => { throw new Error('Original .rdl ohne echte Beschriftung: ' + (await designer.locator('#paper').innerText()).slice(0, 200)); });
        await opt(); await designer.click('[data-src="design"]');
        // Knopf holt erneut (z. B. nach Änderungen in IFS)
        await opt(); await designer.click('#lbl-fetch');
        await designer.waitForFunction(() => !document.getElementById('lbl-fetch').disabled, null, { timeout: 15000 });
        await opt(); await designer.fill('#t-lang', 'en');
        await opt(); await designer.press('#t-lang', 'Enter');
        await designer.waitForFunction(() => document.getElementById('lbl-state').textContent === 'echt (en)');
      });
      await step('Designer: „Ausgeblendete zeigen“ markiert bedingte Elemente', async () => {
        await opt(); await designer.click('[data-data="ifs"]');
        await opt(); await designer.click('[data-cond="show"]');
        await designer.waitForSelector('#paper .rd-hidden:has-text("Hidden note")');
        await opt(); await designer.click('[data-cond="apply"]');
      });

      if (mock.hasSamples) {
        await step('Echtes IFS-Layout: Archiv-Eintrag 388 laden (Fallback auf Daten-XML)', async () => {
          await sp.click('#report-combo input');
          await sp.fill('#report-combo input', 'CUSTOMER');
          await sp.click('#report-combo .combo-option:has-text("CUSTOMER_ORDER_CONF_REP")');
          await sp.waitForFunction(() => /\.rdl$/.test(document.querySelector('#layout-combo input').value));
          await sp.click('#open-designer');
          await designer.waitForFunction(() => /CUSTOMER_ORDER_CONF_REP/.test(document.getElementById('d-title').textContent), null, { timeout: 15000 });
          await designer.click('#fill-real');
          await designer.click('[data-fill="rk"]');
          await designer.fill('#opt-rk', '388');
          await designer.click('#run-archive');
          await designer.waitForFunction(() => /ResultKey 388/.test(document.getElementById('d-sub').textContent), null, { timeout: 30000 });
          await designer.waitForFunction(() => document.querySelector('#paper').innerText.includes('DHL Logistics'), null, { timeout: 20000 });
          const src = await designer.locator('#d-source').innerText();
          if (!/ohne Beschriftungen/.test(src)) throw new Error('Quelle: ' + src);
          await designer.waitForFunction(() => { const i = document.querySelector('#paper .rd-head img.rd-img'); return i && i.naturalWidth > 0; }, null, { timeout: 10000 }).catch(async (e) => {
            const info = await designer.$$eval('#paper .rd-graphic', (ns) => ns.slice(0, 3).map((n) => n.dataset.imgCandidates + ' ' + n.className + ' ' + n.innerHTML.slice(0, 80)));
            throw new Error('Logo fehlt: ' + info.join(' | ') + ' unknown=' + mock.state.unknown.join(','));
          });
          await designer.click('.tabs [data-tab="notes"]');
        });
        await designer.waitForTimeout(800);
        await designer.screenshot({ path: path.join(OUT, '5-designer-ifs-layout.png') });
        await opt(); await designer.click('[data-data="mixed"]');
        await designer.waitForTimeout(500);
        await designer.screenshot({ path: path.join(OUT, '6-designer-ifs-layout-beispielzeilen.png') });
        await step('Echtes IFS-Layout: Connector-HTML ist CSS-2-konform und enthält die Werte', async () => {
          await designer.click('[data-pv="export"]');
          await designer.click('.tabs [data-tab="html"]');
          await designer.waitForFunction(() => (document.getElementById('export-frame').srcdoc || '').includes('DHL Logistics'), null, { timeout: 20000 });
          const lint = await designer.locator('#hx-lint').innerText();
          if (!/bestanden/.test(lint)) throw new Error('CSS-2-Prüfung: ' + lint);
          const ft = await designer.frameLocator('#export-frame').locator('body').innerText();
          for (const s of ['DHL Logistics', '*1007', 'SE - SWEDEN', '10 Days Net']) if (!ft.includes(s)) throw new Error('fehlt: ' + s);
          await designer.waitForTimeout(500);
          await designer.screenshot({ path: path.join(OUT, '8-connector-html-ifs-layout.png') });
          // Code-Ansicht: volle Panelbreite, auch bei schmalem Fenster
          await designer.click('[data-pv="edit"]');
          for (const [w, view] of [[1600, 'both'], [1280, 'html'], [1280, 'pdf'], [1000, 'html'], [1280, 'both']]) {
            await designer.click(`[data-view="${view}"]`);
            await designer.setViewportSize({ width: w, height: 900 });
            await designer.waitForTimeout(200);
            const m = await designer.evaluate(() => {
              const tb = document.querySelector('[data-tab-body="html"]');
              const code = document.getElementById('hx-code');
              return { tab: tb.clientWidth, code: code.clientWidth, side: document.getElementById('pane-side').clientWidth };
            });
            await designer.screenshot({ path: path.join(OUT, `9-html-tab-${w}-${view}.png`) });
            if (m.code < m.tab - 40 || m.side < 280) throw new Error(`Breite ${w}, Ansicht ${view}: ` + JSON.stringify(m));
          }
          await designer.setViewportSize({ width: 1600, height: 1000 });
          fs.writeFileSync(path.join(OUT, 'export-ifs-layout.html'), await designer.evaluate(() => document.getElementById('export-frame').srcdoc));
          await designer.click('[data-pv="edit"]');
        });
      }
      await step('Sprache: Flagge EN schaltet Side Panel und Designer um, DE wieder zurück', async () => {
        await sp.click('.lang-switch [data-lang="en"]');
        await sp.waitForFunction(() => document.querySelector('#open-designer').textContent.trim() === 'Open designer', null, { timeout: 5000 }).catch(async () => { throw new Error('SP: ' + (await sp.locator('#open-designer').innerText()) + ' lang=' + (await sp.evaluate(() => document.documentElement.lang))); });
        await designer.waitForFunction(() => document.getElementById('fill-real').textContent.trim() === 'Fill with real data', null, { timeout: 5000 }).catch(async () => { throw new Error('Designer: ' + JSON.stringify(await designer.evaluate(() => ({ t: document.getElementById('fill-real').textContent, lang: document.documentElement.lang, ls: localStorage.getItem('rd.uiLang'), sw: !!document.querySelector('.lang-switch') })))); });
        if ((await designer.locator('#flow-open').innerText()).trim() !== 'Create/update Flow') throw new Error('Flow-Knopf: ' + (await designer.locator('#flow-open').innerText()));
        await opt();
        await designer.click('.tabs [data-tab="inspect"]');
        await designer.click('#paper .rd-text:has-text("INV-42")').catch(() => {});
        await designer.click('#fill-real');
        await designer.waitForTimeout(400);
        await designer.screenshot({ path: path.join(OUT, '20-designer-englisch.png') });
        await designer.keyboard.press('Escape');
        await designer.click('#flow-open');
        await designer.waitForTimeout(300);
        await designer.keyboard.press('Escape');
        await sp.screenshot({ path: path.join(OUT, '20-sidepanel-englisch.png'), fullPage: true });
        const miss = [...new Set([...(await sp.evaluate(() => [...window.__i18nMissing])), ...(await designer.evaluate(() => [...window.__i18nMissing]))])];
        fs.writeFileSync(path.join(OUT, 'i18n-missing.txt'), miss.join('\n'));
        await sp.click('.lang-switch [data-lang="de"]');
        await designer.waitForFunction(() => document.getElementById('fill-real').textContent.trim() === 'Mit echten Daten füllen', null, { timeout: 5000 }).catch(async () => { throw new Error('zurück: ' + (await designer.locator('#fill-real').innerText())); });
        if ((await sp.locator('#open-designer').innerText()).trim() !== 'Designer öffnen') throw new Error('zurück auf Deutsch fehlgeschlagen');
      });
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
