// Flow-Seite: Verbindung (Token aus dem Flow-Designer), Package, CSS2-Testblatt, Report-Flows.
import { createFlowClient, designerUrl, uniqueName, rdTag, parseRdTag } from '../lib/flow-connect.js';
import { buildTestFlow, testSheetScript, testVariants, testQuestions } from '../lib/flow-testsheet.js';
import { withInlineCss } from '../lib/html-export.js';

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
async function refresh() {
  const pill = $('flow-pill');
  const token = await getToken();
  $('flow-hint').hidden = !!token;
  if (!token) {
    pill.textContent = 'kein Flow-Token';
    pill.className = 'pill warn';
    $('card-test').classList.add('is-disabled');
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
  fillSelect($('f-pkg'), packages.map((x) => ({ value: x.id, label: x.name + (parseRdTag(x.description) ? '  ★' : '') })), pkgId, '– Package wählen –');
  const fs = connectors.filter((c) => /filesystem/i.test(c.type || ''));
  fillSelect($('t-conn'), fs.map((c) => ({ value: c.id, label: c.name })), p.fileSystemConnectorId, fs.length ? null : '– kein File-System-Connector –');
  $('pkg-new').hidden = packages.some((x) => x.name === PACKAGE_NAME);
  updateCards();
}

function updateCards() {
  const ok = !!(state.orgId && $('f-pkg').value);
  $('card-test').classList.toggle('is-disabled', !ok);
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

refresh().catch((err) => message('flow-msg', 'error', err.message));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[TOKEN_KEY] && !changes[TOKEN_KEY].oldValue) refresh().catch(() => {});
});
