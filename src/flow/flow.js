// Flow-Seite: Verbindung (Token aus dem Flow-Designer), Package, CSS2-Testblatt, Report-Flows.
import { createFlowClient, designerUrl, uniqueName, rdTag, parseRdTag, jwtExpiresAt } from '../lib/flow-connect.js';
import { buildTestFlow, testSheetScript, testVariants, testQuestions } from '../lib/flow-testsheet.js';
import { withInlineCss } from '../lib/html-export.js';
import { loadJob } from '../lib/job.js';
import { createCombobox, autoEnhanceSelects } from '../ui/combobox.js';
autoEnhanceSelects(document.body); // jede Auswahlliste mit Sofort-Filter
import { createStore } from '../lib/store.js';
import { createIfsClient } from '../lib/ifs-client.js';
import { createIfsApi } from '../lib/ifs-api.js';
import { parseXml } from '../lib/xml-utils.js';
import { importRdl } from '../lib/rdl-import.js';
import { createDesignStore } from '../lib/design-store.js';
import { parseXsd } from '../lib/xsd-sample.js';
import { shapeFromModel } from '../lib/data-json.js';
import { buildReportsCode, publishReport, createRuntimeFlow, createRuntimeTestApp, listFlowDesigns } from '../lib/flow-publish.js';

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'rd.flowToken';
const PREFS_KEY = 'rd.flowPrefs';
const PACKAGE_NAME = 'IFS Report Designer';

const state = { orgId: null, packages: [], connectors: [], userId: null };

async function getToken() {
  const { [TOKEN_KEY]: t } = await chrome.storage.session.get(TOKEN_KEY);
  return t && t.token && Date.now() < t.expiresAt ? t.token : null;
}
const flow = createFlowClient({ getToken, onWrite: (m, p) => console.info('[RD] Flow', m, p) });

function message(boxId, kind, html) {
  const box = $(boxId);
  box.innerHTML = '';
  if (!html) return;
  const d = document.createElement('div');
  d.className = 'msg ' + kind;
  if (html instanceof Node) d.append(html);
  else d.textContent = html;
  box.appendChild(d);
}
async function busy(btn, fn) {
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> ' + btn.textContent;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.innerHTML = label;
  }
}
const prefs = async () => (await chrome.storage.local.get(PREFS_KEY))[PREFS_KEY] || {};
const savePrefs = async (p) => chrome.storage.local.set({ [PREFS_KEY]: { ...(await prefs()), ...p } });
function fillSelect(sel, items, value, empty) {
  sel.innerHTML = '';
  if (empty) sel.append(new Option(empty, ''));
  for (const it of items) sel.append(new Option(it.label, it.value));
  if (value && items.some((i) => i.value === value)) sel.value = value;
}
const stamp = () => new Date().toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '');

// ---------- 1. Verbindung ----------
// Package-Auswahl mit Sofort-Filter; das versteckte <select id="f-pkg"> hält den Wert.
const pkgCombo = createCombobox($('pkg-combo'), {
  placeholder: 'Package suchen …',
  onSelect: (it) => {
    $('f-pkg').value = it.value;
    $('f-pkg').dispatchEvent(new Event('change'));
  }
});
// Zweiter Weg: Token direkt aus einem offenen Flow-Designer-Tab lesen (Web-Storage der Seite).
// Kandidaten werden mit whoAmI geprüft; nur ein funktionierender Token wird gemerkt.
async function tokenFromTabs() {
  if (!chrome.tabs || !chrome.tabs.query || !chrome.scripting) return null;
  const tabs = await chrome.tabs.query({ url: 'https://build.novacura.com/*' }).catch(() => []);
  for (const tab of tabs) {
    let found = [];
    try {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const out = [];
          for (const st of [window.sessionStorage, window.localStorage]) {
            for (let i = 0; i < st.length; i++) {
              const v = st.getItem(st.key(i)) || '';
              out.push(...(v.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g) || []));
            }
          }
          return out;
        }
      });
      found = (r && r.result) || [];
    } catch (e) {
      console.warn('[RD] Flow-Tab nicht lesbar', e);
    }
    const now = Date.now();
    const cands = [...new Set(found)].filter((t) => (jwtExpiresAt(t) || now + 1) > now);
    for (const cand of cands) {
      try {
        await createFlowClient({ getToken: async () => cand }).whoAmI();
        const org = /\/organi[sz]ations\/([0-9a-f-]{36})/i.exec(tab.url || '');
        const value = { token: cand, expiresAt: jwtExpiresAt(cand) || now + 45 * 60000, seenAt: now, from: 'tab' };
        if (org) value.orgId = org[1];
        await chrome.storage.session.set({ [TOKEN_KEY]: value });
        return cand;
      } catch {
        /* nächster Kandidat */
      }
    }
  }
  return null;
}

