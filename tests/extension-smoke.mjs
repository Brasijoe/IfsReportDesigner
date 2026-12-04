// Lädt die entpackte Extension in Chromium und prüft, dass Service Worker, Side Panel und
// Designer ohne Fehler starten und chrome.storage/Crypto echt funktionieren.
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-ext-'));
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true,
  channel: 'chromium',
  args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`]
});
let failed = 0;
const check = (name, ok, info = '') => { if (!ok) failed++; console.log(`${ok ? '✓' : '✗'} ${name}${info ? ' – ' + info : ''}`); };
try {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const id = new URL(sw.url()).host;
  check('Service Worker läuft', !!id, id);
  const errors = [];
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`chrome-extension://${id}/src/sidepanel/sidepanel.html`);
  await page.waitForSelector('#lock-setup:not([hidden])');
  await page.fill('#mp-new', 'master-pass-1');
  await page.fill('#mp-new2', 'master-pass-1');
  await page.click('#mp-set');
  await page.waitForSelector('#conn-form:not([hidden])');
  const stored = await page.evaluate(() => chrome.storage.local.get(null));
  check('Side Panel: Master-Passwort in echtem chrome.storage', !!stored['rd.credSalt'] && !!stored['rd.credVerifier']);
  const d = await ctx.newPage();
  d.on('pageerror', (e) => errors.push(e.message));
  await d.goto(`chrome-extension://${id}/src/designer/designer.html`);
  await d.waitForSelector('#d-msg .msg');
  check('Designer startet', (await d.locator('#d-msg').innerText()).includes('Noch kein Report'));
  const f = await ctx.newPage();
  f.on('pageerror', (e) => errors.push(e.message));
  await f.goto(`chrome-extension://${id}/src/flow/flow.html`);
  await f.waitForFunction(() => document.getElementById('flow-pill').textContent.includes('kein'));
  check('Flow-Seite startet (ohne Token)', await f.isVisible('#flow-hint'));
  check('Keine Skriptfehler', errors.length === 0, errors.join(' | '));
} finally {
  await ctx.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