async function noTokenHint() {
  const { 'rd.flowSeen': seen } = await chrome.storage.session.get('rd.flowSeen');
  const tabs = chrome.tabs && chrome.tabs.query ? await chrome.tabs.query({ url: 'https://build.novacura.com/*' }).catch(() => []) : [];
  if (!tabs.length) return 'Kein Flow-Designer-Tab offen. Öffne build.novacura.com in diesem Browser, melde dich an, öffne ein Package und klicke dann hier „Aktualisieren“.';
  if (!seen) return 'Ein Flow-Tab ist offen, aber die Extension hat noch keinen Aufruf an build.novacura.com gesehen. Bitte die Extension unter chrome://extensions neu laden (↻), den Flow-Tab neu laden (F5) und hier „Aktualisieren“.';
  if (!seen.auth) return 'Die Extension sieht Aufrufe an build.novacura.com, aber ohne Anmelde-Token, und im Flow-Tab war kein gültiger Token zu finden. Bitte im Flow-Tab abmelden und neu anmelden, dann hier „Aktualisieren“.';
  return 'Token gesehen, aber er wird nicht angenommen (abgelaufen?). Flow-Tab neu laden (F5), dann hier „Aktualisieren“.';
}

async function refresh() {
  const pill = $('flow-pill');
  let token = await getToken();
  if (!token) token = await tokenFromTabs();
  $('flow-hint').hidden = !!token;
  if (!token) {
    pill.textContent = 'kein Flow-Token';
    pill.className = 'pill warn';
    $('card-test').classList.add('is-disabled');
    $('flow-hint').textContent = await noTokenHint();
    return;
  }
  const { [TOKEN_KEY]: t } = await chrome.storage.session.get(TOKEN_KEY);
  const p = await prefs();
  const orgs = await flow.organisations();
  state.userId = await flow.userId();
  const orgId = [p.orgId, t.orgId].find((o) => o && orgs.some((x) => x.id === o)) || (orgs[0] && orgs[0].id);
  fillSelect($('f-org'), orgs.map((o) => ({ value: o.id, label: o.name })), orgId);
  pill.textContent = 'verbunden';
  pill.className = 'pill ok';
  await loadOrg(orgId);
}

async function loadOrg(orgId) {
  state.orgId = orgId;
  const p = await prefs();
  const [packages, connectors] = await Promise.all([flow.packages(orgId), flow.connectors(orgId).catch(() => [])]);
  state.packages = packages;
  state.connectors = connectors;
  const marked = packages.find((x) => parseRdTag(x.description)) || packages.find((x) => x.name === PACKAGE_NAME);
  const pkgId = [p.packageId].find((id) => id && packages.some((x) => x.id === id)) || (marked && marked.id) || '';
  const pkgItems = packages.map((x) => ({ value: x.id, label: x.name + (parseRdTag(x.description) ? '  ★' : ''), sub: parseRdTag(x.description) ? 'IFS Report Designer' : '' })).sort((a, b) => a.label.localeCompare(b.label));
  fillSelect($('f-pkg'), pkgItems, pkgId, '– Package wählen –');
  pkgCombo.setItems(pkgItems);
  pkgCombo.setValue(pkgItems.find((i) => i.value === $('f-pkg').value) || null);
  const fs = connectors.filter((c) => /filesystem/i.test(c.type || ''));
  fillSelect($('t-conn'), fs.map((c) => ({ value: c.id, label: c.name })), p.fileSystemConnectorId, fs.length ? null : '– kein File-System-Connector –');
  fillSelect($('rt-fs'), fs.map((c) => ({ value: c.id, label: c.name })), p.fileSystemConnectorId, fs.length ? null : '– kein File-System-Connector –');
  const rest = connectors.filter((c) => /rest/i.test(c.type || ''));
  fillSelect($('rt-ifs'), rest.map((c) => ({ value: c.id, label: c.name })), p.ifsConnectorId, '– IFS-Connector wählen –');
  $('pkg-new').hidden = packages.some((x) => x.name === PACKAGE_NAME);
  updateCards();
}

function updateCards() {
  const ok = !!(state.orgId && $('f-pkg').value);
  $('card-test').classList.toggle('is-disabled', !ok);
  $('card-pub').classList.toggle('is-disabled', !ok || !state.job);
  $('card-rt').classList.toggle('is-disabled', !ok);
  $('card-flow').classList.toggle('is-done', ok);
}

$('flow-refresh').addEventListener('click', (e) => busy(e.currentTarget, () => refresh().then(() => message('flow-msg', '', ''), (err) => message('flow-msg', 'error', err.message))));
$('f-org').addEventListener('change', async () => {
  await savePrefs({ orgId: $('f-org').value, packageId: null });
  loadOrg($('f-org').value).catch((err) => message('flow-msg', 'error', err.message));
});
$('f-pkg').addEventListener('change', async () => {
  await savePrefs({ packageId: $('f-pkg').value });
  updateCards();
});
$('pkg-new').addEventListener('click', () => {
  $('pkg-new-name').textContent = PACKAGE_NAME;
  $('pkg-confirm').hidden = false;
});
$('pkg-new-no').addEventListener('click', () => { $('pkg-confirm').hidden = true; });
$('pkg-new-yes').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  try {
    const created = await flow.createPackage(state.orgId, PACKAGE_NAME, `Reports aus dem IFS Report Designer. ${rdTag('package')}`);
    $('pkg-confirm').hidden = true;
    await savePrefs({ packageId: created.id });
    await loadOrg(state.orgId);
    message('flow-msg', 'ok', `Package „${PACKAGE_NAME}“ angelegt.`);
  } catch (err) {
    message('flow-msg', 'error', err.message);
  }
}));

// ---------- 2. Testblatt ----------
$('t-name').value = `RD Test – CSS2-Testblatt ${stamp()}`;
$('t-conn').addEventListener('change', () => savePrefs({ fileSystemConnectorId: $('t-conn').value }));

$('t-create').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  message('t-msg', '', '');
  try {
    const connector = state.connectors.find((c) => c.id === $('t-conn').value);
    if (!connector) throw new Error('Bitte einen File-System-Connector wählen.');
    const packageId = $('f-pkg').value;
    const products = await flow.products(state.orgId, packageId);
    const name = uniqueName($('t-name').value.trim() || 'RD Test – CSS2-Testblatt', products);
    const designer = buildTestFlow({ userId: state.userId, fileSystemConnector: connector });
    // Erst bauen (oben), dann anlegen: schlägt etwas vorher fehl, bleibt kein leeres Asset zurück.
    const app = await flow.createProduct(state.orgId, packageId, { name, type: 'application', description: `CSS2-Testblatt für den PDF-Renderer. ${rdTag('test-css2')}` });
    const res = await flow.saveNewFlow(state.orgId, app.id, designer);
    const box = document.createElement('div');
    box.append(`App „${name}“ angelegt und gespeichert (${res.steps} Steps, ${res.arrows} Pfeile, zurückgelesen). Nicht committet. `);
    const a = document.createElement('a');
    a.href = designerUrl(state.orgId, app.id);
    a.target = '_blank';
    a.textContent = 'Im Flow-Designer öffnen';
    box.append(a);
    message('t-msg', 'ok', box);
    $('t-name').value = `RD Test – CSS2-Testblatt ${stamp()}`;
  } catch (err) {
    message('t-msg', 'error', err.message);
  }
}));

$('t-copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(testSheetScript());
  message('t-msg', 'info', 'FlowScript kopiert (für einen Script-Step mit File-System-Connector). Fragen je Datei:\n' + testQuestions());
});

// Vorschau der Testfälle in Chrome (zum Vergleich mit dem PDF aus Flow)
const variants = testVariants();
for (const v of variants) {
  const b = document.createElement('button');
  b.className = 'secondary';
  b.textContent = v.file.replace(/\.pdf$/, '');
  b.title = v.question;
  b.addEventListener('click', () => {
    for (const x of $('t-variants').children) x.classList.toggle('on', x === b);
    const html = v.html || v.pages.join('').replace(/<\/body><\/html><!DOCTYPE[^>]*><html><head>.*?<\/head><body>/g, '<div style="page-break-before: always"></div>');
    $('t-frame').srcdoc = withInlineCss(html, v.css);
  });
  $('t-variants').append(b);
}

// ---------- 3. Report veröffentlichen ----------
const store = createStore();
const dstore = createDesignStore();
state.job = null;

async function loadPub() {
  const job = await loadJob().catch(() => null);
  state.job = job && job.reportId ? job : null;
  if (!state.job) return updateCards();
  $('pub-job').textContent = `Report ${job.reportId}, Layout ${job.layoutName || '–'} (aus dem Side Panel).`;
  const opts = [];
  const work = await dstore.getWork(job.reportId, job.layoutName).catch(() => null);
  if (work) opts.push({ value: 'work', label: `Arbeitskopie (${new Date(work.savedAt).toLocaleString('de-DE')})` });
  for (const d of await dstore.list(job.reportId).catch(() => [])) opts.push({ value: 'named:' + d.name, label: d.name });
  fillSelect($('pub-design'), opts, opts[0] && opts[0].value, opts.length ? null : '– kein Design gespeichert: im Designer bearbeiten –');
  const p = await prefs();
  $('pub-layout').value = (p.gatewayLayouts || {})[job.reportId] || '';
  if (!$('pub-copy-name').value && job.layoutName) $('pub-copy-name').value = String(job.sourceLayout || job.layoutName).replace(/\.[^.]+$/, '') + 'Flow.rdl';
  const pg = (p.paging || {})[job.reportId] || { mode: 'flow' };
  $('pub-paging').value = pg.mode === 'off' ? 'off' : 'flow';
  $('pub-rows1').value = pg.first || '';
  $('pub-rows2').value = pg.next || '';
  updateCards();
}

const ifsApi = (job) => createIfsApi(createIfsClient({ baseUrl: job.baseUrl, getToken: () => store.getToken(job.baseUrl), clearToken: () => store.clearToken(job.baseUrl) }));

/** Gewähltes Design (Arbeitskopie oder benannt); null, wenn keins gewählt ist. */
async function selectedDesign() {
  const job = state.job;
  const sel = $('pub-design').value;
  if (!sel) return null;
  const design = sel === 'work' ? ((await dstore.getWork(job.reportId, job.layoutName)) || {}).design : await dstore.load(job.reportId, sel.slice(6));
  if (!design) throw new Error('Design nicht gefunden.');
  return { design, name: sel === 'work' ? `Arbeitskopie ${job.layoutName || ''}`.trim() : sel.slice(6) };
}

async function ensureShape() {
  const job = state.job;
  if (!state.shape || state.shapeFor !== job.reportId) {
    const api = ifsApi(job);
    let xsd;
    try {
      xsd = await api.getSchema(job.reportId);
    } catch (e) {
      throw new Error(`Schema (.xsd) konnte nicht aus IFS gelesen werden. Im Side Panel mit IFS verbinden. (${e.message})`);
    }
    state.shape = shapeFromModel(parseXsd(xsd));
    state.shapeFor = job.reportId;
  }
  return state.shape;
}

async function currentEntry() {
  const job = state.job;
  const picked = await selectedDesign();
  if (!picked) throw new Error('Kein Design gewählt. Erst im Designer ein Design bearbeiten oder speichern.');
  const { design } = picked;
  await ensureShape();
  const layoutName = $('pub-layout').value.trim();
  await savePrefs({ gatewayLayouts: { ...((await prefs()).gatewayLayouts || {}), [job.reportId]: layoutName } });
  const paging = { mode: $('pub-paging').value, first: Number($('pub-rows1').value) || null, next: Number($('pub-rows2').value) || null };
  await savePrefs({ paging: { ...((await prefs()).paging || {}), [job.reportId]: paging } });
  return { reportId: job.reportId, layoutName, paging, name: picked.name, design, shape: state.shape, savedAt: new Date().toISOString() };
}

$('pub-code').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  message('pub-msg', '', '');
  try {
    const built = await buildReportsCode({ entry: await currentEntry() });
    $('pub-pre').hidden = false;
    $('pub-pre').textContent = built.code.replace(/\/\*rd:[^*]*\*\//g, '/*rd:…*/');
    message('pub-msg', built.warnings.length ? 'warn' : 'ok', `${Math.round(built.code.length / 1024)} KB FlowScript erzeugt. ${built.paging}` + (built.warnings.length ? ' Hinweise: ' + built.warnings.join(' · ') : ''));
  } catch (err) {
    message('pub-msg', 'error', err.message);
  }
}));

$('pub-go').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  message('pub-msg', '', '');
  try {
    const entry = await currentEntry();
    const r = await publishReport({ flow, orgId: state.orgId, packageId: $('f-pkg').value, entry });
    message('pub-msg', 'ok', `Modul RdReports ${r.created ? 'angelegt' : 'aktualisiert'} und committet. ${r.paging} Enthaltene Reports: ${r.reports.join(', ')}.` + (r.warnings.length ? ' Hinweise: ' + r.warnings.join(' · ') : ''));
  } catch (err) {
    message('pub-msg', 'error', err.message);
  }
}));

// Als externes Layout kopieren: IFS-Layout (leer, ExternalReport) + Design + sofort in Flow veröffentlichen
$('pub-copy').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  message('pub-copy-msg', '', '');
  const job = state.job;
  const name = $('pub-copy-name').value.trim();
  let created = null;
  try {
    if (!job) throw new Error('Erst im Side Panel Report und Layout wählen.');
    if (!state.orgId || !$('f-pkg').value) throw new Error('Erst mit Flow verbinden und ein Package wählen.');
    if (!name) throw new Error('Namen für das neue Layout eingeben, z. B. „…Flow.rdl“.');
    const api = ifsApi(job);
    await ensureShape();
    // Quelle: gewähltes Design, sonst Import aus dem Quell-.rdl (nie aus einem externen Layout)
    let design = ((await selectedDesign()) || {}).design;
    if (!design) {
      const src = job.sourceLayout || job.layoutName;
      if (!src || !/\.rdl$/i.test(src)) throw new Error('Kein Design gewählt und kein .rdl-Layout als Quelle. Im Side Panel ein .rdl-Layout wählen.');
      design = importRdl(parseXml(await api.getLayout(job.reportId, src), 'Layout (.rdl)'), { shape: state.shape, reportId: job.reportId, layoutName: src }).design;
    }
    design = JSON.parse(JSON.stringify(design));
    created = await api.createExternalLayout({ reportId: job.reportId, layoutName: name, layoutTitle: $('pub-copy-title').value.trim(), onStep: (t) => message('pub-copy-msg', 'info', t + ' …') });
    const layoutName = created.LayoutName;
    // Design für das neue Layout: Arbeitskopie (Designer öffnet sie) und benanntes Design
    await dstore.setWork(job.reportId, layoutName, design);
    const taken = new Set((await dstore.list(job.reportId)).map((d) => d.name));
    let dname = `Extern: ${layoutName}`;
    for (let i = 2; taken.has(dname); i++) dname = `Extern: ${layoutName} (${i})`;
    await dstore.save(job.reportId, dname, design);
    message('pub-copy-msg', 'info', 'In Flow veröffentlichen …');
    const paging = { mode: $('pub-paging').value, first: Number($('pub-rows1').value) || null, next: Number($('pub-rows2').value) || null };
    const entry = { reportId: job.reportId, layoutName, paging, name: dname, design, shape: state.shape, savedAt: new Date().toISOString() };
    const r = await publishReport({ flow, orgId: state.orgId, packageId: $('f-pkg').value, entry });
    await savePrefs({ gatewayLayouts: { ...((await prefs()).gatewayLayouts || {}), [job.reportId]: layoutName } });
    await savePrefs({ paging: { ...((await prefs()).paging || {}), [job.reportId]: paging } });
    await loadPub();
    $('pub-design').value = 'named:' + dname;
    message('pub-copy-msg', 'ok', `Layout „${layoutName}“ in IFS angelegt (External Reports Gateway, leer). Design als „${dname}“ gespeichert und in Flow veröffentlicht (RdReports ${r.created ? 'angelegt' : 'aktualisiert'}). Zum Weiterarbeiten im Side Panel das Layout „${layoutName}“ wählen.` + (r.warnings.length ? ' Hinweise: ' + r.warnings.join(' · ') : ''));
  } catch (err) {
    message('pub-copy-msg', 'error', (created ? `Layout „${created.LayoutName}“ ist in IFS angelegt, aber: ` : '') + err.message + (created ? ' Mit „In Flow veröffentlichen“ (Gateway-Layout = neuer Name) erneut versuchen.' : ''));
  }
}));

// Aus Flow laden: veröffentlichte Designs zurückholen
const fromFlow = { list: [] };
const entryLabel = (e) => `${e.reportId} – ${e.layoutName || 'alle Gateway-Layouts'}${e.savedAt ? ' (' + new Date(e.savedAt).toLocaleString('de-DE') + ')' : ''}`;
$('pub-from-list').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  message('pub-from-msg', '', '');
  try {
    fromFlow.list = await listFlowDesigns({ flow, orgId: state.orgId, packageId: $('f-pkg').value });
    const mine = state.job ? fromFlow.list.filter((x) => x.reportId === state.job.reportId) : [];
    const others = fromFlow.list.filter((x) => !mine.includes(x));
    const opts = [...mine, ...others].map((x) => ({ value: String(fromFlow.list.indexOf(x)), label: entryLabel(x) }));
    fillSelect($('pub-from'), opts, opts[0] && opts[0].value, opts.length ? null : '– keine Designs im Modul RdReports –');
    message('pub-from-msg', opts.length ? 'ok' : 'info', opts.length ? `${opts.length} veröffentlichte(s) Design(s) gefunden.` : 'Im gewählten Package gibt es noch keine veröffentlichten Designs.');
  } catch (err) {
    message('pub-from-msg', 'error', err.message);
  }
}));
$('pub-from-load').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  message('pub-from-msg', '', '');
  try {
    const entry = fromFlow.list[Number($('pub-from').value)];
    if (!entry) throw new Error('Erst „Liste aus Flow holen“ und ein Design wählen.');
    const taken = new Set((await dstore.list(entry.reportId)).map((d) => d.name));
    const base = `Flow: ${entry.layoutName || entry.reportId} (${new Date(entry.savedAt || Date.now()).toLocaleDateString('de-DE')})`;
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base} (${i})`;
    await dstore.save(entry.reportId, name, entry.design);
    if (entry.layoutName) await savePrefs({ gatewayLayouts: { ...((await prefs()).gatewayLayouts || {}), [entry.reportId]: entry.layoutName } });
    if (entry.paging) await savePrefs({ paging: { ...((await prefs()).paging || {}), [entry.reportId]: entry.paging } });
    await loadPub();
    if (state.job && state.job.reportId === entry.reportId) $('pub-design').value = 'named:' + name;
    message('pub-from-msg', 'ok', `Als „${name}“ gespeichert. Im Designer unter „Gespeicherte Designs“ öffnen und weiterbearbeiten.` + (state.job && state.job.reportId !== entry.reportId ? ` (Gehört zu ${entry.reportId}: dort im Side Panel den Report wählen.)` : ''));
  } catch (err) {
    message('pub-from-msg', 'error', err.message);
  }
}));

// ---------- 4. Laufzeit-Flow ----------
$('rt-ifs').addEventListener('change', () => savePrefs({ ifsConnectorId: $('rt-ifs').value }));
$('rt-go').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  message('rt-msg', '', '');
  try {
    const ifsConnector = state.connectors.find((c) => c.id === $('rt-ifs').value);
    const fileSystemConnector = state.connectors.find((c) => c.id === $('rt-fs').value);
    if (!ifsConnector) throw new Error('Bitte den IFS-Connector wählen.');
    if (!fileSystemConnector) throw new Error('Bitte einen File-System-Connector wählen.');
    const r = await createRuntimeFlow({ flow, orgId: state.orgId, packageId: $('f-pkg').value, name: $('rt-name').value.trim(), ifsConnector, fileSystemConnector, userId: state.userId });
    const box = document.createElement('div');
    const gwText = r.gatewayCreated ? ' Modul RdGateway angelegt und committet.' : r.gatewayUpdated ? ' Modul RdGateway aktualisiert und committet.' : '';
    box.append(r.existing
      ? `Laufzeit-Flow „${r.name}“ (Tag IfsReportGateway) ist vorhanden und wird genutzt, nichts angelegt.${gwText} `
      : `„${r.name}“ angelegt, getaggt und gespeichert (${r.steps} Steps, zurückgelesen, nicht committet).${gwText}${r.tagWarning ? ' ' + r.tagWarning : ''} `);
    const a = document.createElement('a');
    a.href = designerUrl(state.orgId, r.id);
    a.target = '_blank';
    a.textContent = 'Im Flow-Designer öffnen';
    box.append(a);
    message('rt-msg', 'ok', box);
  } catch (err) {
    message('rt-msg', 'error', err.message);
  }
}));

$('rt-test').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  message('rt-test-msg', '', '');
  try {
    const ifsConnector = state.connectors.find((c) => c.id === $('rt-ifs').value);
    const fileSystemConnector = state.connectors.find((c) => c.id === $('rt-fs').value);
    if (!ifsConnector) throw new Error('Bitte den IFS-Connector wählen (für die Logos).');
    if (!fileSystemConnector) throw new Error('Bitte einen File-System-Connector wählen.');
    const job = await loadJob().catch(() => null);
    if (!job || !job.reportId || !job.xml) throw new Error('Kein Report-XML vorhanden. Im Side Panel einen Report holen (Druck auf NO_PRINTOUT).');
    const test = { reportKey: job.reportId, layoutName: $('pub-layout').value.trim(), locale: job.numberFormatting || 'en-US', xml: job.xml };
    const r = await createRuntimeTestApp({ flow, orgId: state.orgId, packageId: $('f-pkg').value, name: `RD Test – Laufzeit ${job.reportId} ${stamp()}`, test, ifsConnector, fileSystemConnector, userId: state.userId });
    const box = document.createElement('div');
    box.append(`Test-App „${r.name}“ angelegt und gespeichert (${r.steps} Steps, zurückgelesen, nicht committet).${job.xmlKind === 'data' ? ' Hinweis: nur Daten-XML ohne Beschriftungen.' : ''} Im Designer öffnen, committen und starten. `);
    const a = document.createElement('a');
    a.href = designerUrl(state.orgId, r.id);
    a.target = '_blank';
    a.textContent = 'Im Flow-Designer öffnen';
    box.append(a);
    message('rt-test-msg', 'ok', box);
  } catch (err) {
    message('rt-test-msg', 'error', err.message);
  }
}));

loadPub().catch(() => {});
refresh().catch((err) => message('flow-msg', 'error', err.message));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[TOKEN_KEY] && !changes[TOKEN_KEY].oldValue) refresh().catch(() => {});
});
