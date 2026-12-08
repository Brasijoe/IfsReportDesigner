// Designer-Tab: Design-JSON bearbeiten (aus dem .rdl importiert), Vorschau mit Report-Daten,
// daneben das IFS-PDF. Zum Vergleich lässt sich das Original-.rdl direkt darstellen.
import { createStore } from '../lib/store.js';
import { createIfsClient } from '../lib/ifs-client.js';
import { createIfsApi } from '../lib/ifs-api.js';
import { parseXml, normalizeReportXml, createEvaluator, serializeXml } from '../lib/xml-utils.js';
import { parseXsd, generateSample, enrichWithSample } from '../lib/xsd-sample.js';
import { createRenderer, describeLayout } from '../lib/rdl-render.js';
import { loadJob, onJobChange, listenForFocus } from '../lib/job.js';
import { shapeFromModel, xmlToJson, listPaths } from '../lib/data-json.js';
import { importRdl, DESIGN_FORMAT } from '../lib/rdl-import.js';
import { createDesignRenderer } from '../lib/design-render.js';
import { validateDesign } from '../lib/design-schema.js';
import { parse, quote, pathsOf } from '../lib/expr.js';
import { exportConnect, withInlineCss, flowScriptCall, blobToDataUrl } from '../lib/html-export.js';
import { createDesignStore } from '../lib/design-store.js';
import { snapRect } from '../lib/snap.js';
import { insertAbs } from '../lib/arrange.js';
import { OPS, ruleToExpr, partToExpr, condsToExpr } from '../lib/value-rules.js';
import { buildFieldIndex, absKey, guessFormat, isNumeric } from '../lib/field-names.js';
import { autoEnhanceSelects, createCombobox } from '../ui/combobox.js';
import { LANGUAGE_CODES, LANG_RE } from '../lib/translations.js';
import { levelsOf, levelsOfJson, levelLabel, suggestKeys, checkExtra, jsonWithExtras } from '../lib/extra-fields.js';
import { saveJob } from '../lib/job.js';
import { initI18n } from '../ui/i18n.js';
initI18n(); // Sprachumschaltung DE/EN (Flaggen in der Kopfzeile)
import { reportIdToProjection } from '../lib/ifs-api.js';
import { fetchReportData, printLayoutFor } from '../lib/report-data.js';
import { createFlowClient } from '../lib/flow-connect.js';
import { buildReportsCode, publishReport, listFlowDesigns } from '../lib/flow-publish.js';
autoEnhanceSelects(document.body); // jede Auswahlliste mit Sofort-Filter

const $ = (id) => document.getElementById(id);
const store = createStore();
const dstore = createDesignStore();

const PREF_KEY = 'rd.designerPrefs';
const prefs = { pv: 'edit', hx: 'html', src: 'design', data: 'ifs', cond: 'apply', page: 'first', view: 'both', rows: 3, zoom: 80, locale: null, dview: 'json', guides: true, autoArrange: true, pro: false, withLabel: true };
try {
  Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}'));
} catch { /* ohne gespeicherte Einstellungen */ }
const savePrefs = () => {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch { /* egal */ }
};

const S = {
  images: null, imageBlobs: new Map(), job: null, rdlDoc: null, xsdModel: null, xsdError: null, pdfUrl: null, layoutInfo: null,
  shape: null, xmlDoc: null, dataJson: null,
  oldR: null, newR: null,
  design: null, designNote: null, importInfo: null, index: new Map(), sel: null, undo: [], redo: [], savedAt: null
};

function msg(kind, text) {
  const d = document.createElement('div');
  d.className = 'msg ' + kind;
  d.textContent = text;
  $('d-msg').appendChild(d);
  return d;
}
const clearMsg = () => ($('d-msg').innerHTML = '');
const el = (tag, props = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (v !== undefined && v !== null && v !== false) n[k] = v;
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c);
  return n;
};

function apiFor(job) {
  return createIfsApi(createIfsClient({
    baseUrl: job.baseUrl,
    getToken: () => store.getToken(job.baseUrl),
    clearToken: () => store.clearToken(job.baseUrl)
  }));
}

// ---------- Toolbar ----------
function bindSeg(attr, key, after) {
  const buttons = document.querySelectorAll(`[data-${attr}]`);
  const sync = () => buttons.forEach((b) => b.classList.toggle('on', b.dataset[attr] === prefs[key]));
  buttons.forEach((b) => b.addEventListener('click', () => {
    prefs[key] = b.dataset[attr];
    sync();
    savePrefs();
    (after || render)();
  }));
  sync();
}
bindSeg('src', 'src');
bindSeg('data', 'data');
bindSeg('cond', 'cond');
bindSeg('page', 'page');
bindSeg('view', 'view', applyView);
bindSeg('dview', 'dview', showData);
bindSeg('hx', 'hx', showExport);
bindSeg('pv', 'pv', applyPreview);
document.querySelectorAll('[data-src],[data-data],[data-cond],[data-page]').forEach((b) => b.addEventListener('click', () => syncOptDot()));

// Vorschau-Optionen: selten gebrauchte Schalter in einem Ausklappbereich
function setOptOpen(on) {
  $('opt-panel').hidden = !on;
  $('opt-toggle').setAttribute('aria-expanded', String(on));
}
$('opt-toggle').addEventListener('click', () => setOptOpen($('opt-panel').hidden));
document.addEventListener('pointerdown', (e) => {
  if (!$('opt-panel').hidden && !e.target.closest('.tb-pop') && !e.target.closest('.combo-list')) setOptOpen(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('opt-panel').hidden) setOptOpen(false); });
$('t-rows').value = prefs.rows;
$('t-rows').addEventListener('change', () => {
  prefs.rows = Math.max(1, Math.min(20, Number($('t-rows').value) || 3));
  savePrefs();
  render();
});
$('t-locale').addEventListener('change', () => {
  prefs.locale = $('t-locale').value.trim() || 'en-US';
  savePrefs();
  render();
});
$('t-zoom').value = prefs.zoom;
$('t-zoom').addEventListener('input', () => {
  prefs.zoom = Number($('t-zoom').value);
  $('paper').style.zoom = prefs.zoom / 100;
  $('export-frame').style.zoom = prefs.zoom / 100;
  savePrefs();
});
async function applyPreview() {
  const exp = prefs.pv === 'export' && prefs.src === 'design';
  document.body.classList.toggle('pv-export', exp);
  $('paper').hidden = exp;
  $('export-frame').hidden = !exp;
  if (exp) await refreshHtml();
}
function applyView() {
  $('workspace').className = 'workspace view-' + prefs.view;
}
applyView();

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));
function selectTab(tab) {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x.dataset.tab === tab));
  document.querySelectorAll('[data-tab-body]').forEach((x) => (x.hidden = x.dataset.tabBody !== tab));
  if (tab === 'html') refreshHtml();
  if (tab === 'design') refreshDesignTab();
}
const tabShown = (tab) => !document.querySelector(`[data-tab-body="${tab}"]`).hidden;

// ---------- Laden ----------
async function loadAll(job) {
  clearMsg();
  S.job = job;
  S.rdlDoc = S.xsdModel = S.xsdError = S.shape = null;
  S.layoutInfo = null;
  S.design = S.designNote = S.importInfo = null;
  S.sel = null;
  S.undo = [];
  S.redo = [];
  if (S.pdfUrl) URL.revokeObjectURL(S.pdfUrl);
  S.pdfUrl = null;
  $('paper').innerHTML = '';
  $('pdf-frame').removeAttribute('src');
  $('pdf-open').hidden = true;
  if (!job) {
    $('d-title').textContent = 'Report Designer';
    return;
  }
  $('d-title').textContent = `${job.reportId}${job.reportTitle ? ' – ' + job.reportTitle : ''}`;
  $('d-sub').textContent = [job.layoutName && `Layout ${job.layoutName}`, job.sourceLayout && job.sourceLayout !== job.layoutName && `Vorlage ${job.sourceLayout}`, job.resultKey && `ResultKey ${job.resultKey}`, job.printJobId && `Druckauftrag ${job.printJobId}`, new URL(job.baseUrl).host].filter(Boolean).join(' · ');
  if (!prefs.locale) prefs.locale = job.numberFormatting || 'en-US';
  $('t-locale').value = prefs.locale;
  const src = $('d-source');
  src.textContent = job.xmlKind === 'full' ? 'echte Daten (mit Beschriftungen)' : job.xmlKind === 'data' ? 'echte Daten (ohne Beschriftungen)' : 'Beispieldaten';
  src.title = job.xmlKind === 'full' ? 'Volles XML aus dem Druckauftrag' : job.xmlKind === 'data' ? 'Daten-XML aus dem Archiv' : 'Ohne IFS-Daten: Beispielwerte aus dem Schema (.xsd)';
  $('fill-real').disabled = !job.baseUrl;
  $('flow-open').disabled = !job.reportId;
  src.className = 'pill ' + (job.xmlKind === 'full' ? 'ok' : 'warn');

  const api = apiFor(job);
  $('html-info').textContent = 'lädt …';
  const tasks = [];
  const rdlName = job.sourceLayout || (job.layoutName && !job.layoutExternal && /\.rdl$/i.test(job.layoutName) ? job.layoutName : null);
  if (rdlName) {
    tasks.push(api.getLayout(job.reportId, rdlName).then((t) => {
      S.rdlDoc = parseXml(t, 'Layout (.rdl)');
      S.layoutInfo = describeLayout(S.rdlDoc);
    }).catch((e) => msg('error', 'Layout nicht geladen: ' + e.message)));
  } else {
    msg('warn', job.layoutName ? `Zu „${job.layoutName}“ gibt es kein .rdl-Layout als Vorlage: Import nicht möglich, ein leeres Design ist möglich (Tab „Design“).` : 'Kein Layout gewählt.');
  }
  S.images = null;
  S.imageBlobs = new Map();
  tasks.push(api.listReportImages(job.reportId).then((m) => (S.images = m)).catch(() => (S.images = new Map())));
  tasks.push(api.getSchema(job.reportId).then((t) => (S.xsdModel = parseXsd(t))).catch((e) => (S.xsdError = e.message)));
  if (job.hasPdf && job.resultKey) {
    $('pdf-info').textContent = 'lädt …';
    tasks.push(api.getPdf(job.resultKey).then((blob) => {
      S.pdfUrl = URL.createObjectURL(blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' }));
      $('pdf-frame').src = S.pdfUrl;
      $('pdf-open').href = S.pdfUrl;
      $('pdf-open').hidden = false;
      $('pdf-empty').hidden = true;
      $('pdf-info').textContent = `${Math.round(blob.size / 1024)} KB · gerendert von IFS`;
    }).catch((e) => {
      $('pdf-info').textContent = '';
      msg('error', 'PDF nicht geladen: ' + e.message);
    }));
  } else {
    $('pdf-empty').hidden = false;
    $('pdf-info').textContent = '';
  }
  await Promise.all(tasks);
  S.shape = S.xsdModel ? shapeFromModel(S.xsdModel) : null;
  S.lang = job.langCode || 'en';
  $('t-lang').value = S.lang;
  if (job.xmlKind === 'full' && job.xml) {
    // Volles XML enthält die echten Beschriftungen: für diesen Report und diese Sprache merken
    const got = extractLabels(job.xml);
    if (got) await dstore.setLabels(hostOf(job), job.reportId, S.lang, got.labels, `Druckauftrag ${job.printJobId || '?'}`, got.xml).catch(() => {});
  }
  await loadLabelCache();
  await initDesign();
  render();
  autoFetchLabels();
}

// ---------- Beschriftungen (Report-Texte) ----------
// Sie stehen nur im vollen XML eines Druckauftrags (_TRANSLATIONS), sind aber je Report und Sprache
// konstant. Einmal geholt, gelten sie für jedes Daten-XML und für Beispieldaten.
const hostOf = (job) => new URL(job.baseUrl).host;
function extractLabels(xmlText) {
  try {
    const { doc } = normalizeReportXml(xmlText, { reportId: S.job.reportId, namespace: S.xsdModel && S.xsdModel.targetNamespace });
    const tr = Array.from(doc.documentElement.children).find((c) => c.localName === `${S.job.reportId}_TRANSLATIONS`);
    if (!tr) return null;
    const labels = xmlToJson(doc, S.shape).labels || null;
    // Auch als XML merken: das Original-.rdl liest die Texte per XPath aus dem XML
    return labels ? { labels, xml: serializeXml(tr) } : null;
  } catch {
    return null;
  }
}
async function loadLabelCache() {
  S.labels = await dstore.getLabels(hostOf(S.job), S.job.reportId, S.lang).catch(() => null);
}
function applyLabels() {
  if (S.labels && S.labels.labels) {
    S.dataJson.labels = JSON.parse(JSON.stringify(S.labels.labels));
    S.labelState = 'ifs';
  } else if (S.job.xmlKind === 'full' && prefs.data !== 'sample') {
    S.labelState = 'other';
  } else S.labelState = 'placeholder';
  const pill = $('lbl-state');
  pill.className = 'pill ' + (S.labelState === 'ifs' ? 'ok' : 'warn');
  pill.textContent = S.labelState === 'ifs' ? `echt (${S.lang})` : S.labelState === 'other' ? `aus XML (${S.job.langCode})` : 'Platzhalter';
  pill.title = S.labelState === 'ifs' ? `Aus IFS, ${S.labels.source}, ${new Date(S.labels.savedAt).toLocaleString()}` : S.labelState === 'other' ? 'Beschriftungen aus dem vollen XML in dessen Sprache' : 'Aus den Elementnamen gebildet. „Aus IFS holen“ lädt die echten Texte.';
}
$('t-lang').addEventListener('change', async () => {
  if (!S.job) return;
  S.lang = $('t-lang').value.trim() || S.job.langCode || 'en';
  await loadLabelCache();
  render();
  autoFetchLabels();
});
$('lbl-fetch').addEventListener('click', () => fetchLabels(false));
// Datenquelle in IFS geändert: Schema und Layout neu lesen, Arbeitskopie bleibt
$('src-reload').addEventListener('click', async () => {
  if (!S.job) return;
  clearTimeout(saveTimer);
  if (savePending && S.design) { savePending = false; await dstore.setWork(S.job.reportId, S.job.layoutName, S.design); }
  setOptOpen(false);
  await loadAll(S.job);
  msg('ok', 'Schema und Layout neu aus IFS gelesen. Neue Felder stehen in der Feldliste.');
});
const autoTried = new Set();
const NON_DEFAULT = { src: 'design', data: 'ifs', cond: 'apply', page: 'first' };
function syncOptDot() {
  $('opt-dot').hidden = Object.entries(NON_DEFAULT).every(([k, v]) => prefs[k] === v);
}
/** Fehlen echte Beschriftungen, einmal je Sprache selbst holen (Druck nur auf NO_PRINTOUT). */
function autoFetchLabels() {
  if (!S.job || !S.job.baseUrl || !printLayoutFor(S.job) || S.job.xmlKind === 'none') return;
  const need = S.labelState === 'placeholder' || (S.labels && !S.labels.xml && prefs.src === 'rdl');
  const key = `${S.job.reportId}.${S.lang}`;
  if (!need || autoTried.has(key)) return;
  autoTried.add(key);
  fetchLabels(true);
}
async function fetchLabels(auto) {
  if (!S.job) return;
  const btn = $('lbl-fetch');
  const pill = $('lbl-state');
  const lang = ($('t-lang').value.trim() || S.job.langCode || 'en');
  const api = apiFor(S.job);
  btn.disabled = true;
  const old = 'Aus IFS holen';
  if (auto) { pill.className = 'pill'; pill.textContent = 'werden geholt …'; }
  try {
    const printLayout = printLayoutFor(S.job);
    if (!printLayout) throw new Error('Kein .rdl-Layout zum Drucken; externe Layouts werden nicht gedruckt (das würde das Gateway auslösen).');
    btn.textContent = 'Archiv-Eintrag suchen …';
    let rk = S.job.resultKey;
    if (!rk) {
      const a = await api.latestArchiveForReport(S.job.reportId);
      if (!a) throw new Error('Kein Archiv-Eintrag für diesen Report. Einmal „Mit echten Daten füllen“, danach geht es.');
      rk = a.ResultKey;
    }
    btn.textContent = 'Druck auf NO_PRINTOUT …';
    const pj = await api.printToNoPrintout({ resultKey: rk, layoutName: printLayout, langCode: lang, numberFormatting: prefs.locale || 'en-US' });
    btn.textContent = 'Volles XML holen …';
    const got = extractLabels(await api.getFullXml(pj.PrintJobId));
    if (!got) throw new Error('Das volle XML enthält keine Beschriftungen.');
    await dstore.setLabels(hostOf(S.job), S.job.reportId, lang, got.labels, `ResultKey ${rk}, Druckauftrag ${pj.PrintJobId}`, got.xml);
    S.lang = lang;
    await loadLabelCache();
    render();
  } catch (e) {
    msg('error', 'Beschriftungen nicht geholt: ' + e.message + ' Der Knopf „Aus IFS holen“ versucht es erneut.');
    pill.className = 'pill err';
    pill.textContent = 'nicht geholt';
    pill.title = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

async function initDesign() {
  const job = S.job;
  const work = await dstore.getWork(job.reportId, job.layoutName).catch(() => null);
  if (work && work.design && work.design.format === DESIGN_FORMAT) {
    S.design = work.design;
    S.designNote = `Arbeitskopie vom ${new Date(work.savedAt).toLocaleString()} geladen. „Aus Layout neu erzeugen“ (Tab Design) startet wieder beim Original.`;
    S.savedAt = work.savedAt;
    return;
  }
  if (S.rdlDoc) {
    S.design = importFromRdl();
    S.designNote = null;
  }
}

function importFromRdl() {
  if (!S.rdlDoc) throw new Error('Kein .rdl-Layout geladen.');
  if (!S.shape) msg('warn', 'Ohne Schema (.xsd) werden Listen nur geraten; Bindungen können abweichen.');
  const r = importRdl(S.rdlDoc, { shape: S.shape, reportId: S.job.reportId, layoutName: S.job.layoutName });
  S.importInfo = { warnings: r.warnings, stats: r.stats };
  return r.design;
}

function blankDesign() {
  const p = (S.design && S.design.page) || { width: '21cm', height: '29.7cm', margin: { top: '1cm', right: '1cm', bottom: '1cm', left: '1.5cm' }, fontFamily: 'Arial', fontSize: '10pt' };
  return {
    format: DESIGN_FORMAT,
    report: { id: S.job.reportId },
    source: { createdAt: new Date().toISOString() },
    page: JSON.parse(JSON.stringify(p)),
    pages: { first: ['head', 'page-body', 'foot'] },
    areas: { head: { height: '3cm', elements: [] }, foot: { height: '1.5cm', elements: [] } },
    body: { elements: [] }
  };
}

// ---------- Daten ----------
function buildData() {
  const job = S.job;
  const notes = [];
  const reportId = job.reportId;
  const ns = S.xsdModel && S.xsdModel.targetNamespace;
  let mode = prefs.data;
  if (mode !== 'sample' && !job.xml) {
    mode = 'sample';
    notes.push('Keine IFS-Daten geholt: Vorschau mit Beispieldaten aus dem Schema.');
  }
  if (mode === 'sample') {
    if (!S.xsdModel) throw new Error('Beispieldaten brauchen das Schema (.xsd), das nicht geladen werden konnte' + (S.xsdError ? ': ' + S.xsdError : '.'));
    const doc = generateSample(S.xsdModel, { rows: prefs.rows });
    notes.push(`Beispieldaten aus ${reportId}.xsd, ${prefs.rows} Zeile(n) je Liste.`);
    const nd = normalizeReportXml(doc, { reportId, namespace: ns }).doc;
    injectLabels(nd);
    return { doc: nd, notes };
  }
  const { doc, wrapped } = normalizeReportXml(job.xml, { reportId, namespace: ns });
  injectLabels(doc);
  if (wrapped) notes.push('Daten-XML ohne _REQUEST-Hülle: für das Layout eingepackt.');
  if (S.xsdModel) {
    const added = enrichWithSample(doc, S.xsdModel, { rows: prefs.rows, fillLists: mode === 'mixed', addTranslations: true });
    if (added.translations) notes.push('Keine Beschriftungen im XML (nur „Save XML Data“): Platzhalter aus den Elementnamen. Mit Druck auf NO_PRINTOUT kommen die echten Texte.');
    if (added.lists.length) notes.push(`Leere Listen mit Beispielzeilen gefüllt: ${added.lists.map((l) => l.split('/').pop()).join(', ')}.`);
  } else if (S.xsdError) {
    notes.push('Schema nicht geladen (' + S.xsdError + '): keine Beispielzeilen möglich.');
  }
  return { doc, notes };
}

/** Gemerkte echte Beschriftungen (XML) in das Daten-XML setzen, damit auch das Original-.rdl sie zeigt. */
function injectLabels(doc) {
  if (!S.labels || !S.labels.xml) return;
  try {
    const src = parseXml(S.labels.xml).documentElement;
    const root = doc.documentElement;
    const node = doc.importNode(src, true);
    const old = Array.from(root.children).find((c) => c.localName === src.localName);
    if (old) root.replaceChild(node, old);
    else root.insertBefore(node, root.firstElementChild);
  } catch { /* ohne XML: nur das Design nutzt die Texte */ }
}

// ---------- Rendern ----------
function render() {
  const paper = $('paper');
  paper.innerHTML = '';
  document.body.classList.toggle('mode-rdl', prefs.src === 'rdl');
  if (!S.job) return;
  let data;
  try {
    data = buildData();
  } catch (e) {
    $('notes').innerHTML = '';
    msg('error', e.message);
    $('html-info').textContent = '';
    return;
  }
  S.xmlDoc = data.doc;
  S.dataJson = jsonWithExtras(xmlToJson(data.doc, S.shape), S.design && S.design.extraFields);
  applyLabels();
  showData();
  paper.style.zoom = prefs.zoom / 100;
  if (prefs.src === 'rdl') renderRdl(data);
  else renderDesign(data);
  renderFields();
  loadImages();
  if (tabShown('html') || prefs.pv === 'export') refreshHtml();
  if (tabShown('design')) refreshDesignTab();
  applyPreview();
}

function renderRdl(data) {
  const paper = $('paper');
  paper.className = 'rd-inspect';
  $('inspect').innerHTML = '<span class="muted">Original-Layout (nur Ansicht). Ein Element anklicken zeigt XPath, Wert und Eigenschaften. Bearbeiten unter „Design“.</span>';
  if (!S.rdlDoc) {
    $('html-info').textContent = '';
    renderNotes(data.notes, null);
    return;
  }
  const unknownFns = new Set();
  const ev = createEvaluator(data.doc, { onUnknownFunction: (f) => unknownFns.add(f) });
  const r = createRenderer({ evaluator: ev, locale: prefs.locale || 'en-US', conditions: prefs.cond });
  const t0 = performance.now();
  try {
    paper.appendChild(r.renderReport(S.rdlDoc, { pageType: prefs.page }));
  } catch (e) {
    msg('error', e.message);
    return;
  }
  S.oldR = r;
  $('html-info').textContent = `Original .rdl · ${Math.round(performance.now() - t0)} ms · ${r.stats.textFields} Textfelder · ${r.stats.repeatedRows} Wiederholzeilen · ${r.stats.hidden} ausgeblendet`;
  if (unknownFns.size) data.notes.push(`Unbekannte IFS-Funktionen (leer dargestellt): ${[...unknownFns].join(', ')}.`);
  renderNotes(data.notes, r.warnings);
}

function renderDesign(data) {
  const paper = $('paper');
  paper.className = 'rd-inspect rd-edit';
  if (!S.design) {
    $('html-info').textContent = '';
    renderNotes(data.notes, null);
    paper.appendChild(el('div', { class: 'empty' }, 'Noch kein Design. Mit einem .rdl-Layout entsteht es automatisch, sonst im Tab „Design“ ein leeres Design anlegen.'));
    showProps();
    updateEditBar();
    return;
  }
  const r = createDesignRenderer({ locale: prefs.locale || 'en-US', lang: S.lang || (S.job && S.job.langCode) || 'en', conditions: prefs.cond, markLabels: S.labelState === 'placeholder' });
  const t0 = performance.now();
  try {
    paper.appendChild(r.render(S.design, S.dataJson, { pageType: prefs.page }));
  } catch (e) {
    msg('error', e.message);
    return;
  }
  S.newR = r;
  S.index = indexDesign(S.design);
  if (S.sel && !S.index.has(S.sel)) S.sel = null;
  $('html-info').textContent = `Design · ${Math.round(performance.now() - t0)} ms · ${r.stats.textFields} Textfelder · ${r.stats.repeatedRows} Wiederholzeilen · ${r.stats.hidden} ausgeblendet`;
  const notes = [...data.notes];
  if (S.designNote) notes.unshift(S.designNote);
  if (S.importInfo) {
    const { stats, warnings } = S.importInfo;
    notes.push(`Import aus ${S.job.layoutName}: ${stats.converted} von ${stats.expressions} XPath-Ausdrücken in JSON-Ausdrücke umgesetzt${warnings.length ? `, ${warnings.length} offen (Tab Design)` : ''}.`);
  }
  renderNotes(notes, r.warnings);
  markPro();
  markSelection();
  showProps();
  updateEditBar();
}
/** Profi-Modus auf der Seite: datengebundene Elemente markieren, Ausdruck als Tooltip. */
function markPro() {
  for (const node of $('paper').querySelectorAll('[data-rd-id]')) {
    const entry = S.index.get(node.dataset.rdId);
    const v = entry && entry.el.type === 'text' && entry.el.value;
    const bound = !!(prefs.pro && v && !/^'(?:[^']|'')*'$/.test(v.trim()));
    node.classList.toggle('rd-bound', bound);
    if (bound) {
      if (!node.dataset.rdTitle) node.dataset.rdTitle = node.title || ' ';
      node.title = v + (entry.el.visibleIf ? `\nSichtbar wenn: ${entry.el.visibleIf}` : '');
    } else if (node.dataset.rdTitle) {
      node.title = node.dataset.rdTitle.trim();
      delete node.dataset.rdTitle;
    }
  }
}

/** Ersetzt Bild-Platzhalter durch die Bilder aus IFS (Report Logos / Report Images). */
function imageBlob(name) {
  const k = name.toLowerCase();
  if (!S.images || !S.images.has(k)) return null;
  if (!S.imageBlobs.has(k)) S.imageBlobs.set(k, apiFor(S.job).getImage(S.images.get(k)).then((b) => ({ blob: b, url: URL.createObjectURL(b) })).catch(() => null));
  return S.imageBlobs.get(k);
}

async function loadImages() {
  if (!S.images || !S.images.size || !S.job) return;
  const nodes = [...$('paper').querySelectorAll('.rd-graphic[data-img-candidates]')].filter((n) => !n.dataset.imgDb);
  for (const node of nodes) {
    const names = JSON.parse(node.dataset.imgCandidates || '[]');
    const name = names.find((n) => S.images.has(n.toLowerCase()));
    if (!name) {
      node.title = 'In IFS nicht gefunden: ' + names.join(', ');
      continue;
    }
    const got = await imageBlob(name);
    if (!got || !node.isConnected) continue;
    const img = el('img', { src: got.url, alt: name, class: 'rd-img', draggable: false });
    const handle = node.querySelector('.rd-handle');
    node.textContent = '';
    node.classList.add('rd-graphic-loaded');
    node.appendChild(img);
    if (handle) node.appendChild(handle);
  }
}

// ---------- Design-Index ----------
function indexDesign(design) {
  const idx = new Map();
  const walk = (list, holder, parentId) => {
    (list || []).forEach((e) => {
      idx.set(e.id, { el: e, list, holder, parentId });
      if (e.type === 'box') walk(e.elements, 'box', e.id);
      if (e.type === 'table') {
        const rowsOf = (rows) => (rows || []).forEach((r) => (r.cells || []).forEach((c) => walk(c.elements, 'cell', e.id)));
        rowsOf(e.header && e.header.rows);
        rowsOf(e.rows);
        rowsOf(e.footer && e.footer.rows);
      }
    });
  };
  for (const [id, a] of Object.entries(design.areas || {})) walk(a.elements, 'area:' + id, null);
  walk(design.body && design.body.elements, 'body', null);
  return idx;
}
const isAbsHolder = (h) => h && (h.startsWith('area:') || h === 'box');
function nextId() {
  let max = 0;
  for (const id of S.index.keys()) {
    const m = /^e(\d+)$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `e${max + 1}`;
}

// ---------- Längen ----------
const PER_CM = { cm: 1, mm: 0.1, in: 2.54, pt: 2.54 / 72, pc: 2.54 / 6, px: 1 / 37.7953 };
function toCm(v, fallback = 0) {
  const m = /^(-?\d*\.?\d+)\s*(cm|mm|in|pt|pc|px)?$/.exec(String(v || '').trim());
  if (!m) return fallback;
  return Number(m[1]) * PER_CM[m[2] || 'pt'];
}
const cm = (n) => `${Math.round(n * 100) / 100}cm`;
const LEN_RE = /^-?\d*\.?\d+(cm|mm|in|pt|px|pc|em|%)$/;

// ---------- Bearbeiten ----------
function commit(fn, { select } = {}) {
  const before = JSON.stringify(S.design);
  const res = fn(S.design);
  if (res && res.format === DESIGN_FORMAT) S.design = res;
  if (JSON.stringify(S.design) === before) {
    if (select !== undefined && select !== S.sel) { S.sel = select; render(); }
    return; // nichts geändert (z. B. doppeltes change beim Neuaufbau)
  }
  S.undo.push({ d: before, sel: S.sel });
  if (S.undo.length > 100) S.undo.shift();
  S.redo = [];
  S.designNote = null;
  if (select !== undefined) S.sel = select;
  scheduleWorkSave();
  render();
}
function undo() {
  if (!S.undo.length) return;
  const u = S.undo.pop();
  S.redo.push({ d: JSON.stringify(S.design), sel: S.sel });
  S.design = JSON.parse(u.d);
  S.sel = u.sel; // Auswahl von vor der Änderung (z. B. das Original nach Rückgängig von Einfügen)
  scheduleWorkSave();
  render();
}
function redo() {
  if (!S.redo.length) return;
  const r = S.redo.pop();
  S.undo.push({ d: JSON.stringify(S.design), sel: S.sel });
  S.design = JSON.parse(r.d);
  S.sel = r.sel;
  scheduleWorkSave();
  render();
}
let saveTimer = null;
let savePending = false;
window.addEventListener('pagehide', () => {
  // Ausstehende Arbeitskopie nicht verlieren
  if (savePending && S.job && S.design) dstore.setWork(S.job.reportId, S.job.layoutName, S.design);
});
function scheduleWorkSave() {
  clearTimeout(saveTimer);
  savePending = true;
  saveTimer = setTimeout(async () => {
    savePending = false;
    try {
      await dstore.setWork(S.job.reportId, S.job.layoutName, S.design);
      S.savedAt = new Date().toISOString();
      updateEditBar();
    } catch (e) {
      msg('error', 'Arbeitskopie nicht gespeichert: ' + e.message);
    }
  }, 500);
}

function updateEditBar() {
  const on = prefs.src === 'design' && !!S.design;
  for (const id of ['ed-add-text', 'ed-add-field', 'ed-add-line']) $(id).disabled = !on;
  $('ed-undo').disabled = !on || !S.undo.length;
  $('ed-redo').disabled = !on || !S.redo.length;
  $('ed-delete').disabled = !on || !S.sel;
  $('ed-fmt').disabled = !on || (!S.sel && !S.fmt);
  $('ed-fmt').classList.toggle('on', !!S.fmt);
  document.body.classList.toggle('rd-painting', !!S.fmt);
  $('ed-parent').disabled = !on || !S.sel || !(S.index.get(S.sel) || {}).parentId;
  $('ed-status').textContent = $('ed-status').dataset.note || (!S.design ? '' : S.fmt ? `Format von ${S.fmt.from} übertragen: Element anklicken oder Feld hineinziehen · Esc beendet` : [S.sel ? `Gewählt: ${S.sel}` : 'Element anklicken zum Bearbeiten', S.savedAt ? `Arbeitskopie ${new Date(S.savedAt).toLocaleTimeString()}` : null].filter(Boolean).join(' · '));
}

function select(id) {
  S.sel = id;
  markSelection();
  showProps();
  updateEditBar();
}

function markSelection() {
  const paper = $('paper');
  paper.querySelectorAll('.rd-selected').forEach((x) => x.classList.remove('rd-selected'));
  paper.querySelectorAll('.rd-handle').forEach((x) => x.remove());
  document.querySelectorAll('.rd-mini').forEach((x) => x.remove());
  if (!S.sel) return;
  const nodes = paper.querySelectorAll(`[data-rd-id="${CSS.escape(S.sel)}"]`);
  nodes.forEach((n) => n.classList.add('rd-selected'));
  const first = nodes[0];
  const entry = S.index.get(S.sel);
  if (first && first.dataset.rdAbs && entry && entry.el.type !== 'table') first.appendChild(el('div', { class: 'rd-handle', title: 'Größe ändern' }));
  if (first && entry && prefs.src === 'design' && prefs.pv !== 'export') miniBar(first, entry);
}

// ---------- Mini-Leiste am gewählten Element ----------
function miniBar(node, entry) {
  const e = entry.el;
  const st = e.style || {};
  const setStyle = (k, v) => commit(() => { const x = S.index.get(e.id).el; x.style = x.style || {}; setOrDelete(x.style, k, v); if (!Object.keys(x.style).length) delete x.style; });
  const pt = toCm(st.fontSize || '9pt') / (2.54 / 72);
  const b = (label, title, fn, on = false) => el('button', { type: 'button', title, class: on ? 'on' : '', onpointerdown: (ev) => ev.stopPropagation(), onclick: (ev) => { ev.stopPropagation(); fn(); } }, label);
  const isText = e.type === 'text';
  const bar = el('div', { class: 'rd-mini', role: 'toolbar' },
    isText ? [
      b('F', 'Fett', () => setStyle('fontWeight', st.fontWeight === 'bold' ? null : 'bold'), st.fontWeight === 'bold'),
      b('K', 'Kursiv', () => setStyle('fontStyle', st.fontStyle === 'italic' ? null : 'italic'), st.fontStyle === 'italic'),
      el('span', { class: 'sep' }),
      b('A−', 'Schrift kleiner', () => setStyle('fontSize', `${Math.max(4, Math.round(pt) - 1)}pt`)),
      el('span', { class: 'sz' }, `${Math.round(pt * 10) / 10}`),
      b('A+', 'Schrift größer', () => setStyle('fontSize', `${Math.round(pt) + 1}pt`)),
      el('span', { class: 'sep' }),
      ...[['left', '⇤', 'Links'], ['center', '↔', 'Mitte'], ['right', '⇥', 'Rechts']].map(([v, l, t]) => b(l, t + 'bündig', () => setStyle('textAlign', (st.textAlign || 'left') === v && v !== 'left' ? null : v), (st.textAlign || 'left') === v)),
      el('span', { class: 'sep' }),
      b('✎', 'Wert bearbeiten (Doppelklick)', () => editInline(e.id)),
      b('ƒ', 'Wert-Assistent: Wenn … dann / Zusammensetzen', () => { selectTab('inspect'); const r = $('inspect').querySelector('.rule'); if (r) { r.scrollIntoView({ block: 'nearest' }); r.classList.add('flash'); setTimeout(() => r.classList.remove('flash'), 900); } })
    ] : [],
    b('👁', 'Sichtbarkeit (Bedingung)', () => { selectTab('inspect'); const r = [...$('inspect').querySelectorAll('.rule')].find((x) => /Sichtbar/.test(x.textContent)); if (r) { r.scrollIntoView({ block: 'nearest' }); r.classList.add('flash'); setTimeout(() => r.classList.remove('flash'), 900); } }, !!(e.visibleIf || e.visibleRule)),
    b('🖌', 'Format kopieren (danach Elemente anklicken oder Felder hineinziehen)', () => setFormat(S.fmt ? null : e.id), !!S.fmt),
    b('✕', 'Löschen (Entf)', removeSelected));
  const host = $('paper').parentElement;
  host.append(bar);
  const hr = host.getBoundingClientRect();
  const r = node.getBoundingClientRect();
  const top = r.top - hr.top + host.scrollTop - bar.offsetHeight - 6;
  bar.style.top = (top < host.scrollTop ? r.bottom - hr.top + host.scrollTop + 6 : top) + 'px';
  bar.style.left = Math.max(4, Math.min(r.left - hr.left + host.scrollLeft, host.scrollWidth - bar.offsetWidth - 4)) + 'px';
}

/** Doppelklick: fester Text direkt auf der Seite tippen; bei Feldern die Feldauswahl öffnen. */
function editInline(id) {
  const entry = S.index.get(id);
  if (!entry || entry.el.type !== 'text') return;
  const e = entry.el;
  const node = $('paper').querySelector(`[data-rd-id="${CSS.escape(id)}"]`);
  if (!node) return;
  const v = (e.value || '').trim();
  const scopes = ((S.newR && S.newR.registry.get(id)) || {}).scopes || [];
  if (!e.rule && v && v !== "''" && !isLiteral(v)) {
    if (absKey(v, scopes)) {
      // Feld tauschen
      const picker = fieldPicker(v, scopes, (nv) => commit(() => { S.index.get(id).el.value = nv; }));
      picker.style.position = 'fixed';
      picker.style.visibility = 'hidden';
      document.body.append(picker);
      const r = node.getBoundingClientRect();
      Object.assign(picker.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      picker.click();
      picker.remove();
    } else selectTab('inspect');
    return;
  }
  if (e.rule) { selectTab('inspect'); return; }
  document.querySelectorAll('.rd-mini').forEach((x) => x.remove());
  const old = v && v !== "''" ? String(litValue(v)) : '';
  node.querySelectorAll('.rd-handle').forEach((x) => x.remove());
  node.textContent = old;
  node.contentEditable = 'plaintext-only';
  node.classList.add('rd-editing');
  node.focus();
  const range = document.createRange();
  range.selectNodeContents(node);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    node.contentEditable = 'false';
    node.classList.remove('rd-editing');
    const text = node.innerText.replace(/\n$/, '');
    if (save && text !== old) commit(() => { S.index.get(id).el.value = quote(text); }, { select: id });
    else render();
  };
  node.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); finish(true); }
  });
  node.addEventListener('blur', () => finish(true), { once: true });
}
$('paper').addEventListener('dblclick', (e) => {
  if (prefs.src !== 'design' || !S.design || S.fmt) return;
  const node = e.target.closest('[data-rd-id]');
  if (!node || node.isContentEditable) return;
  e.preventDefault();
  editInline(node.dataset.rdId);
});

function removeSelected() {
  const entry = S.index.get(S.sel);
  if (!entry) return;
  const parent = entry.parentId;
  commit(() => {
    const i = entry.list.indexOf(entry.el);
    if (i >= 0) entry.list.splice(i, 1);
  }, { select: parent || null });
}

// ---------- Kopieren / Einfügen (Strg+C, Strg+X, Strg+V) ----------
// Die Zwischenablage liegt in localStorage, damit sie auch zwischen Designer-Tabs und Reports funktioniert.
const CLIP_KEY = 'rd.clip';
function readClip() {
  try { const c = JSON.parse(localStorage.getItem(CLIP_KEY) || 'null'); return c && c.el && c.el.type ? c : null; } catch { return null; }
}
function copySelected({ cut = false } = {}) {
  const entry = S.index.get(S.sel);
  if (!entry) return false;
  const clip = { format: DESIGN_FORMAT, el: JSON.parse(JSON.stringify(entry.el)), at: Date.now() };
  try { localStorage.setItem(CLIP_KEY, JSON.stringify(clip)); } catch { /* Speicher voll: nur in diesem Tab */ }
  S.clip = clip;
  setStatusNote(cut ? 'Ausgeschnitten' : 'Kopiert – mit Strg+V einfügen');
  if (cut) removeSelected();
  return true;
}
/** Kopie mit neuen IDs für das Element und alle enthaltenen Elemente. */
function withFreshIds(src) {
  const next = idGen();
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = walk(x);
    if (typeof o.id === 'string' && o.type) o.id = next();
    return o;
  };
  return walk(src);
}
function pasteClip() {
  const clip = readClip() || S.clip;
  if (!clip || !S.design) return false;
  addElement(null, withFreshIds(clip.el));
  setStatusNote('Eingefügt');
  return true;
}
function setStatusNote(t) {
  const st = $('ed-status');
  if (!st) return;
  st.dataset.note = t;
  st.textContent = t;
  clearTimeout(setStatusNote.timer);
  setStatusNote.timer = setTimeout(() => { if (st.dataset.note === t) { delete st.dataset.note; updateEditBar(); } }, 1800);
}

function addElement(kind, preset = null) {
  if (!S.design) return;
  const id = preset ? preset.id : nextId();
  const entry = S.sel ? S.index.get(S.sel) : null;
  let list;
  let at;
  let box = null;
  if (entry && isAbsHolder(entry.holder)) {
    list = entry.list;
    at = list.indexOf(entry.el) + 1;
    const b = entry.el.box || {};
    box = { left: b.left || '0cm', top: cm(toCm(b.top) + toCm(b.height || '0.5cm') + 0.1) };
  } else if (entry) {
    list = entry.list;
    at = list.indexOf(entry.el) + 1;
  } else {
    const refs = (S.design.pages && (S.design.pages[prefs.page] || Object.values(S.design.pages)[0])) || [];
    const areaId = refs.slice(0, Math.max(0, refs.indexOf('page-body'))).find((r) => S.design.areas[r]) || Object.keys(S.design.areas || {})[0];
    if (areaId) {
      list = S.design.areas[areaId].elements;
      box = { left: '0.5cm', top: '0.5cm' };
    } else list = S.design.body.elements;
    at = list.length;
  }
  let neu;
  if (preset) {
    neu = preset;
    if (box) {
      // Gleiche Größe, aber unter dem gewählten Element bzw. oben links im Bereich
      const b = neu.box || {};
      neu.box = { ...b, left: entry && isAbsHolder(entry.holder) ? (entry.el.box || {}).left || '0cm' : box.left, top: box.top };
    } else if (neu.box) {
      delete neu.box.left;
      delete neu.box.top;
    }
  } else if (kind === 'line') neu = { id, type: 'line', box: { ...(box || {}), width: '5cm' }, style: { borderTop: '0.5pt solid #000000' } };
  else {
    neu = { id, type: 'text', value: kind === 'text' ? quote('Neuer Text') : "''", style: { fontSize: '9pt' } };
    if (box) neu.box = { ...box, width: '5cm', height: '0.5cm' };
  }
  if (!preset && !box && neu.box) delete neu.box.left;
  if (!preset && kind !== 'line') applyFormatTo(neu);
  if (entry && isAbsHolder(entry.holder)) {
    // Unter dem gewählten Element einfügen; mit „Automatisch anordnen“ rückt der Rest nach unten
    commit(() => {
      const e2 = S.index.get(entry.el.id);
      const r = insertAbs(e2.list, neu, { target: e2.el, side: 'bottom', auto: prefs.autoArrange });
      growHolder(e2.holder, e2.parentId, r.bottom);
    }, { select: id });
  } else commit(() => list.splice(at, 0, neu), { select: id });
  if (kind === 'field') {
    selectTab('fields');
    $('fields-filter').focus();
  }
}

$('ed-undo').addEventListener('click', undo);
$('ed-redo').addEventListener('click', redo);
$('ed-add-text').addEventListener('click', () => addElement('text'));
$('ed-add-field').addEventListener('click', () => addElement('field'));
$('ed-add-line').addEventListener('click', () => addElement('line'));
$('ed-delete').addEventListener('click', removeSelected);
$('ed-parent').addEventListener('click', () => {
  const e = S.index.get(S.sel);
  if (e && e.parentId) select(e.parentId);
});

document.addEventListener('keydown', (e) => {
  if (prefs.src !== 'design' || !S.design) return;
  if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
  if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
  if (e.key === 'Escape' && (S.fmt || document.querySelector('.rd-menu'))) { closeMenu(); setFormat(null); return; }
  if (mod && e.key.toLowerCase() === 'v' && !e.shiftKey) { if (pasteClip()) e.preventDefault(); return; }
  if (!S.sel) return;
  if (mod && e.key.toLowerCase() === 'c' && !e.shiftKey) { if (!String(getSelection() || '').trim() && copySelected()) e.preventDefault(); return; }
  if (mod && e.key.toLowerCase() === 'x' && !e.shiftKey) { if (copySelected({ cut: true })) e.preventDefault(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeSelected(); return; }
  if (e.key === 'Escape') { select(null); return; }
  const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  const entry = S.index.get(S.sel);
  if (dir && entry && isAbsHolder(entry.holder)) {
    e.preventDefault();
    const step = e.shiftKey ? 0.5 : 0.05;
    commit(() => {
      const b = (entry.el.box = entry.el.box || {});
      b.left = cm(toCm(b.left) + dir[0] * step);
      b.top = cm(toCm(b.top) + dir[1] * step);
    });
  }
});

// Ziehen (verschieben) und Größe ändern für absolut positionierte Elemente
let drag = null;
$('paper').addEventListener('pointerdown', (e) => {
  if (prefs.src !== 'design' || !S.design || e.button !== 0) return;
  if (e.target.closest('.rd-editing')) return;
  const handle = e.target.closest('.rd-handle');
  const node = e.target.closest('[data-rd-id]');
  if (!node) return;
  const id = node.dataset.rdId;
  if (S.fmt && !handle) {
    // Format übertragen: Klick wendet das kopierte Format an
    e.preventDefault();
    if (id !== S.fmt.from) commit(() => applyFormatTo(S.index.get(id).el, true), { select: id });
    return;
  }
  if (id !== S.sel) select(id);
  const entry = S.index.get(id);
  if (!entry || !node.dataset.rdAbs || !isAbsHolder(entry.holder)) return;
  e.preventDefault();
  const holder = node.parentElement;
  const rect = (n) => ({ x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight });
  const others = [...holder.children].filter((n) => n !== node && n.dataset && n.dataset.rdAbs).map(rect);
  drag = { id, node, entry, holder, others, start: rect(node), area: { w: holder.clientWidth, h: holder.clientHeight }, x: e.clientX, y: e.clientY, resize: !!handle, moved: false, w: node.offsetWidth, h: node.offsetHeight };
  node.setPointerCapture(e.pointerId);
});

/** Hilfslinien und Abstandsmarken im Bereich zeichnen. */
function drawGuides(holder, res) {
  clearGuides();
  for (const g of res.guides) {
    const d = el('div', { class: 'rd-guide rd-guide-' + g.axis });
    if (g.axis === 'x') Object.assign(d.style, { left: g.pos + 'px', top: g.from + 'px', height: Math.max(1, g.to - g.from) + 'px' });
    else Object.assign(d.style, { top: g.pos + 'px', left: g.from + 'px', width: Math.max(1, g.to - g.from) + 'px' });
    holder.appendChild(d);
  }
  for (const g of res.gaps) {
    const len = g.to - g.from;
    if (len < 2) continue;
    const d = el('div', { class: 'rd-gap rd-gap-' + g.axis }, el('span', {}, cm(len / 37.7953)));
    if (g.axis === 'x') Object.assign(d.style, { left: g.from + 'px', top: g.at + 'px', width: len + 'px' });
    else Object.assign(d.style, { top: g.from + 'px', left: g.at + 'px', height: len + 'px' });
    holder.appendChild(d);
  }
}
const clearGuides = () => $('paper').querySelectorAll('.rd-guide, .rd-gap').forEach((n) => n.remove());
$('paper').addEventListener('pointermove', (e) => {
  if (!drag) return;
  const z = prefs.zoom / 100;
  const dx = (e.clientX - drag.x) / z;
  const dy = (e.clientY - drag.y) / z;
  if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
  if (!drag.moved) document.querySelectorAll('.rd-mini').forEach((x) => x.remove());
  drag.moved = true;
  let sdx = dx;
  let sdy = dy;
  const st = drag.start;
  const isLine = drag.entry.el.type === 'line';
  if (!e.altKey && prefs.guides) {
    // Einrasten (Alt hält es aus)
    const proposed = drag.resize
      ? { x: st.x, y: st.y, w: Math.max(4, drag.w + dx), h: isLine ? st.h : Math.max(4, drag.h + dy) }
      : { x: st.x + dx, y: st.y + dy, w: st.w, h: st.h };
    const res = snapRect(proposed, drag.others, drag.area, { th: 6 / z, mode: drag.resize ? 'resize' : 'move' });
    sdx += res.dx;
    if (!(drag.resize && isLine)) sdy += res.dy;
    drawGuides(drag.holder, res);
  } else clearGuides();
  if (drag.resize) {
    drag.node.style.width = Math.max(4, drag.w + sdx) + 'px';
    if (!isLine) drag.node.style.height = Math.max(4, drag.h + sdy) + 'px';
  } else drag.node.style.transform = `translate(${sdx}px, ${sdy}px)`;
  drag.dx = sdx;
  drag.dy = sdy;
});
function endDrag() {
  if (!drag) return;
  const d = drag;
  drag = null;
  clearGuides();
  if (!d.moved) return;
  const toCmPx = (px) => px / 37.7953;
  commit(() => {
    const b = (d.entry.el.box = d.entry.el.box || {});
    if (d.resize) {
      b.width = cm(toCmPx(Math.max(4, d.w + d.dx)));
      if (d.entry.el.type !== 'line') b.height = cm(toCmPx(Math.max(4, d.h + d.dy)));
    } else {
      b.left = cm(toCm(b.left) + toCmPx(d.dx));
      b.top = cm(toCm(b.top) + toCmPx(d.dy));
    }
  });
}
$('paper').addEventListener('pointerup', endDrag);
$('paper').addEventListener('pointercancel', endDrag);

// ---------- Schalter: Ausrichtungslinien / Automatisch anordnen ----------
for (const [id, key] of [['ed-guides', 'guides'], ['ed-auto', 'autoArrange'], ['ed-pro', 'pro']]) {
  $(id).checked = !!prefs[key];
  $(id).addEventListener('change', () => {
    prefs[key] = $(id).checked;
    savePrefs();
    if (key === 'pro') { applyPro(); renderFields(); showProps(); markPro(); }
  });
}
function applyPro() { document.body.classList.toggle('pro', !!prefs.pro); }
applyPro();

/** Bereich bzw. Rahmen wachsen lassen, wenn eingefügte/verschobene Elemente unten herausragen. */
function growHolder(holder, parentId, bottomCm) {
  const need = bottomCm + 0.1;
  if (holder && holder.startsWith('area:')) {
    const a = S.design.areas[holder.slice(5)];
    if (a && a.height && toCm(a.height) < need) a.height = cm(need);
  } else if (holder === 'box' && parentId) {
    const b = S.index.get(parentId);
    if (b && b.el.box && b.el.box.height && toCm(b.el.box.height) < need) b.el.box.height = cm(need);
  }
}

// ---------- Format übertragen (Format-Pinsel) ----------
// Übernimmt Stil (Schrift, Ausrichtung, Rahmen, Farben), Zahlen-/Datumsformat und Größe.
function setFormat(fromId) {
  const e = fromId && S.index.get(fromId);
  S.fmt = e ? { from: fromId, type: e.el.type, style: e.el.style ? JSON.parse(JSON.stringify(e.el.style)) : null, format: e.el.format ? JSON.parse(JSON.stringify(e.el.format)) : null, width: e.el.box && e.el.box.width, height: e.el.box && e.el.box.height } : null;
  updateEditBar();
}
function applyFormatTo(target, withSize = true) {
  const f = S.fmt;
  if (!f || !target) return target;
  if (f.style) target.style = JSON.parse(JSON.stringify(f.style));
  else delete target.style;
  if (target.type === 'text') {
    if (f.format) target.format = JSON.parse(JSON.stringify(f.format));
    else delete target.format;
  }
  if (withSize && target.box && (f.width || f.height)) {
    if (f.width) target.box.width = f.width;
    if (f.height && target.type !== 'line') target.box.height = f.height;
  }
  return target;
}
$('ed-fmt').addEventListener('click', () => setFormat(S.fmt ? null : S.sel));

// Rechtsklick-Menü auf Elementen
function closeMenu() { document.querySelectorAll('.rd-menu').forEach((m) => m.remove()); }
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.rd-menu')) closeMenu(); }, true);
$('paper').addEventListener('contextmenu', (e) => {
  if (prefs.src !== 'design' || !S.design) return;
  const node = e.target.closest('[data-rd-id]');
  if (!node) return;
  e.preventDefault();
  closeMenu();
  const id = node.dataset.rdId;
  if (id !== S.sel && !S.fmt) select(id);
  const item = (label, fn, disabled = false) => el('button', { type: 'button', disabled, onclick: () => { closeMenu(); fn(); } }, label);
  const m = el('div', { class: 'rd-menu', role: 'menu' },
    item('🖌 Format kopieren', () => setFormat(id)),
    item('Format einfügen', () => commit(() => applyFormatTo(S.index.get(id).el), { select: id }), !S.fmt || S.fmt.from === id),
    S.fmt ? item('Format übertragen beenden', () => setFormat(null)) : null,
    item('Kopieren (Strg+C)', () => { S.sel = id; copySelected(); }),
    item('Ausschneiden (Strg+X)', () => { S.sel = id; copySelected({ cut: true }); }),
    item('Einfügen (Strg+V)', () => { S.sel = id; pasteClip(); }, !(readClip() || S.clip)),
    item('Löschen', () => { S.sel = id; removeSelected(); }));
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(e.clientX, innerWidth - r.width - 4) + 'px';
  m.style.top = Math.min(e.clientY, innerHeight - r.height - 4) + 'px';
});

// ---------- Felder ins Layout ziehen ----------
// Ziel je nach Stelle: neben ein absolut positioniertes Element (oben/unten/links/rechts),
// frei in einen Kopf-/Fußbereich oder Rahmen, vor/nach ein Element im Fließtext, in eine Tabellenzelle.
const PX_CM = 37.7953;
const NEW_SIZE = { w: 5, h: 0.5 };
function localPt(node, e) {
  const z = prefs.zoom / 100;
  const r = node.getBoundingClientRect();
  return { x: (e.clientX - r.left) / z, y: (e.clientY - r.top) / z };
}
const rectPx = (n) => ({ x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight });
function isAbsHolderNode(h) {
  if (!h) return false;
  const k = h.dataset.rdHolder;
  return k.startsWith('area:') || (S.index.get(k) || {}).el?.type === 'box';
}
function newSize() {
  return { w: S.fmt && S.fmt.width ? toCm(S.fmt.width, NEW_SIZE.w) : NEW_SIZE.w, h: S.fmt && S.fmt.height ? toCm(S.fmt.height, NEW_SIZE.h) : NEW_SIZE.h };
}

function dropTarget(e) {
  const paper = $('paper');
  const node = e.target.closest && e.target.closest('[data-rd-id]');
  const cellNode = e.target.closest && e.target.closest('td[data-rd-cell]');
  // 1) Tabellenzelle (Ziel innerhalb der Zelle hat Vorrang vor der Tabelle selbst)
  if (cellNode && (!node || !cellNode.contains(node) || node.closest('td[data-rd-cell]') === cellNode) && (!node || !node.dataset.rdAbs)) {
    return { kind: 'cell', cellNode, key: cellNode.dataset.rdCell };
  }
  // 2) neben ein absolut positioniertes Element
  if (node && node.dataset.rdAbs && isAbsHolderNode(node.parentElement)) {
    const holder = node.parentElement;
    const p = localPt(holder, e);
    const r = rectPx(node);
    const d = { top: p.y - r.y, bottom: r.y + r.h - p.y, left: (p.x - r.x) * 0.5, right: (r.x + r.w - p.x) * 0.5 };
    // Liegt der Zeiger außerhalb (Rand), gilt der freie Bereich
    if (Math.min(d.top, d.bottom, p.x - r.x, r.x + r.w - p.x) >= -1) {
      const side = Object.entries(d).sort((a, b) => a[1] - b[1])[0][0];
      return { kind: 'abs', holder, holderKey: holder.dataset.rdHolder, targetId: node.dataset.rdId, side, targetRect: r };
    }
  }
  // 3) frei in Kopf-/Fußbereich oder Rahmen
  const holder = e.target.closest && e.target.closest('[data-rd-holder]');
  if (holder && isAbsHolderNode(holder)) {
    const p = localPt(holder, e);
    const sz = newSize();
    let g = { x: p.x - 6, y: p.y - (sz.h * PX_CM) / 2, w: sz.w * PX_CM, h: sz.h * PX_CM };
    let snap = null;
    if (prefs.guides && !e.altKey) {
      const others = [...holder.children].filter((n) => n.dataset && n.dataset.rdAbs).map(rectPx);
      snap = snapRect(g, others, { w: holder.clientWidth, h: holder.clientHeight }, { th: 6 / (prefs.zoom / 100) });
      g = { ...g, x: g.x + snap.dx, y: g.y + snap.dy };
    }
    return { kind: 'free', holder, holderKey: holder.dataset.rdHolder, at: { x: Math.max(0, g.x / PX_CM), y: Math.max(0, g.y / PX_CM) }, ghost: g, snap };
  }
  // 4) Fließtext: vor/nach dem Element
  if (node && paper.contains(node)) {
    const r = node.getBoundingClientRect();
    return { kind: 'flow', node, targetId: node.dataset.rdId, side: e.clientY < r.top + r.height / 2 ? 'before' : 'after' };
  }
  const body = paper.querySelector('[data-rd-holder="body"]');
  if (body && e.target.closest && e.target.closest('.rd-page, .rd-sheet, #paper')) return { kind: 'flow-end', node: body };
  return null;
}

function clearDrop() {
  clearGuides();
  $('paper').querySelectorAll('.rd-drop-ghost, .rd-drop-line').forEach((n) => n.remove());
  $('paper').querySelectorAll('.rd-drop-cell, .rd-drop-moved').forEach((n) => n.classList.remove('rd-drop-cell', 'rd-drop-moved'));
}

/** Ergebnis der Einfügung (Position, verschobene Elemente) als Trockenlauf auf einer Kopie. */
function planAbs(t) {
  const holderKey = t.holderKey;
  const list = holderKey.startsWith('area:') ? S.design.areas[holderKey.slice(5)].elements : S.index.get(holderKey).el.elements;
  const copy = JSON.parse(JSON.stringify(list));
  const sz = newSize();
  const neu = { id: '__new', type: 'text', value: "''", box: { width: cm(sz.w), height: cm(sz.h) } };
  const target = t.targetId ? copy.find((x) => x.id === t.targetId) : null;
  const res = insertAbs(copy, neu, { target, side: t.kind === 'abs' ? t.side : 'free', at: t.at, auto: prefs.autoArrange, size: sz });
  return { box: neu.box, moved: res.moved };
}

function showDrop(t) {
  clearDrop();
  if (!t) return;
  const ind = (parent, cls, st) => parent.appendChild(Object.assign(el('div', { class: 'rd-drop-line ' + cls }), {})).style.cssText = st;
  if (t.kind === 'cell') {
    t.cellNode.classList.add('rd-drop-cell');
    return;
  }
  if (t.kind === 'abs' || t.kind === 'free') {
    const plan = planAbs(t);
    const g = { x: toCm(plan.box.left) * PX_CM, y: toCm(plan.box.top) * PX_CM, w: toCm(plan.box.width) * PX_CM, h: toCm(plan.box.height) * PX_CM };
    const gh = el('div', { class: 'rd-drop-ghost' });
    Object.assign(gh.style, { left: g.x + 'px', top: g.y + 'px', width: g.w + 'px', height: g.h + 'px' });
    t.holder.appendChild(gh);
    if (t.kind === 'abs') {
      const r = t.targetRect;
      const pos = { top: `left:${r.x}px;top:${r.y}px;width:${r.w}px`, bottom: `left:${r.x}px;top:${r.y + r.h}px;width:${r.w}px`, left: `left:${r.x}px;top:${r.y}px;height:${r.h}px`, right: `left:${r.x + r.w}px;top:${r.y}px;height:${r.h}px` }[t.side];
      ind(t.holder, t.side === 'top' || t.side === 'bottom' ? 'h' : 'v', pos);
    } else if (t.snap) drawGuides(t.holder, t.snap);
    for (const id of plan.moved) t.holder.querySelectorAll(`:scope > [data-rd-id="${CSS.escape(id)}"]`).forEach((n) => n.classList.add('rd-drop-moved'));
    return;
  }
  // Fließtext: Linie über/unter dem Ziel (im Papier-Koordinatensystem)
  const paper = $('paper');
  const z = prefs.zoom / 100;
  const pr = paper.getBoundingClientRect();
  const r = t.node.getBoundingClientRect();
  const y = t.kind === 'flow-end' ? r.bottom : t.side === 'before' ? r.top : r.bottom;
  if (getComputedStyle(paper).position === 'static') paper.style.position = 'relative';
  ind(paper, 'h', `left:${(r.left - pr.left) / z}px;top:${(y - pr.top) / z}px;width:${r.width / z}px`);
}

/** Ausdruck für den Pfad im Kontext (Wiederholungen) des Ziels. */
function exprFor(field, scopes) {
  const x = bindPath(field.path, scopes);
  return field.list ? `count(${x})` : x;
}

// ---------- Bausteine: mehrere Felder, Feld mit Beschriftung, Tabelle aus Liste ----------
function idGen() {
  let n = Number(nextId().slice(1));
  return () => `e${n++}`;
}
const fieldOf = (path) => (fieldIndex() || { fields: [] }).fields.find((f) => f.path === path) || { path, name: path, sample: '' };
function valueEl(id, f, scopes) {
  const e = { id, type: 'text', value: exprFor(f, scopes), style: { fontSize: '9pt' } };
  const fm = !f.list && guessFormat(f.sample);
  if (fm) e.format = fm;
  if (isNumeric(f.sample) && !f.list) e.style.textAlign = 'right';
  return applyFormatTo(e, false);
}
function labelEl(id, f) {
  return { id, type: 'text', value: f.labelPath ? f.labelPath : quote(f.name), style: { fontSize: '9pt', fontWeight: 'bold' } };
}
function contentWidth() {
  const p = S.design.page || {};
  const m = p.margin || {};
  return cm(toCm(p.width, 21) - toCm(m.left || '1cm') - toCm(m.right || '1cm'));
}
/** Tabelle für eine Liste: Kopfzeile mit Beschriftungen, eine Zeile je Eintrag, Summen für Beträge. */
function buildListTable(group, nid) {
  const idx = fieldIndex();
  const all = idx.fields.filter((f) => f.group === group && !f.list && f.path.split('[]').length === 2);
  const cols = [...all.filter((f) => f.sample), ...all.filter((f) => !f.sample)].slice(0, 6);
  const as = idx.itemName(group) || 'ROW';
  const rowScope = [{ as, path: group }];
  const cell = (e, style) => ({ elements: [e], ...(style ? { style } : {}) });
  const num = (f) => isNumeric(f.sample);
  const sums = cols.filter((f) => num(f) && (/\./.test(f.sample) || /AMOUNT|PRICE|TOTAL|SUM|NET|GROSS|VALUE|COST|TAX|DISCOUNT/i.test(f.key.split('.').pop())));
  const t = {
    id: nid(), type: 'table', style: { width: contentWidth() }, columns: cols.map((f) => (num(f) ? '2.5cm' : null)),
    repeat: { source: group.slice(0, -2), as },
    header: { rows: [{ style: { borderBottom: '0.5pt solid #000000' }, cells: cols.map((f) => cell({ ...labelEl(nid(), f), ...(num(f) ? { style: { fontSize: '9pt', fontWeight: 'bold', textAlign: 'right' } } : {}) })) }] },
    rows: [{ cells: cols.map((f) => {
      const v = valueEl(nid(), f, rowScope);
      if (sums.includes(f) && !v.format) v.format = { type: 'number', minFrac: '2', maxFrac: '2', groupSize: '3', negNumFormat: '-1.1' };
      return cell(v);
    }) }]
  };
  if (sums.length) {
    t.footer = { rows: [{ style: { borderTop: '0.5pt solid #000000' }, cells: cols.map((f, i) => {
      if (sums.includes(f)) return cell({ id: nid(), type: 'text', value: `sum(${bindPath(f.path, [])})`, format: guessFormat(f.sample) || { type: 'number', minFrac: '2', maxFrac: '2', groupSize: '3', negNumFormat: '-1.1' }, style: { fontSize: '9pt', fontWeight: 'bold', textAlign: 'right' } });
      return cell({ id: nid(), type: 'text', value: i === 0 ? quote('Summe') : "''", style: { fontSize: '9pt', fontWeight: 'bold' } });
    }) }] };
  }
  return t;
}

function placeBlock(t, drag) {
  const nid = idGen();
  const reg = (k) => (S.newR && S.newR.registry.get(k)) || {};
  const flowTarget = (list) => {
    // Block im Inhalt: vor/nach dem Ziel, sonst ans Ende
    if (t.kind === 'flow') {
      const e2 = S.index.get(t.targetId);
      if (e2 && !isAbsHolder(e2.holder) && e2.holder !== 'cell') {
        const i = e2.list.indexOf(e2.el);
        return { list: e2.list, at: t.side === 'before' ? i : i + 1 };
      }
    }
    return { list: list || S.design.body.elements, at: (list || S.design.body.elements).length };
  };
  if (drag.table) {
    const tbl = buildListTable(drag.table, nid);
    commit(() => { const ft = flowTarget(); ft.list.splice(ft.at, 0, tbl); }, { select: tbl.id });
    if (t.kind !== 'flow' && t.kind !== 'flow-end') msg('info', 'Tabellen kommen in den Inhalt (nicht in Kopf/Fuß) und wurden dort eingefügt.');
    return;
  }
  const fields = drag.multi.map(fieldOf);
  if (S.picked) S.picked.clear();
  const withLabel = prefs.withLabel;
  if (t.kind === 'cell') {
    // In eine Zelle: Felder untereinander, ohne Beschriftung
    const [tableId, section, ri, ci] = t.key.split(':');
    const tr = reg(tableId);
    const scopes = [...(tr.scopes || []), ...(section === 'rows' && tr.repeatScope ? [tr.repeatScope] : [])];
    const els = fields.map((f) => valueEl(nid(), f, scopes));
    commit(() => {
      const tbl = S.index.get(tableId).el;
      const c = (section === 'rows' ? tbl.rows : tbl[section].rows)[Number(ri)].cells[Number(ci)];
      if (!c.elements) {
        c.elements = c.value !== undefined && c.value !== null && c.value !== "''" ? [{ id: nid(), type: 'text', value: c.value, ...(c.format ? { format: c.format } : {}) }] : [];
        delete c.value;
        delete c.format;
      }
      c.elements.push(...els);
    }, { select: els[els.length - 1].id });
    return;
  }
  if (t.kind === 'abs' || t.kind === 'free') {
    const scopes = t.targetId ? reg(t.targetId).scopes || [] : t.holderKey.startsWith('area:') ? [] : reg(t.holderKey).scopes || [];
    const sz = newSize();
    const LBL = 3.5;
    let lastSel = null;
    commit(() => {
      const holderKey = t.holderKey;
      const box = holderKey.startsWith('area:') ? null : S.index.get(holderKey);
      const list = box ? box.el.elements : S.design.areas[holderKey.slice(5)].elements;
      let prev = t.targetId ? list.find((x) => x.id === t.targetId) : null;
      let first = true;
      let bottom = 0;
      for (const f of fields) {
        const v = valueEl(nid(), f, scopes);
        v.box = { width: cm(sz.w), height: cm(sz.h) };
        const lead = withLabel ? Object.assign(labelEl(nid(), f), { box: { width: cm(LBL), height: cm(sz.h) } }) : v;
        const opt = first ? { target: prev, side: t.kind === 'abs' ? t.side : 'free', at: t.at } : { target: prev, side: 'bottom' };
        const r = insertAbs(list, lead, { ...opt, auto: prefs.autoArrange, size: { w: withLabel ? LBL : sz.w, h: sz.h } });
        bottom = r.bottom;
        if (withLabel) bottom = insertAbs(list, v, { target: lead, side: 'right', auto: prefs.autoArrange, gap: 0.1 }).bottom;
        prev = lead;
        lastSel = v.id;
        first = false;
      }
      growHolder(box ? 'box' : holderKey, box ? holderKey : null, bottom);
    }, { select: fields.length ? undefined : null });
    if (lastSel) select(lastSel);
    return;
  }
  // Inhalt: einzelnes Feld direkt, sonst als kleine Tabelle Beschriftung | Wert
  const scopes = t.kind === 'flow' ? reg(t.targetId).scopes || [] : [];
  const tbl = { id: nid(), type: 'table', columns: withLabel ? ['4cm', null] : [null], rows: fields.map((f) => ({ cells: [
    ...(withLabel ? [{ elements: [labelEl(nid(), f)] }] : []), { elements: [valueEl(nid(), f, scopes)] }] })) };
  commit(() => { const ft = flowTarget(); ft.list.splice(ft.at, 0, tbl); }, { select: tbl.id });
}

function placeField(t, field) {
  if (field.table || (field.multi && field.multi.length > 1) || (prefs.withLabel && t.kind !== 'cell')) return placeBlock(t, field.multi || field.table ? field : { multi: [field.path] });
  const id = nextId();
  const neu = applyFormatTo({ id, type: 'text', value: "''", style: { fontSize: '9pt' } }, false);
  const reg = (k) => (S.newR && S.newR.registry.get(k)) || {};
  if (t.kind === 'cell') {
    const [tableId, section, ri, ci] = t.key.split(':');
    const tr = reg(tableId);
    const scopes = [...(tr.scopes || []), ...(section === 'rows' && tr.repeatScope ? [tr.repeatScope] : [])];
    neu.value = exprFor(field, scopes);
    commit(() => {
      const tbl = S.index.get(tableId).el;
      const rows = section === 'rows' ? tbl.rows : tbl[section].rows;
      const c = rows[Number(ri)].cells[Number(ci)];
      if (!c.elements) {
        c.elements = [];
        if (c.value !== undefined && c.value !== null && c.value !== "''") c.elements.push({ id: `e${Number(id.slice(1)) + 1}`, type: 'text', value: c.value, ...(c.format ? { format: c.format } : {}) });
        delete c.value;
        delete c.format;
      }
      c.elements.push(neu);
    }, { select: id });
    return;
  }
  if (t.kind === 'abs' || t.kind === 'free') {
    neu.value = exprFor(field, t.targetId ? reg(t.targetId).scopes || [] : t.holderKey.startsWith('area:') ? [] : reg(t.holderKey).scopes || []);
    const sz = newSize();
    neu.box = { width: cm(sz.w), height: cm(sz.h) };
    commit(() => {
      const holderKey = t.holderKey;
      const box = holderKey.startsWith('area:') ? null : S.index.get(holderKey);
      const list = box ? box.el.elements : S.design.areas[holderKey.slice(5)].elements;
      const target = t.targetId ? list.find((x) => x.id === t.targetId) : null;
      const r = insertAbs(list, neu, { target, side: t.kind === 'abs' ? t.side : 'free', at: t.at, auto: prefs.autoArrange, size: sz });
      growHolder(box ? 'box' : holderKey, box ? holderKey : null, r.bottom);
    }, { select: id });
    return;
  }
  if (t.kind === 'flow-end') {
    neu.value = exprFor(field, []);
    commit(() => S.design.body.elements.push(neu), { select: id });
    return;
  }
  const target = S.index.get(t.targetId);
  neu.value = exprFor(field, reg(t.targetId).scopes || []);
  commit(() => {
    const e2 = S.index.get(t.targetId);
    const i = e2.list.indexOf(e2.el);
    e2.list.splice(t.side === 'before' ? i : i + 1, 0, neu);
  }, { select: id });
  return target;
}

let lastDrop = null;
$('paper').addEventListener('dragover', (e) => {
  if (!S.dragField || prefs.src !== 'design' || !S.design) return;
  const t = dropTarget(e);
  if (!t) { clearDrop(); lastDrop = null; return; }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  const sig = JSON.stringify([t.kind, t.key, t.targetId, t.side, t.ghost && [Math.round(t.ghost.x), Math.round(t.ghost.y)]]);
  if (sig !== lastDrop) { lastDrop = sig; showDrop(t); }
});
$('paper').addEventListener('dragleave', (e) => {
  if (!e.relatedTarget || !$('paper').contains(e.relatedTarget)) { clearDrop(); lastDrop = null; }
});
$('paper').addEventListener('drop', (e) => {
  if (!S.dragField) return;
  e.preventDefault();
  const t = dropTarget(e);
  const f = S.dragField;
  S.dragField = null;
  lastDrop = null;
  clearDrop();
  if (t) placeField(t, f);
});

// Original-.rdl: Klick zeigt den Inspektor
$('paper').addEventListener('click', (e) => {
  if (prefs.src !== 'rdl' || !S.oldR) return;
  const node = e.target.closest('[data-rd-id]');
  if (!node) return;
  $('paper').querySelectorAll('.rd-selected').forEach((x) => x.classList.remove('rd-selected'));
  node.classList.add('rd-selected');
  showInspector(S.oldR.registry[Number(node.dataset.rdId)]);
  selectTab('inspect');
});

const infoTip = (text) => el('span', { class: 'info-tip', tabIndex: 0 }, el('span', { class: 'tip' }, text));

// ---------- Wert-Assistent ----------
// Ohne Ausdrücke: „Wenn … dann …“ (erste zutreffende Regel gewinnt) oder „Zusammensetzen“.
function ruleEditor(e, change) {
  const wrap = el('div', { class: 'rule' });
  const mode = e.rule ? e.rule.kind : 'plain';
  // Beim Umschalten das bisherige Feld mitnehmen
  const firstField = () => {
    if (e.rule) {
      const parts = e.rule.kind === 'join' ? e.rule.parts : [e.rule.else, ...(e.rule.cases || []).map((c) => c.then)];
      const f = (parts || []).find((p) => p && p.t === 'field' && p.v);
      if (f) return f.v;
    }
    return /^[A-Za-z_$][\w.$]*$/.test((e.value || '').trim()) ? e.value.trim() : '';
  };
  const save = (rule) => change((x) => {
    if (!rule) { delete x.rule; return; }
    x.rule = rule;
    x.value = ruleToExpr(rule);
  });
  const seg = el('div', { class: 'seg' },
    ...[['plain', 'Einfach'], ['cases', 'Wenn … dann'], ['join', 'Zusammensetzen']].map(([k, label]) => el('button', {
      type: 'button', class: mode === k ? 'on' : '',
      onclick: () => {
        if (k === mode) return;
        if (k === 'plain') { const f = firstField(); return change((x) => { delete x.rule; x.value = f || "''"; }); }
        const f = firstField();
        if (k === 'cases') save({ kind: 'cases', cases: [{ match: 'all', when: [{ field: f, op: 'empty' }], then: { t: 'text', v: '' } }], else: f ? { t: 'field', v: f } : { t: 'text', v: '' } });
        else save({ kind: 'join', parts: f ? [{ t: 'field', v: f }, { t: 'field', v: '' }] : [{ t: 'field', v: '' }, { t: 'field', v: '' }], sep: ' ', skipEmpty: true });
      }
    }, label)));
  wrap.append(el('div', { class: 'label' }, 'Wert ', infoTip('Einfach: ein Feld oder fester Text. Wenn … dann: mehrere Varianten mit Bedingung, die erste zutreffende wird gedruckt. Zusammensetzen: mehrere Felder/Texte hintereinander, leere Teile fallen weg.')), seg);
  const scopes = ((S.newR && S.newR.registry.get(e.id)) || {}).scopes || [];
  const partEd = (p, onChange, onDel) => el('div', { class: 'row' },
    el('select', { class: 'kind', onchange: (ev) => { p.t = ev.target.value; if (p.t === 'text' && p.v && absKey(p.v, scopes)) p.v = ''; onChange(); } }, el('option', { value: 'field', selected: p.t === 'field' }, 'Feld'), el('option', { value: 'text', selected: p.t === 'text' }, 'Text')),
    p.t === 'field'
      ? fieldPicker(p.v, scopes, (v) => { p.v = v; onChange(); })
      : el('textarea', { rows: 1, value: p.v || '', placeholder: 'Text', onchange: (ev) => { p.v = ev.target.value; onChange(); } }),
    onDel ? el('button', { type: 'button', class: 'secondary mini', title: 'Entfernen', onclick: onDel }, '✕') : null);
  if (!e.rule) {
    const v = (e.value || '').trim();
    let p = null;
    if (!v || v === "''" || isLiteral(v)) p = { t: 'text', v: !v || v === "''" ? '' : String(litValue(v)) };
    else if (absKey(v, scopes)) p = { t: 'field', v };
    // Umschalten Text → Feld ohne Wert ändert das Design nicht; die Auswahl trotzdem zeigen
    if (S.pendingPart && S.pendingPart.id === e.id && S.pendingPart.expr === v) p = S.pendingPart.p;
    S.pendingPart = null;
    if (p) wrap.append(partEd(p, () => {
      const next = partToExpr(p);
      if (next === (e.value || "''")) { S.pendingPart = { id: e.id, expr: v, p }; showProps(); return; }
      change((x) => (x.value = next));
    }));
    else wrap.append(el('div', { class: 'calc' }, el('b', {}, 'Berechneter Wert'), ' aus ', describeExpr(v, scopes) || 'festen Werten', prefs.pro ? null : el('div', { class: 'small muted' }, 'Ändern: oben „Wenn … dann“ / „Zusammensetzen“ wählen oder im Profi-Modus den Ausdruck bearbeiten.')));
    return wrap;
  }
  const r = JSON.parse(JSON.stringify(e.rule));
  const commitR = () => save(r);
  if (r.kind === 'cases') {
    r.cases.forEach((c, ci) => {
      const box = el('div', { class: 'case' });
      box.append(el('div', { class: 'row' }, el('span', { class: 'w' }, ci === 0 ? 'Wenn' : 'Sonst wenn'),
        c.when.length > 1 ? el('select', { onchange: (ev) => { c.match = ev.target.value; commitR(); } }, el('option', { value: 'all', selected: c.match !== 'any' }, 'alle zutreffen'), el('option', { value: 'any', selected: c.match === 'any' }, 'eine zutrifft')) : null,
        el('span', { class: 'grow' }),
        r.cases.length > 1 ? el('button', { type: 'button', class: 'secondary mini', title: 'Regel entfernen', onclick: () => { r.cases.splice(ci, 1); commitR(); } }, '✕') : null));
      condRows(box, c.when, scopes, commitR);
      box.append(el('div', { class: 'row' }, el('button', { type: 'button', class: 'secondary mini', onclick: () => { c.when.push({ field: '', op: 'eq', value: '' }); commitR(); } }, '+ Bedingung')));
      box.append(el('div', { class: 'row' }, el('span', { class: 'w' }, 'dann zeige')), partEd(c.then || (c.then = { t: 'text', v: '' }), commitR));
      wrap.append(box);
    });
    wrap.append(el('div', { class: 'row' }, el('button', { type: 'button', class: 'secondary mini', onclick: () => { r.cases.push({ match: 'all', when: [{ field: '', op: 'eq', value: '' }], then: { t: 'text', v: '' } }); commitR(); } }, '+ Regel')));
    wrap.append(el('div', { class: 'row' }, el('span', { class: 'w' }, 'Sonst zeige')), partEd(r.else || (r.else = { t: 'text', v: '' }), commitR));
  } else {
    r.parts.forEach((p, i) => wrap.append(partEd(p, commitR, r.parts.length > 1 ? () => { r.parts.splice(i, 1); commitR(); } : null)));
    wrap.append(el('div', { class: 'row' },
      el('button', { type: 'button', class: 'secondary mini', onclick: () => { r.parts.push({ t: 'field', v: '' }); commitR(); } }, '+ Teil'),
      el('span', { class: 'w' }, 'Trennzeichen'),
      el('select', { onchange: (ev) => { r.sep = ev.target.value === '\\n' ? '\n' : ev.target.value; commitR(); } },
        ...[[' ', 'Leerzeichen'], [', ', 'Komma'], [' - ', 'Bindestrich'], ['/', 'Schrägstrich'], ['', 'keins'], ['\\n', 'neue Zeile']].map(([v, l]) => el('option', { value: v, selected: (r.sep === '\n' ? '\\n' : r.sep) === v }, l)))));
    wrap.append(el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: r.skipEmpty !== false, onchange: (ev) => { r.skipEmpty = ev.target.checked; commitR(); } }), el('span', {}, 'Leere Teile weglassen (samt Trennzeichen)')));
  }
  let err = null;
  try { parse(e.value || "''"); } catch (x) { err = x.message; }
  if (prefs.pro) wrap.append(el('details', { class: 'small muted' }, el('summary', {}, 'Erzeugter Ausdruck'), el('code', { class: 'mono' }, e.value || ''), err ? el('div', { class: 'msg warn' }, err) : null));
  return wrap;
}

/** Bedingungszeilen: [Feld] [ist gleich …] [Wert] ✕ */
function condRows(box, when, scopes, onChange) {
  when.forEach((w, wi) => {
    const op = OPS.find((o) => o.op === w.op) || OPS[0];
    box.append(el('div', { class: 'row cond' }, fieldPicker(w.field, scopes, (v) => { w.field = v; onChange(); }),
      el('select', { onchange: (ev) => { w.op = ev.target.value; if (!OPS.find((o) => o.op === w.op).arg) delete w.value; onChange(); } }, ...OPS.map((o) => el('option', { value: o.op, selected: o.op === w.op }, o.label))),
      op.arg ? el('input', { type: 'text', value: w.value ?? '', placeholder: 'Wert', onchange: (ev) => { w.value = ev.target.value; onChange(); } }) : null,
      when.length > 1 ? el('button', { type: 'button', class: 'secondary mini', title: 'Bedingung entfernen', onclick: () => { when.splice(wi, 1); onChange(); } }, '✕') : null));
  });
}

/** Sichtbarkeit ohne Ausdruck: Immer / Nur wenn … */
function visibleEditor(e, change) {
  const scopes = ((S.newR && S.newR.registry.get(e.id)) || {}).scopes || [];
  const wrap = el('div', { class: 'rule' });
  const mode = e.visibleRule ? 'rule' : e.visibleIf ? 'expr' : 'always';
  const save = (vr) => change((x) => {
    if (!vr) { delete x.visibleRule; delete x.visibleIf; return; }
    x.visibleRule = vr;
    const c = condsToExpr(vr);
    if (c) x.visibleIf = c;
    else delete x.visibleIf;
  });
  wrap.append(el('div', { class: 'label' }, 'Sichtbar ', infoTip('Immer, oder nur wenn Bedingungen zutreffen (z. B. „Rabatt ist nicht leer“). Ausgeblendete Elemente zeigt oben „Ausgeblendete zeigen“.')),
    el('div', { class: 'seg' },
      el('button', { type: 'button', class: mode === 'always' ? 'on' : '', onclick: () => mode !== 'always' && save(null) }, 'Immer'),
      el('button', { type: 'button', class: mode !== 'always' ? 'on' : '', onclick: () => mode === 'always' && save({ match: 'all', when: [{ field: '', op: 'notEmpty' }] }) }, 'Nur wenn …')));
  if (mode === 'expr') {
    wrap.append(el('div', { class: 'calc' }, el('b', {}, 'Eigene Bedingung'), ' mit ', describeExpr(e.visibleIf, scopes) || 'festen Werten',
      el('div', { class: 'row' }, el('button', { type: 'button', class: 'secondary mini', onclick: () => save({ match: 'all', when: [{ field: '', op: 'notEmpty' }] }) }, 'Durch einfache Bedingung ersetzen'))));
  }
  if (mode === 'rule') {
    const vr = JSON.parse(JSON.stringify(e.visibleRule));
    const commitV = () => save(vr);
    if (vr.when.length > 1) wrap.append(el('div', { class: 'row' }, el('span', { class: 'w' }, 'wenn'), el('select', { onchange: (ev) => { vr.match = ev.target.value; commitV(); } }, el('option', { value: 'all', selected: vr.match !== 'any' }, 'alle zutreffen'), el('option', { value: 'any', selected: vr.match === 'any' }, 'eine zutrifft'))));
    condRows(wrap, vr.when, scopes, commitV);
    wrap.append(el('div', { class: 'row' }, el('button', { type: 'button', class: 'secondary mini', onclick: () => { vr.when.push({ field: '', op: 'eq', value: '' }); commitV(); } }, '+ Bedingung')));
  }
  return wrap;
}

// ---------- Felder in Klartext ----------
function fieldIndex() {
  if (!S.dataJson) return null;
  if (!S.fieldIdx || S.fieldIdx.src !== S.dataJson) S.fieldIdx = { src: S.dataJson, idx: buildFieldIndex(S.dataJson) };
  return S.fieldIdx.idx;
}
/** Klartextname eines Ausdrucks/Pfads im Kontext; null wenn unbekannt. */
function fieldLabel(expr, scopes = []) {
  const idx = fieldIndex();
  const k = absKey(expr, scopes);
  const f = idx && k && idx.get(k);
  if (!f) return null;
  return f.group.endsWith('[]') && f.key !== f.group.replace(/\[\]/g, '') ? `${f.name} (${f.groupName})` : f.name;
}
function describeExpr(x, scopes) {
  let ps = [];
  try { ps = pathsOf(x); } catch { return null; }
  const names = [...new Set(ps.map((p) => fieldLabel(p, scopes) || p))];
  return names.length ? names.join(', ') : null;
}

/** Feldauswahl: Knopf mit Klartextnamen; Klick öffnet Suche; Felder lassen sich auch daraufziehen. */
function fieldPicker(value, scopes, onPick) {
  const name = value ? fieldLabel(value, scopes) || value : null;
  const btn = el('button', { type: 'button', class: 'picker' + (value ? '' : ' empty'), title: value || 'Feld wählen' },
    el('span', { class: 'n' }, name || 'Feld wählen …'), prefs.pro && value && name !== value ? el('span', { class: 'p' }, value) : null);
  btn.addEventListener('dragover', (ev) => { if (S.dragField) { ev.preventDefault(); btn.classList.add('drop'); } });
  btn.addEventListener('dragleave', () => btn.classList.remove('drop'));
  btn.addEventListener('drop', (ev) => {
    if (!S.dragField) return;
    ev.preventDefault();
    const f = S.dragField;
    S.dragField = null;
    onPick(bindPath(f.path, scopes));
  });
  btn.addEventListener('click', () => {
    closeMenu();
    const idx = fieldIndex();
    if (!idx) return;
    const list = el('div', { class: 'pick-list' });
    const q = el('input', { type: 'text', placeholder: 'Feld suchen …' });
    const fill = () => {
      list.innerHTML = '';
      const t = q.value.trim().toLowerCase();
      let n = 0;
      let last = null;
      for (const f of idx.fields) {
        if (f.section === 'labels' || f.list) continue;
        if (t && !`${f.name} ${f.key} ${f.sample}`.toLowerCase().includes(t)) continue;
        if (++n > 200) break;
        if (f.groupName !== last) { last = f.groupName; list.append(el('div', { class: 'grp' }, f.groupName)); }
        list.append(el('button', { type: 'button', onclick: () => { closeMenu(); onPick(bindPath(f.path, scopes)); } },
          el('span', { class: 'n' }, f.name), el('span', { class: 's' }, f.sample || '–'), prefs.pro ? el('span', { class: 'p' }, f.key) : null));
      }
      if (!n) list.append(el('div', { class: 'small muted' }, 'Kein Feld gefunden.'));
    };
    q.addEventListener('input', fill);
    const m = el('div', { class: 'rd-menu rd-pop' }, q, list);
    document.body.append(m);
    const r = btn.getBoundingClientRect();
    m.style.left = Math.max(4, Math.min(r.left, innerWidth - 324)) + 'px';
    m.style.top = Math.min(r.bottom + 4, innerHeight - 340) + 'px';
    fill();
    q.focus();
  });
  return btn;
}

// ---------- Eigenschaften ----------
const TYPE_LABEL = { text: 'Text', image: 'Bild', line: 'Linie', box: 'Rahmen', table: 'Tabelle', unknown: 'Unbekannt' };
const isLiteral = (x) => {
  try {
    const a = parse(x);
    return a.k === 'lit' && typeof a.v === 'string';
  } catch {
    return false;
  }
};
const litValue = (x) => parse(x).v;

function exprError(x) {
  try {
    parse(x);
    return null;
  } catch (e) {
    return e.message;
  }
}

/** Eingabefeld, das bei "change" übernimmt. check(v) → Fehlertext oder null. */
function input(label, value, onCommit, { area = false, check = null, list = null, placeholder = '', tip = null, type = 'text' } = {}) {
  const err = el('div', { class: 'err', hidden: true });
  const inp = area
    ? el('textarea', { value: value ?? '', placeholder, rows: 2, spellcheck: false })
    : el('input', { type, value: value ?? '', placeholder, spellcheck: false });
  if (list) inp.setAttribute('list', list);
  const validate = () => {
    const m = check ? check(inp.value) : null;
    err.hidden = !m;
    err.textContent = m || '';
    return !m;
  };
  inp.addEventListener('input', validate);
  let done = false;
  inp.addEventListener('change', () => {
    if (done || !inp.isConnected) return;
    if (validate() && inp.value !== String(value ?? '')) {
      done = true;
      onCommit(inp.value);
    }
  });
  if (area) inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      inp.dispatchEvent(new Event('change'));
    }
  });
  const lab = el('label', {}, label);
  if (tip) lab.append(el('span', { class: 'info-tip', tabIndex: 0 }, el('span', { class: 'tip' }, tip)));
  return el('div', { class: 'field' }, lab, inp, err);
}
const exprCheck = (allowEmpty) => (v) => (allowEmpty && !v.trim() ? null : exprError(v));
const lenCheck = (v) => (!v.trim() || LEN_RE.test(v.trim()) ? null : 'Länge mit Einheit, z. B. 2.5cm oder 9pt');

function setOrDelete(obj, key, v) {
  if (v === null || v === undefined || v === '') delete obj[key];
  else obj[key] = v;
}

function toggle(label, on, onClick) {
  return el('button', { type: 'button', class: on ? 'on' : '', onclick: onClick }, label);
}

function showProps() {
  const box = $('inspect');
  box.innerHTML = '';
  if (prefs.src !== 'design') return;
  if (!S.design) return;
  const entry = S.sel && S.index.get(S.sel);
  if (!entry) {
    box.append(el('div', { class: 'small muted' }, 'Ein Element in der Vorschau anklicken. Absolut positionierte Elemente (Kopf/Fuß) lassen sich ziehen; die Ecke unten rechts ändert die Größe. Pfeiltasten verschieben, Entf löscht, Strg+Z macht rückgängig.'));
    return;
  }
  const e = entry.el;
  const reg = S.newR && S.newR.registry.get(e.id);
  const change = (fn) => commit(() => fn(S.index.get(e.id).el));
  const form = el('div', { class: 'props' });
  form.append(el('h3', {}, TYPE_LABEL[e.type] || e.type, el('span', { class: 'mono' }, e.id), reg && reg.count > 1 ? el('span', { class: 'pill' }, `${reg.count}× (Wiederholung)`) : null));
  if (reg && reg.value !== undefined && reg.value !== null) {
    form.append(el('div', { class: 'label' }, 'Ergebnis'), el('div', { class: 'result' }, reg.value === '' ? '(leer)' : reg.value));
  } else if (!reg) form.append(el('div', { class: 'small muted' }, 'Gerade nicht sichtbar (Bedingung) oder nicht auf dieser Seite.'));

  const scopes = (reg && reg.scopes) || [];
  if (scopes.length) form.append(el('div', { class: 'small muted' }, `In Wiederholung: ${scopes.map((s) => `${s.as} (${s.path})`).join(' › ')}. Felder der Zeile direkt, äußere Zeilen über ihren Namen.`));

  if (e.type === 'text') {
    if (e.xpath) form.append(el('div', { class: 'msg warn' }, 'Aus dem Layout nicht umgesetzt: ' + e.xpath));
    if (S.labelState === 'placeholder' && /(^|[^\w.])labels\./.test(e.value || '')) form.append(el('div', { class: 'msg warn' }, 'Beschriftung ist ein Platzhalter (aus dem Elementnamen). Oben „Beschriftungen: Aus IFS holen“ lädt die echten Texte in der gewählten Sprache.'));
    form.append(ruleEditor(e, change));
    if (!e.rule && prefs.pro) form.append(input('Wert (Ausdruck)', e.value || '', (v) => change((x) => (x.value = v.trim() || "''")), {
      area: true, check: exprCheck(true), list: 'dl-paths',
      tip: "Datenfeld wie data.ORDER_NO, Text in Hochkommas 'Text', Funktionen wie concat(a, ' ', b), count(liste), if(bedingung, a, b). Tab „Felder“ fügt Pfade per Klick ein."
    }));
    if (isFixedText(e)) form.append(translationsEditor(e, change));
    form.append(formatEditor(e, change));
  }
  if (e.type === 'image') {
    form.append(input('Bilddatei', e.file || '', (v) => change((x) => setOrDelete(x, 'file', v.trim())), { tip: 'Name in IFS „Report Logos“ / „Report Images“, z. B. IFSlogbw.gif.' }));
    form.append(input('Bildname aus Daten (je Zeile ein Ausdruck)', (e.sources || []).join('\n'), (v) => change((x) => setOrDelete(x, 'sources', v.split('\n').map((s) => s.trim()).filter(Boolean).length ? v.split('\n').map((s) => s.trim()).filter(Boolean) : null)), {
      area: true, check: (v) => v.split('\n').map((s) => s.trim()).filter(Boolean).map(exprError).find(Boolean) || null
    }));
    if (e.fromDatabase) form.append(el('div', { class: 'small muted' }, 'Bild kommt in IFS per SQL aus der Datenbank (Media Library); die Vorschau zeigt einen Platzhalter.'));
  }
  if (e.type === 'table') {
    if (e.repeat) {
      form.append(el('div', { class: 'grid2' },
        input('Wiederholen für (Liste)', e.repeat.source || '', (v) => change((x) => (x.repeat.source = v.trim() || null)), { check: exprCheck(true), list: 'dl-paths' }),
        input('Zeile heißt', e.repeat.as, (v) => change((x) => (x.repeat.as = v.trim())), { check: (v) => (/^[A-Za-z_]\w*$/.test(v.trim()) ? null : 'Name aus Buchstaben, Ziffern, _') })));
      if (e.repeat.xpath) form.append(el('div', { class: 'msg warn' }, 'Aus dem Layout nicht umgesetzt: ' + e.repeat.xpath));
    }
    form.append(input('Spaltenbreiten', (e.columns || []).join(', '), (v) => change((x) => setOrDelete(x, 'columns', v.split(',').map((s) => s.trim()).filter(Boolean))), {
      check: (v) => v.split(',').map((s) => s.trim()).filter(Boolean).map(lenCheck).find(Boolean) || null, tip: 'Kommagetrennt, z. B. 2cm, 6cm, 2.5cm'
    }));
    form.append(el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: !!e.showWhenEmpty, onchange: (ev) => change((x) => setOrDelete(x, 'showWhenEmpty', ev.target.checked || null)) }), el('span', {}, 'Auch ohne Zeilen anzeigen')));
  }
  if (e.type === 'unknown') form.append(el('div', { class: 'small muted' }, `Element <${e.tag}> aus dem Layout; wird noch nicht dargestellt.`));

  if (e.type !== 'unknown') {
    if (e.xpathVisible) form.append(el('div', { class: 'msg warn' }, 'Bedingung aus dem Layout nicht umgesetzt: ' + e.xpathVisible));
    form.append(visibleEditor(e, change));
    if (prefs.pro) form.append(input('Sichtbar wenn (Ausdruck)', e.visibleIf || '', (v) => change((x) => { delete x.visibleRule; setOrDelete(x, 'visibleIf', v.trim()); }), {
      area: true, check: exprCheck(true), list: 'dl-paths', placeholder: 'leer = immer sichtbar', tip: "Bedingung, z. B. data.PRINT_PRICES_INCL_TAX == 'Y' oder count(data.ORDER_LINES) > 0"
    }));
    form.append(boxEditor(e, entry, change));
    if (e.type !== 'line') form.append(styleEditor(e, change));
    else form.append(input('Linie', (e.style && e.style.borderTop) || '', (v) => change((x) => { x.style = x.style || {}; x.style.borderTop = v.trim() || '0.5pt solid #000000'; }), { placeholder: '0.5pt solid #000000' }));
  }
  box.append(form);
}

// ---------- Übersetzungen eigener Texte ----------
function isFixedText(e) {
  if (e.rule) return false;
  try { const a = parse(e.value || "''"); return a.k === 'lit' && typeof a.v === 'string'; } catch { return false; }
}
function translationsEditor(e, change) {
  const box = el('div', { class: 'tr-box' });
  const tr = e.translations || {};
  const lang = S.lang || (S.job && S.job.langCode) || 'en';
  box.append(el('div', { class: 'label' }, 'Übersetzungen', el('span', { class: 'info-tip', tabindex: '0' }, el('span', { class: 'tip' }, 'Fester Text in weiteren Sprachen. Im PDF gilt die Sprache des Reports (Gateway-Parameter language); in der Vorschau die Sprache unter „Vorschau-Optionen“. Ohne Übersetzung erscheint der Grundtext.'))));
  const codes = Object.keys(tr);
  for (const c of codes) {
    box.append(el('div', { class: 'tr-row' + (c.toLowerCase() === String(lang).toLowerCase() ? ' on' : '') },
      el('span', { class: 'pill mono', title: (LANGUAGE_CODES.find(([k]) => k === c) || [])[1] || c }, c),
      el('input', { type: 'text', value: tr[c], 'aria-label': `Übersetzung ${c}`, onchange: (ev) => change((x) => { x.translations = { ...(x.translations || {}), [c]: ev.target.value }; }) }),
      el('button', { type: 'button', class: 'tb tb-del', title: `Übersetzung ${c} löschen`, 'aria-label': `Übersetzung ${c} löschen`, onclick: () => change((x) => { delete x.translations[c]; if (!Object.keys(x.translations).length) delete x.translations; }) }, '🗑')));
  }
  const host = el('div', { class: 'tr-add' });
  box.append(host);
  const items = LANGUAGE_CODES.filter(([k]) => !codes.includes(k)).map(([k, n]) => ({ value: k, label: `${k} – ${n}`, sub: '' }));
  const cb = createCombobox(host, {
    placeholder: 'Sprache hinzufügen (Code suchen) …',
    items,
    onSelect: (it) => change((x) => { x.translations = { ...(x.translations || {}), [it.value]: (x.translations || {})[it.value] ?? '' }; })
  });
  // Eigener Code (z. B. „de-AT“): Enter im Suchfeld
  cb.input.addEventListener('keydown', (ev) => {
    const v = cb.input.value.trim();
    if (ev.key === 'Enter' && LANG_RE.test(v) && !items.some((i) => i.value === v)) { ev.preventDefault(); change((x) => { x.translations = { ...(x.translations || {}), [v]: '' }; }); }
  });
  return box;
}

function boxEditor(e, entry, change) {
  const abs = isAbsHolder(entry.holder);
  const b = e.box || {};
  const keys = e.type === 'table' ? ['left', 'top'] : e.type === 'line' ? ['left', 'top', 'width'] : ['left', 'top', 'width', 'height'];
  const names = { left: abs ? 'Links' : 'Einzug', top: 'Oben', width: 'Breite', height: 'Höhe' };
  const shown = abs ? keys : keys.filter((k) => k !== 'top');
  if (!abs && e.type === 'text') return el('div', { class: 'small muted' }, 'Im Fließtext/Tabellenzelle: Position ergibt sich aus der Zelle.');
  const wrap = el('div', { class: shown.length === 4 ? 'grid4' : 'grid3' });
  for (const k of shown) wrap.append(input(names[k], b[k] || '', (v) => change((x) => { x.box = x.box || {}; setOrDelete(x.box, k, v.trim()); if (!Object.keys(x.box).length) delete x.box; }), { check: lenCheck }));
  return el('div', {}, el('div', { class: 'label' }, abs ? 'Position und Größe' : 'Größe'), wrap);
}

function styleEditor(e, change) {
  const s = e.style || {};
  const set = (k, v) => change((x) => { x.style = x.style || {}; setOrDelete(x.style, k, v); if (!Object.keys(x.style).length) delete x.style; });
  const align = el('select', { onchange: (ev) => set('textAlign', ev.target.value) },
    ...[['', 'Standard'], ['left', 'Links'], ['center', 'Mitte'], ['right', 'Rechts'], ['justify', 'Blocksatz']].map(([v, t]) => el('option', { value: v, selected: (s.textAlign || '') === v }, t)));
  return el('div', {},
    el('div', { class: 'label' }, 'Schrift und Farbe'),
    el('div', { class: 'grid3' },
      input('Größe', s.fontSize || '', (v) => set('fontSize', v.trim()), { check: lenCheck, placeholder: '9pt' }),
      input('Farbe', s.color || '', (v) => set('color', v.trim()), { placeholder: '#000000' }),
      input('Hintergrund', s.backgroundColor || '', (v) => set('backgroundColor', v.trim()), { placeholder: 'keiner' })),
    el('div', { class: 'row', style: 'align-items:center;gap:6px;margin-top:6px' },
      el('span', { class: 'toggle' },
        toggle('F', s.fontWeight === 'bold', () => set('fontWeight', s.fontWeight === 'bold' ? null : 'bold')),
        toggle('K', s.fontStyle === 'italic', () => set('fontStyle', s.fontStyle === 'italic' ? null : 'italic'))),
      el('div', { class: 'field', style: 'flex:1' }, align)),
    input('Schriftart', s.fontFamily || '', (v) => set('fontFamily', v.trim()), { placeholder: 'wie Seite' }));
}

function formatEditor(e, change) {
  const f = e.format || null;
  const kind = f ? f.type : '';
  const sel = el('select', {
    onchange: (ev) => change((x) => {
      const t = ev.target.value;
      if (!t) delete x.format;
      else if (t === 'number') x.format = { type: 'number', minFrac: '2', maxFrac: '2', groupSize: '3', negNumFormat: '-1.1' };
      else x.format = { type: 'datetime', dateFormat: 'short', timeFormat: 'none' };
    })
  }, ...[['', 'kein Format'], ['number', 'Zahl'], ['datetime', 'Datum/Zeit']].map(([v, t]) => el('option', { value: v, selected: kind === v }, t)));
  const out = el('div', {}, el('div', { class: 'label' }, 'Format'), sel);
  const setF = (k, v) => change((x) => setOrDelete(x.format, k, v));
  if (kind === 'number') {
    out.append(el('div', { class: 'grid3', style: 'margin-top:6px' },
      input('Min. Nachk.', f.minFrac || '', (v) => setF('minFrac', v.trim()), { check: (v) => (/^-?\d*$/.test(v.trim()) ? null : 'Zahl') }),
      input('Max. Nachk.', f.maxFrac || '', (v) => setF('maxFrac', v.trim()), { check: (v) => (/^-?\d*$/.test(v.trim()) ? null : 'Zahl') }),
      input('Gruppe', f.groupSize || '', (v) => setF('groupSize', v.trim()), { check: (v) => (/^\d*$/.test(v.trim()) ? null : 'Zahl'), tip: 'Tausendergruppe: 3, oder 0 ohne Trennzeichen' })));
  }
  if (kind === 'datetime') {
    const opts = (cur, k) => el('select', { onchange: (ev) => setF(k, ev.target.value) }, ...['none', 'short', 'medium', 'long'].map((v) => el('option', { value: v, selected: cur === v }, v)));
    out.append(el('div', { class: 'grid2', style: 'margin-top:6px' },
      el('div', { class: 'field' }, el('label', {}, 'Datum'), opts(f.dateFormat || 'none', 'dateFormat')),
      el('div', { class: 'field' }, el('label', {}, 'Zeit'), opts(f.timeFormat || 'none', 'timeFormat'))));
  }
  return out;
}

// ---------- Inspektor (Original .rdl) ----------
function kv(dl, k, v, cls) {
  if (v === null || v === undefined || v === '') return;
  dl.append(el('dt', {}, k), el('dd', { class: cls || '' }, String(v)));
}

function showInspector(info) {
  const box = $('inspect');
  box.innerHTML = '';
  if (!info) return;
  box.append(el('h3', { style: 'font-size:13px' }, '<' + info.tag + '>'));
  const dl = el('dl', { class: 'kv' });
  kv(dl, 'Wert', info.value === '' ? '(leer)' : info.value);
  if (info.raw !== undefined && info.raw !== info.value) kv(dl, 'Rohwert', info.raw);
  kv(dl, 'Format', info.format);
  kv(dl, 'Hinweis', info.note);
  box.appendChild(dl);
  if (info.data) box.append(el('div', { class: 'label' }, 'Datenbindung (XPath)'), el('div', { class: 'xpath' }, info.data));
  if (info.condition) box.append(el('div', { class: 'label' }, 'Sichtbar wenn'), el('div', { class: 'xpath' }, info.condition));
  const props = Object.entries(info.props || {});
  if (props.length) {
    const pd = el('dl', { class: 'kv' });
    for (const [k, v] of props) kv(pd, k, v);
    box.append(el('div', { class: 'label' }, 'Eigenschaften'), pd);
  }
}

function renderNotes(notes, warnings) {
  const box = $('notes');
  box.innerHTML = '';
  if (S.layoutInfo) {
    const li = S.layoutInfo;
    box.appendChild(el('div', { class: 'stat' }, ...[`Seite ${li.size}`, `${li.counts.tables} Tabellen`, `${li.counts.textFields} Textfelder`, `${li.counts.conditions} Bedingungen`, `${li.counts.images} Bilder`, `Seitentypen: ${li.pageTypes.join(', ') || '–'}`].map((t) => el('span', {}, t))));
  }
  const all = [...notes];
  for (const w of warnings || []) all.push(w.msg + (w.count > 1 ? ` (${w.count}×)` : ''));
  all.push('Vorschau ohne echten Seitenumbruch: die rote Linie markiert die Seitenhöhe, gestrichelt = Seitenumbruch im Layout. Logos kommen aus IFS (Report Logos/Images); Bilder aus der Datenbank (Media Library) sind Platzhalter.');
  box.appendChild(el('ul', { class: 'note-list' }, ...all.map((n) => el('li', {}, n))));
}

// ---------- Felder ----------
/** Datenpfad (data.ORDER_LINES[].LINE_NO) → Ausdruck im Kontext der Wiederholungen des Elements. */
function bindPath(path, scopes) {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const pre = scopes[i].path;
    if (path.startsWith(pre + '.')) {
      const rest = path.slice(pre.length + 1).replace(/\[\]/g, '');
      return i === scopes.length - 1 ? rest : `${scopes[i].as}.${rest}`;
    }
  }
  return path.replace(/\[\]/g, '');
}

function renderFields() {
  const box = $('fields');
  box.innerHTML = '';
  if (!S.dataJson) return;
  const idx = fieldIndex();
  const filter = $('fields-filter').value.trim().toLowerCase();
  const entry = S.sel && S.index.get(S.sel);
  const bindable = prefs.src === 'design' && entry && entry.el.type === 'text';
  const scopes = (bindable && S.newR && (S.newR.registry.get(S.sel) || {}).scopes) || [];
  // Pfade auch als Vorschlagsliste für Ausdrucksfelder (Profi-Modus)
  let dl = $('dl-paths');
  if (!dl) {
    dl = el('datalist', { id: 'dl-paths' });
    document.body.append(dl);
  }
  dl.innerHTML = '';
  for (const f of idx.fields.slice(0, 1500)) dl.append(el('option', { value: bindPath(f.path, scopes), label: `${f.name} · ${f.sample || '–'}` }));

  const canDrag = prefs.src === 'design' && !!S.design;
  const extraPaths = new Set(((S.design && S.design.extraFields) || []).map((x) => `${x.level}.${x.name}`));
  box.append(el('div', { class: 'fhead' },
    el('label', { class: 'check', title: 'Beim Hineinziehen links eine Beschriftung (aus IFS) mit anlegen. Gilt nicht in Tabellenzellen.' }, el('input', { type: 'checkbox', checked: !!prefs.withLabel, onchange: (ev) => { prefs.withLabel = ev.target.checked; savePrefs(); } }), el('span', {}, 'Mit Beschriftung einfügen')),
    S.picked && S.picked.size ? el('button', { type: 'button', class: 'secondary mini', onclick: () => { S.picked.clear(); renderFields(); } }, `${S.picked.size} gewählt · aufheben`) : null),
    el('div', { class: 'small muted' }, canDrag ? 'Feld ins Layout ziehen legt es dort an. Strg+Klick wählt mehrere (z. B. Adresse) zum gemeinsamen Ziehen. Listen-Überschrift ziehen = Tabelle. ' : '', bindable ? `Klick setzt das Feld in das gewählte Element.` : ''));
  const groups = new Map();
  for (const f of idx.fields) {
    if (filter && !`${f.name} ${f.key} ${f.sample} ${f.groupName}`.toLowerCase().includes(filter)) continue;
    if (!groups.has(f.group)) groups.set(f.group, []);
    groups.get(f.group).push(f);
  }
  let shown = 0;
  const rank = (g) => (g === 'data' ? 0 : g.startsWith('data.') ? 1 : g === 'variables' ? 3 : g === 'labels' ? 4 : 5);
  for (const [g, list] of [...groups].sort((a, b) => rank(a[0]) - rank(b[0]))) {
    const isList = g.endsWith('[]');
    const first = list[0];
    const open = !!filter || g === 'data' || isList;
    const tableable = canDrag && isList && g.split('[]').length === 2;
    const det = el('details', { class: 'fgroup' + (isList ? ' list' : ''), open },
      el('summary', {
        draggable: tableable,
        title: tableable ? 'Ganze Liste ins Layout ziehen: legt eine Tabelle an (Kopfzeile, eine Zeile je Eintrag, Summen).' : '',
        ondragstart: (ev) => { S.dragField = { table: g }; ev.dataTransfer.setData('text/plain', g); ev.dataTransfer.effectAllowed = 'copy'; },
        ondragend: () => { S.dragField = null; clearDrop(); }
      }, el('span', {}, first.groupName, tableable ? el('span', { class: 'tbl-hint' }, ' ⇢ als Tabelle ziehen') : null), el('span', { class: 'cnt' }, isList ? `Liste · ${list.length} Felder` : String(list.length))));
    for (const f of list) {
      if (++shown > 600) break;
      const expr = bindPath(f.path, scopes);
      det.append(el('div', {
        class: 'fieldrow' + (f.list ? ' list' : '') + (bindable ? ' bindable' : '') + (S.picked && S.picked.has(f.path) ? ' picked' : '') + (extraPaths.has(f.path) ? ' extra' : ''),
        title: f.key + (f.sample ? `\nBeispiel: ${f.sample}` : '') + (canDrag ? '\nIns Layout ziehen' : '') + (bindable ? '\nKlick: in das gewählte Element' : ''),
        draggable: canDrag,
        ondragstart: (ev) => {
          const picked = S.picked && S.picked.has(f.path) && S.picked.size > 1 ? idx.fields.filter((x) => S.picked.has(x.path)).map((x) => x.path) : null;
          S.dragField = picked ? { multi: picked } : { path: f.path, list: f.list };
          ev.dataTransfer.setData('text/plain', f.path);
          ev.dataTransfer.effectAllowed = 'copy';
        },
        ondragend: () => { S.dragField = null; clearDrop(); },
        onclick: (ev) => {
          if (ev.ctrlKey || ev.metaKey || ev.shiftKey) {
            // Mehrfachauswahl: mehrere Felder auf einmal ziehen (z. B. Adressblock)
            S.picked = S.picked || new Set();
            if (S.picked.has(f.path)) S.picked.delete(f.path); else S.picked.add(f.path);
            renderFields();
            return;
          }
          if (!bindable) return;
          const id = S.sel;
          commit(() => { const x = S.index.get(id).el; delete x.rule; x.value = f.list ? `count(${expr})` : expr; });
        }
      }, el('span', { class: 'v' }, f.list ? `Anzahl ${f.name}` : f.section === 'labels' ? `„${f.sample}“` : f.name),
      el('span', { class: 's' }, f.list ? f.sample : f.section === 'labels' ? f.name : f.sample || '(leer)'),
      el('span', { class: 'x' }, expr)));
    }
    box.append(det);
  }
  if (shown > 600) box.append(el('div', { class: 'small muted' }, 'Weitere Treffer: Suche verfeinern.'));
  if (!shown) box.append(el('div', { class: 'small muted' }, 'Kein Feld gefunden.'));
}
$('fields-filter').addEventListener('input', renderFields);

// ---------- Zusatzfelder (Daten, die IFS nicht liefert) ----------
const X = { levels: [], edit: null, combo: null, keys: new Set() };
function extraLevels() {
  const lv = S.shape ? levelsOf(S.shape) : levelsOfJson(S.dataJson);
  return lv;
}
function renderExtraList() {
  const box = $('extra-list');
  box.innerHTML = '';
  const list = (S.design && S.design.extraFields) || [];
  if (!list.length) { box.append(el('div', { class: 'small muted' }, 'Noch keine Zusatzfelder.')); return; }
  list.forEach((x, i) => box.append(el('div', { class: 'x-item' + (X.edit === i ? ' on' : '') },
    el('div', { class: 'grow' },
      el('div', {}, el('b', {}, x.name), ' · ', levelLabel(x.level)),
      el('div', { class: 'small muted' }, `Schlüssel: ${(x.keys || []).join(', ') || '–'} · Platzhalter: ${x.placeholder || '(leer)'}`)),
    el('button', { type: 'button', class: 'secondary mini', onclick: () => editExtra(i) }, 'Bearbeiten'),
    el('button', { type: 'button', class: 'tb tb-del', title: 'Zusatzfeld löschen', 'aria-label': 'Zusatzfeld löschen', onclick: () => {
      commit((d) => { d.extraFields.splice(i, 1); if (!d.extraFields.length) delete d.extraFields; });
      X.edit = null;
      renderExtraList();
      editExtra(null);
    } }, '🗑'))));
}
function renderKeys() {
  const lv = X.levels.find((l) => l.path === (X.combo.value || {}).value);
  const box = $('x-keys');
  box.innerHTML = '';
  if (!lv) { box.append(el('span', { class: 'small muted' }, 'Erst eine Ebene wählen.')); return; }
  const q = $('x-keys-filter').value.trim().toLowerCase();
  const fields = lv.fields.filter((f) => !q || f.toLowerCase().includes(q) || X.keys.has(f));
  if (!fields.length) box.append(el('span', { class: 'small muted' }, 'Kein Feld gefunden.'));
  for (const f of fields) box.append(el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: X.keys.has(f), onchange: (ev) => { if (ev.target.checked) X.keys.add(f); else X.keys.delete(f); } }), el('span', {}, f)));
}
function setLevel(path, keys) {
  const lv = X.levels.find((l) => l.path === path);
  X.combo.setValue(lv ? { value: lv.path, label: levelLabel(lv.path) } : null);
  X.keys = new Set(keys || (lv && lv.path !== 'data' ? suggestKeys(lv.fields) : []));
  $('x-keys-filter').value = '';
  renderKeys();
}
function editExtra(i) {
  X.edit = i;
  const x = i === null ? null : S.design.extraFields[i];
  $('x-title').textContent = x ? `Zusatzfeld ${x.name} bearbeiten` : 'Neues Zusatzfeld';
  $('x-name').value = x ? x.name : '';
  $('x-ph').value = x ? x.placeholder || '' : '';
  $('x-msg').innerHTML = '';
  // Vorschlag: Ebene des gewählten Elements (Tabellenzeile) oder Kopf
  let lvPath = x ? x.level : 'data';
  if (!x && S.sel && S.newR) {
    const scopes = (S.newR.registry.get(S.sel) || {}).scopes || [];
    const top = scopes[scopes.length - 1];
    if (top && top.path) lvPath = top.path.endsWith('[]') ? top.path : top.path + '[]';
  }
  setLevel(lvPath, x ? x.keys : null);
  renderExtraList();
}
function openExtra() {
  if (!S.design) return msg('warn', 'Zusatzfelder gibt es nur im Design.');
  X.levels = extraLevels();
  if (!X.combo) {
    X.combo = createCombobox($('x-level'), { placeholder: 'Ebene suchen …', items: [], onSelect: (it) => setLevel(it.value, null) });
  }
  X.combo.setItems(X.levels.map((l) => ({ value: l.path, label: levelLabel(l.path), sub: `${l.fields.length} Felder` })));
  editExtra(null);
  $('extra-dlg').showModal();
  $('x-name').focus();
}
$('extra-open').addEventListener('click', openExtra);
$('x-keys-filter').addEventListener('input', renderKeys);
$('x-new').addEventListener('click', () => editExtra(null));
$('x-save').addEventListener('click', () => {
  const lv = X.combo.value;
  const x = { name: $('x-name').value.trim(), level: lv ? lv.value : '', keys: [...X.keys], placeholder: $('x-ph').value };
  if (!x.level) { $('x-msg').innerHTML = '<div class="msg error small">Ebene wählen.</div>'; return; }
  const lvl = X.levels.find((l) => l.path === x.level);
  if (lvl) x.keys = lvl.fields.filter((f) => X.keys.has(f)); // Reihenfolge wie im XML
  const others = ((S.design.extraFields) || []).filter((_, i) => i !== X.edit);
  const err = checkExtra(x, { shape: S.shape, others });
  if (err) { $('x-msg').innerHTML = ''; $('x-msg').append(el('div', { class: 'msg error small' }, err)); return; }
  if (!x.placeholder) delete x.placeholder;
  const at = X.edit;
  commit((d) => {
    d.extraFields = d.extraFields || [];
    if (at === null) d.extraFields.push(x);
    else d.extraFields[at] = x;
  });
  $('x-msg').innerHTML = '';
  $('x-msg').append(el('div', { class: 'msg ok small' }, `${x.name} übernommen. Steht in der Feldliste unter ${levelLabel(x.level)} und lässt sich wie jedes Feld ziehen oder binden.`));
  X.edit = S.design.extraFields.findIndex((y) => y.name === x.name && y.level === x.level);
  renderExtraList();
});

// ---------- Daten-Tab ----------
function showData() {
  if (!S.xmlDoc) return;
  if (prefs.dview === 'xml') {
    const xml = serializeXml(S.xmlDoc);
    $('xml-info').textContent = `IFS-XML, ${Math.round(xml.length / 1024)} KB`;
    $('xml').textContent = pretty(S.xmlDoc.documentElement).slice(0, 400000);
  } else {
    const t = JSON.stringify(S.dataJson, null, 1);
    $('xml-info').textContent = `Daten-JSON (so arbeitet das Design), ${Math.round(t.length / 1024)} KB`;
    $('xml').textContent = t.slice(0, 400000);
  }
}

function pretty(node, depth = 0, out = []) {
  const pad = '  '.repeat(depth);
  const kids = Array.from(node.children);
  const name = node.localName;
  if (!kids.length) {
    const t = node.textContent;
    out.push(t ? `${pad}<${name}>${t}</${name}>` : `${pad}<${name}/>`);
  } else {
    out.push(`${pad}<${name}>`);
    for (const k of kids) pretty(k, depth + 1, out);
    out.push(`${pad}</${name}>`);
  }
  return depth === 0 ? out.join('\n') : out;
}

// ---------- Design-Tab ----------
async function refreshDesignTab() {
  const v = $('ds-valid');
  const info = $('ds-import-info');
  const list = $('ds-list');
  list.innerHTML = '';
  if (!S.job) return;
  if (!S.design) {
    v.textContent = 'Kein Design.';
    v.className = 'small muted';
  } else {
    const errs = validateDesign(S.design);
    v.className = 'small ' + (errs.length ? 'err-text' : 'ok-text');
    v.textContent = errs.length ? `${errs.length} Fehler: ` + errs.slice(0, 5).map((e) => `${e.path || '(Wurzel)'}: ${e.message}`).join(' · ') : `Gültig (${Math.round(JSON.stringify(S.design).length / 1024)} KB, ${S.index.size} Elemente).`;
  }
  if (S.importInfo) {
    const { stats, warnings } = S.importInfo;
    info.innerHTML = '';
    info.append(`${stats.elements} Elemente, ${stats.converted}/${stats.expressions} Ausdrücke umgesetzt.`);
    if (warnings.length) info.append(el('ul', { class: 'note-list' }, ...warnings.slice(0, 50).map((w) => el('li', {}, `${w.id || ''} ${w.where}: ${w.xpath || ''} → ${w.error}`))));
  } else info.textContent = S.rdlDoc ? 'Design stammt aus einer Arbeitskopie oder Datei.' : 'Kein .rdl-Layout.';
  const items = await dstore.list(S.job.reportId).catch(() => []);
  if (!items.length) list.append(el('div', { class: 'small muted' }, 'Noch keine gespeicherten Designs für diesen Report.'));
  for (const it of items) {
    const del = el('button', { class: 'ghost', title: 'Löschen' }, 'Löschen');
    del.addEventListener('click', async () => {
      if (del.dataset.armed !== '1') {
        del.dataset.armed = '1';
        del.textContent = 'Wirklich löschen?';
        del.className = 'danger';
        return;
      }
      await dstore.remove(S.job.reportId, it.name);
      refreshDesignTab();
    });
    list.append(el('div', { class: 'ds-item' },
      el('span', { class: 'grow' }, el('strong', {}, it.name), el('span', { class: 'muted' }, ` · ${new Date(it.savedAt).toLocaleString()}`)),
      el('button', {
        class: 'secondary',
        onclick: async () => {
          const d = await dstore.load(S.job.reportId, it.name);
          if (!d) return;
          $('ds-name').value = it.name;
          commit(() => d, { select: null });
          S.designNote = `Design „${it.name}“ geladen.`;
          render();
        }
      }, 'Laden'),
      del));
  }
}

$('ds-save').addEventListener('click', async () => {
  if (!S.design) return;
  const name = $('ds-name').value.trim();
  if (!name) {
    $('ds-name').focus();
    return;
  }
  await dstore.save(S.job.reportId, name, S.design);
  refreshDesignTab();
});
$('ds-export').addEventListener('click', () => {
  if (!S.design) return;
  download(`${S.job.reportId}.design.json`, JSON.stringify(S.design, null, 2), 'application/json');
});
$('ds-import').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  ev.target.value = '';
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    const errs = validateDesign(d);
    if (errs.length) throw new Error(`Kein gültiges Design (${errs.length} Fehler), z. B. ${errs[0].path}: ${errs[0].message}`);
    commit(() => d, { select: null });
  } catch (e) {
    msg('error', 'Import fehlgeschlagen: ' + e.message);
  }
});
$('ds-reimport').addEventListener('click', () => {
  if (!S.rdlDoc) return msg('warn', 'Kein .rdl-Layout geladen.');
  commit(() => importFromRdl(), { select: null });
});
$('ds-blank').addEventListener('click', () => {
  if (!S.job) return;
  S.importInfo = null;
  if (!S.design) {
    S.design = blankDesign();
    S.undo = [];
    scheduleWorkSave();
    render();
  } else commit(() => blankDesign(), { select: null });
});

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------- Export für den Flow-Connector ----------
async function buildExport() {
  if (!S.design || !S.dataJson) return null;
  const images = new Map();
  const names = new Set();
  for (const n of $('paper').querySelectorAll('.rd-graphic[data-img-candidates]')) for (const x of JSON.parse(n.dataset.imgCandidates || '[]')) names.add(x);
  for (const name of names) {
    const got = await imageBlob(name);
    if (!got) continue;
    const ext = (/\.(\w+)$/.exec(name) || [])[1] || '';
    const mime = { gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff' }[ext.toLowerCase()];
    const blob = /^image\//.test(got.blob.type) || !mime ? got.blob : new Blob([got.blob], { type: mime });
    images.set(name.toLowerCase(), await blobToDataUrl(blob));
  }
  const r = exportConnect(S.design, S.dataJson, { locale: prefs.locale || 'en-US', lang: S.lang || (S.job && S.job.langCode) || 'en', pageType: prefs.page, images, title: S.job.reportTitle || S.job.reportId });
  r.flow = flowScriptCall(r, { fileName: `${S.job.reportId}.pdf` });
  r.full = withInlineCss(r.html, r.css);
  return r;
}
let lastExport = null;
async function refreshHtml() {
  if (!S.design) {
    lastExport = null;
    $('hx-info').textContent = 'Kein Design.';
    showExport();
    return;
  }
  const r = await buildExport();
  lastExport = r;
  if (!r) return;
  const o = r.options;
  $('hx-info').textContent = [`${Math.round(r.html.length / 1024)} KB HTML`, `Seite ${o.layout.pageSize}${o.layout.pageSize === 'Manual' ? ` ${o.layout.pageWidth}×${o.layout.pageHeight} pt` : ''} ${o.layout.pageOrientation}`, `Ränder ${o.margin.marginTop}/${o.margin.marginRight}/${o.margin.marginBottom}/${o.margin.marginLeft} pt`, ...r.warnings].join(' · ');
  const lint = $('hx-lint');
  lint.className = 'small ' + (r.lint.length ? 'err-text' : 'ok-text');
  lint.textContent = r.lint.length ? 'Nicht CSS-2-konform: ' + r.lint.join(', ') : 'CSS-2-Prüfung bestanden (keine Flexbox, kein position/calc, kein <style>, keine Skripte).';
  showExport();
}
function showExport() {
  const r = lastExport;
  const frame = $('export-frame');
  const code = $('hx-code');
  if (!r) {
    frame.removeAttribute('srcdoc');
    code.textContent = '';
    return;
  }
  // Vorschau in Seitenbreite (Inhalt = Seite minus Ränder, die setzt der Connector)
  const o = r.options;
  const wPt = o.layout.pageSize === 'Manual' ? o.layout.pageWidth : { A3: 842, A4: 595, A5: 420, B4: 709, B5: 499 }[o.layout.pageSize] || 595;
  const pageW = o.layout.pageOrientation === 'landscape' && o.layout.pageSize !== 'Manual' ? Math.round(wPt * 1.414) : wPt;
  frame.style.width = Math.round(pageW / 0.75) + 'px';
  frame.style.height = Math.round((pageW * 1.414) / 0.75) + 'px';
  frame.style.zoom = prefs.zoom / 100;
  const m = o.margin;
  frame.srcdoc = r.full.replace('</style>', `body { padding: ${m.marginTop}pt ${m.marginRight}pt ${m.marginBottom}pt ${m.marginLeft}pt; }\n</style>`);
  const t = prefs.hx === 'css' ? r.css : prefs.hx === 'flow' ? r.flow : r.html;
  code.textContent = t.length > 300000 ? t.slice(0, 300000) + '\n… (gekürzt, vollständig über Kopieren/Herunterladen)' : t;
}
$('hx-open').addEventListener('click', async () => {
  const r = lastExport || (await buildExport());
  if (!r) return;
  const url = URL.createObjectURL(new Blob([r.full], { type: 'text/html' }));
  const a = el('a', { href: url, target: '_blank', rel: 'noopener' });
  document.body.append(a);
  a.click();
  a.remove();
});
$('hx-copy').addEventListener('click', async () => {
  const r = lastExport || (await buildExport());
  if (!r) return;
  const t = prefs.hx === 'css' ? r.css : prefs.hx === 'flow' ? r.flow : r.html;
  try {
    await navigator.clipboard.writeText(t);
    $('hx-info').textContent = `${prefs.hx === 'css' ? 'CSS' : prefs.hx === 'flow' ? 'FlowScript' : 'HTML'} in die Zwischenablage kopiert.`;
  } catch (e) {
    msg('error', 'Kopieren nicht möglich: ' + e.message);
  }
});
$('hx-download').addEventListener('click', async () => {
  const r = lastExport || (await buildExport());
  if (!r) return;
  download(`${S.job.reportId}.html`, r.html, 'text/html');
  download(`${S.job.reportId}.css`, r.css, 'text/css');
});

// ---------- Mit echten Daten füllen ----------
// Bestellen (Parameter aus dem $metadata der Report-Projection) oder vorhandenen ResultKey laden.
// Gedruckt wird nur auf NO_PRINTOUT, und nie mit einem externen Layout (siehe printLayoutFor).
const F = { mode: 'order', meta: null, projection: null, metaFor: null, running: false };
document.querySelectorAll('[data-fill]').forEach((b) => b.addEventListener('click', () => setFillMode(b.dataset.fill)));
function setFillMode(m) {
  F.mode = m;
  document.querySelectorAll('[data-fill]').forEach((b) => b.classList.toggle('on', b.dataset.fill === m));
  document.querySelectorAll('[data-fill-body]').forEach((b) => (b.hidden = b.dataset.fillBody !== m));
  $('run-order').hidden = m !== 'order';
  $('run-archive').hidden = m !== 'rk';
  fillMsg();
}
function fillMsg(kind, text) {
  const box = $('run-msg');
  box.innerHTML = '';
  if (text) box.appendChild(el('div', { class: 'msg ' + kind }, text));
}
$('fill-real').addEventListener('click', openFill);
$('fill-cancel').addEventListener('click', () => !F.running && $('fill-dlg').close());
$('fill-dlg').addEventListener('cancel', (e) => F.running && e.preventDefault());

async function openFill() {
  if (!S.job || !S.job.baseUrl) return;
  $('run-steps').innerHTML = '';
  fillMsg();
  const pl = printLayoutFor(S.job);
  $('opt-pdf').disabled = !pl;
  if (!pl) $('opt-pdf').checked = false;
  $('fill-print-layout').textContent = pl
    ? `Druck mit Layout ${pl}${pl !== S.job.layoutName ? ' (Vorlage; das gewählte Layout selbst wird nicht gedruckt)' : ''}.`
    : 'Kein .rdl-Layout zum Drucken: es gibt nur das Daten-XML, ohne Beschriftungen und ohne IFS-PDF.';
  if (S.job.resultKey) $('opt-rk').value = S.job.resultKey;
  setFillMode(F.mode);
  $('fill-dlg').showModal();
  if (F.metaFor !== S.job.baseUrl + '|' + S.job.reportId) await loadParams();
}

async function loadParams(projectionOverride) {
  const box = $('params-box');
  box.innerHTML = '<div class="small muted"><span class="spinner"></span> Parameter werden gelesen …</div>';
  const projection = (projectionOverride || reportIdToProjection(S.job.reportId)).replace(/\.svc$/i, '');
  $('p-projection').value = projection;
  F.projection = projection;
  F.metaFor = S.job.baseUrl + '|' + S.job.reportId;
  try {
    F.meta = await apiFor(S.job).getOrderMetadata(projection);
    renderParams(F.meta.params);
  } catch (e) {
    F.meta = null;
    box.innerHTML = '';
    fillMsg('error', `${e.message} – Bestellen geht so nicht; „Vorhandener ResultKey“ schon.`);
  }
}
$('p-reload').addEventListener('click', () => S.job && loadParams($('p-projection').value.trim()));

function renderParams(params) {
  const box = $('params-box');
  box.innerHTML = '';
  $('fill-req-hint').hidden = !params.some((p) => !p.nullable);
  if (!params.length) {
    box.appendChild(el('div', { class: 'small muted' }, 'Dieser Report hat keine Parameter.'));
    return;
  }
  // Pflichtfelder zuerst
  for (const p of [...params].sort((a, b) => Number(a.nullable) - Number(b.nullable))) {
    const lab = el('label', { htmlFor: 'param-' + p.name }, p.label);
    if (!p.nullable) lab.append(el('span', { class: 'req', title: 'Pflichtfeld' }, '*'));
    lab.append(' ', el('code', { class: 'muted', style: 'font-weight:400' }, p.name));
    let input;
    if (p.enumMembers) {
      input = el('select', {}, el('option', { value: '' }, ''), ...p.enumMembers.map((m) => el('option', { value: m }, m)));
    } else {
      input = el('input', { type: /Edm\.(Decimal|Int|Double)/.test(p.type) ? 'number' : /Edm\.Date$/.test(p.type) ? 'date' : 'text' });
      if (p.maxLength) input.maxLength = p.maxLength;
    }
    input.id = 'param-' + p.name;
    input.dataset.param = p.name;
    if (!p.nullable) input.dataset.required = '1';
    input.addEventListener('input', () => input.closest('.field').classList.remove('missing'));
    box.appendChild(el('div', { class: 'field' }, lab, input));
  }
  restoreParamValues();
}
function paramValues() {
  const v = {};
  for (const x of document.querySelectorAll('[data-param]')) if (x.value !== '') v[x.dataset.param] = x.value;
  return v;
}
const paramKey = () => 'rd.params.' + S.job.reportId;
async function rememberParamValues() {
  await chrome.storage.local.set({ [paramKey()]: paramValues() });
}
async function restoreParamValues() {
  const k = paramKey();
  const { [k]: v = {} } = await chrome.storage.local.get(k);
  for (const x of document.querySelectorAll('[data-param]')) if (v[x.dataset.param] !== undefined) x.value = v[x.dataset.param];
}

$('rk-latest').addEventListener('click', async () => {
  try {
    const a = await apiFor(S.job).latestArchiveForReport(S.job.reportId);
    if (!a) return fillMsg('warn', 'Kein Archiv-Eintrag für diesen Report.');
    $('opt-rk').value = a.ResultKey;
    fillMsg();
  } catch (e) {
    fillMsg('error', e.message);
  }
});

function stepper() {
  const ul = $('run-steps');
  ul.innerHTML = '';
  let cur = null;
  return {
    step(text) {
      if (cur) cur.className = 'done';
      cur = el('li', { class: 'run' }, text);
      ul.appendChild(cur);
    },
    finish(ok) {
      if (cur) cur.className = ok ? 'done' : 'fail';
      cur = null;
    }
  };
}
function setFillRunning(on) {
  F.running = on;
  for (const id of ['run-order', 'run-archive', 'fill-cancel', 'rk-latest', 'p-reload']) $(id).disabled = on;
  document.querySelectorAll('[data-fill]').forEach((b) => (b.disabled = on));
}

async function fillFromResult(resultKey, s) {
  const api = apiFor(S.job);
  const data = await fetchReportData(api, {
    resultKey,
    printLayout: printLayoutFor(S.job),
    langCode: S.job.langCode || 'en',
    numberFormatting: prefs.locale || S.job.numberFormatting || 'en-US',
    withPdf: $('opt-pdf').checked,
    onStep: (t) => s.step(t)
  });
  s.step('Vorschau füllen');
  const job = { ...S.job, ...data, printJobId: data.printJobId || null, numberFormatting: prefs.locale || S.job.numberFormatting || 'en-US', createdAt: new Date().toISOString() };
  s.finish(true);
  if (prefs.data === 'sample') {
    prefs.data = 'ifs';
    savePrefs();
    document.querySelectorAll('[data-data]').forEach((b) => b.classList.toggle('on', b.dataset.data === 'ifs'));
    syncOptDot();
  }
  F.running = false;
  $('fill-dlg').close();
  await saveJob(job); // der Designer lädt sich über onJobChange neu
}

$('run-order').addEventListener('click', async () => {
  if (!F.meta) return fillMsg('error', 'Parameter konnten nicht gelesen werden; Bestellen ist so nicht möglich.');
  const missing = Array.from(document.querySelectorAll('[data-param][data-required]')).filter((x) => x.value === '');
  missing.forEach((x) => x.closest('.field').classList.add('missing'));
  if (missing.length) return fillMsg('error', 'Bitte die Pflichtfelder ausfüllen: ' + missing.map((x) => x.dataset.param).join(', '));
  const s = stepper();
  setFillRunning(true);
  fillMsg();
  try {
    await rememberParamValues();
    const inst = (await store.listInstances()).find((i) => i.baseUrl === S.job.baseUrl) || {};
    const api = apiFor(S.job);
    const { resultKey } = await api.orderReport({
      projection: F.projection,
      meta: F.meta,
      reportId: S.job.reportId,
      company: inst.company,
      langCode: S.job.langCode || 'en',
      values: paramValues(),
      onStep: (t) => s.step(t)
    });
    s.step(`Auf Archiv-Eintrag ${resultKey} warten`);
    await api.waitForArchive(resultKey);
    $('opt-rk').value = resultKey;
    await fillFromResult(resultKey, s);
  } catch (e) {
    s.finish(false);
    fillMsg('error', e.message);
  } finally {
    setFillRunning(false);
  }
});

$('run-archive').addEventListener('click', async () => {
  const rk = Number($('opt-rk').value);
  if (!rk) return fillMsg('error', 'Bitte einen ResultKey eingeben.');
  const s = stepper();
  setFillRunning(true);
  fillMsg();
  try {
    s.step(`Archiv-Eintrag ${rk} prüfen`);
    await apiFor(S.job).waitForArchive(rk);
    await fillFromResult(rk, s);
  } catch (e) {
    s.finish(false);
    fillMsg('error', e.message);
  } finally {
    setFillRunning(false);
  }
});

// ---------- Novacura Flow: veröffentlichen, als externes Layout kopieren, aus Flow laden ----------
// Anmeldung und Package kommen von der Flow-Seite (Karte 1): Token in chrome.storage.session, Package in rd.flowPrefs.
const FLOW_TOKEN_KEY = 'rd.flowToken';
const FLOW_PREFS_KEY = 'rd.flowPrefs';
const flowPrefs = async () => (await chrome.storage.local.get(FLOW_PREFS_KEY))[FLOW_PREFS_KEY] || {};
const saveFlowPrefs = async (p) => chrome.storage.local.set({ [FLOW_PREFS_KEY]: { ...(await flowPrefs()), ...p } });
const flowClient = createFlowClient({
  getToken: async () => {
    const { [FLOW_TOKEN_KEY]: t } = await chrome.storage.session.get(FLOW_TOKEN_KEY);
    return t && t.token && Date.now() < t.expiresAt ? t.token : null;
  },
  onWrite: (m, p) => console.info('[RD] Flow', m, p)
});
const FL = { mode: 'pub', orgId: null, packageId: null, fromList: [] };

function flMsg(boxId, kind, text) {
  const box = $(boxId);
  box.innerHTML = '';
  if (text) box.appendChild(el('div', { class: 'msg ' + kind }, text));
}
async function flBusy(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = label + ' …';
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}
document.querySelectorAll('[data-fl]').forEach((b) => b.addEventListener('click', () => setFlowMode(b.dataset.fl)));
function setFlowMode(m) {
  FL.mode = m;
  document.querySelectorAll('[data-fl]').forEach((b) => b.classList.toggle('on', b.dataset.fl === m));
  document.querySelectorAll('[data-fl-body]').forEach((b) => (b.hidden = b.dataset.flBody !== m));
}

/** Prüft Flow-Token und Package; zeigt den Stand oben im Dialog. */
async function flowReady() {
  const box = $('flow-conn');
  box.innerHTML = '';
  const flowPage = el('a', { href: chrome.runtime.getURL('src/flow/flow.html'), target: '_blank' }, 'Flow-Seite');
  const { [FLOW_TOKEN_KEY]: t } = await chrome.storage.session.get(FLOW_TOKEN_KEY);
  const p = await flowPrefs();
  FL.orgId = p.orgId || (t && t.orgId) || null;
  FL.packageId = p.packageId || null;
  if (!t || !t.token || Date.now() >= t.expiresAt) {
    box.append(el('div', { class: 'msg warn' }, 'Nicht mit Flow verbunden. Auf der ', flowPage, ' verbinden (Karte 1) und ein Package wählen, dann hier erneut öffnen.'));
    return false;
  }
  if (!FL.orgId || !FL.packageId) {
    box.append(el('div', { class: 'msg warn' }, 'Kein Package gewählt. Auf der ', flowPage, ' ein Package wählen.'));
    return false;
  }
  box.append('Package: ');
  const name = el('b', {}, '…');
  box.append(name, ' (ändern auf der ', flowPage, ')');
  flowClient.packages(FL.orgId).then((list) => { const x = list.find((k) => k.id === FL.packageId); name.textContent = x ? x.name : FL.packageId; }).catch(() => { name.textContent = FL.packageId; });
  return true;
}
const needFlow = () => {
  if (!FL.orgId || !FL.packageId) throw new Error('Erst auf der Flow-Seite mit Flow verbinden und ein Package wählen.');
};

$('flow-open').addEventListener('click', async () => {
  if (!S.job) return;
  for (const id of ['pub-msg', 'pub-copy-msg', 'pub-from-msg']) flMsg(id);
  $('pub-pre').hidden = true;
  const p = await flowPrefs();
  const job = S.job;
  $('pub-layout').value = (p.gatewayLayouts || {})[job.reportId] ?? (job.layoutExternal ? job.layoutName : '');
  const pg = (p.paging || {})[job.reportId] || { mode: 'flow' };
  $('pub-paging').value = pg.mode === 'off' ? 'off' : 'flow';
  $('pub-rows1').value = pg.first || '';
  $('pub-rows2').value = pg.next || '';
  if (!$('pub-copy-name').dataset.for || $('pub-copy-name').dataset.for !== job.reportId) {
    $('pub-copy-name').value = String(job.sourceLayout || job.layoutName || job.reportId).replace(/\.[^.]+$/, '') + 'Flow.irg';
    $('pub-copy-name').dataset.for = job.reportId;
  }
  setFlowMode(FL.mode);
  $('flow-dlg').showModal();
  await flowReady();
});

function pagingFromForm() {
  return { mode: $('pub-paging').value, first: Number($('pub-rows1').value) || null, next: Number($('pub-rows2').value) || null };
}
/** Eintrag für RdReports aus dem Design, das gerade im Designer offen ist. */
async function currentFlowEntry(layoutName = $('pub-layout').value.trim()) {
  if (!S.design) throw new Error('Kein Design offen.');
  if (!S.shape) throw new Error('Schema (.xsd) des Reports fehlt; ohne Schema lässt sich kein FlowScript erzeugen.');
  const paging = pagingFromForm();
  const p = await flowPrefs();
  await saveFlowPrefs({ gatewayLayouts: { ...(p.gatewayLayouts || {}), [S.job.reportId]: layoutName }, paging: { ...(p.paging || {}), [S.job.reportId]: paging } });
  return { reportId: S.job.reportId, layoutName, paging, name: `Designer ${S.job.layoutName || ''}`.trim(), design: JSON.parse(JSON.stringify(S.design)), shape: S.shape, savedAt: new Date().toISOString() };
}

$('pub-code').addEventListener('click', (e) => flBusy(e.currentTarget, async () => {
  flMsg('pub-msg');
  try {
    const built = await buildReportsCode({ entry: await currentFlowEntry() });
    $('pub-pre').hidden = false;
    $('pub-pre').textContent = built.code.replace(/\/\*rd:[^*]*\*\//g, '/*rd:…*/');
    flMsg('pub-msg', built.warnings.length ? 'warn' : 'ok', `${Math.round(built.code.length / 1024)} KB FlowScript erzeugt. ${built.paging}` + (built.warnings.length ? ' Hinweise: ' + built.warnings.join(' · ') : ''));
  } catch (err) {
    flMsg('pub-msg', 'error', err.message);
  }
}));

$('pub-go').addEventListener('click', (e) => flBusy(e.currentTarget, async () => {
  flMsg('pub-msg');
  try {
    needFlow();
    const r = await publishReport({ flow: flowClient, orgId: FL.orgId, packageId: FL.packageId, entry: await currentFlowEntry() });
    flMsg('pub-msg', 'ok', `Modul RdReports ${r.created ? 'angelegt' : 'aktualisiert'} und committet. ${r.paging} Enthaltene Reports: ${r.reports.join(', ')}.` + (r.warnings.length ? ' Hinweise: ' + r.warnings.join(' · ') : ''));
  } catch (err) {
    flMsg('pub-msg', 'error', err.message);
  }
}));

// Als externes Layout kopieren: neues leeres IFS-Layout (ExternalReport), Design übernehmen, sofort veröffentlichen
$('pub-copy').addEventListener('click', (e) => flBusy(e.currentTarget, async () => {
  flMsg('pub-copy-msg');
  const job = S.job;
  const name = $('pub-copy-name').value.trim();
  let created = null;
  try {
    needFlow();
    if (!name) throw new Error('Namen für das neue Layout eingeben, z. B. „…Flow.irg“.');
    if (!S.design) throw new Error('Kein Design offen.');
    const design = JSON.parse(JSON.stringify(S.design));
    const api = apiFor(job);
    created = await api.createExternalLayout({ reportId: job.reportId, layoutName: name, layoutTitle: $('pub-copy-title').value.trim(), onStep: (t) => flMsg('pub-copy-msg', 'info', t + ' …') });
    const layoutName = created.LayoutName;
    await dstore.setWork(job.reportId, layoutName, design);
    const taken = new Set((await dstore.list(job.reportId)).map((d) => d.name));
    let dname = `Extern: ${layoutName}`;
    for (let i = 2; taken.has(dname); i++) dname = `Extern: ${layoutName} (${i})`;
    await dstore.save(job.reportId, dname, design);
    flMsg('pub-copy-msg', 'info', 'In Flow veröffentlichen …');
    const entry = { ...(await currentFlowEntry(layoutName)), name: dname, design };
    const r = await publishReport({ flow: flowClient, orgId: FL.orgId, packageId: FL.packageId, entry });
    $('pub-layout').value = layoutName;
    flMsg('pub-copy-msg', 'ok', `Layout „${layoutName}“ in IFS angelegt (External Reports Gateway, leer), Design als „${dname}“ gespeichert und in Flow veröffentlicht (RdReports ${r.created ? 'angelegt' : 'aktualisiert'}). Der Designer arbeitet jetzt am neuen Layout.` + (/\.irg$/i.test(layoutName) ? '' : ' Hinweis: Laut IFS-Doku sollen externe Layouts auf .irg enden.') + (r.warnings.length ? ' Hinweise: ' + r.warnings.join(' · ') : ''));
    // Weiter am neuen Layout arbeiten; Vorlage bleibt das .rdl (gedruckt wird nie das externe Layout)
    await saveJob({ ...job, layoutName, layoutTitle: created.LayoutTitle || null, layoutType: created.LayoutType || 'ExternalReport', layoutExternal: true, sourceLayout: job.sourceLayout || (/\.rdl$/i.test(job.layoutName || '') && !job.layoutExternal ? job.layoutName : null) });
  } catch (err) {
    flMsg('pub-copy-msg', 'error', (created ? `Layout „${created.LayoutName}“ ist in IFS angelegt, aber: ` : '') + err.message + (created ? ' Unter „Veröffentlichen“ (Gateway-Layout = neuer Name) erneut versuchen.' : ''));
  }
}));

// Aus Flow laden: veröffentlichte Designs zurückholen
const entryLabel = (x) => `${x.reportId} – ${x.layoutName || 'alle externen Layouts'}${x.savedAt ? ' (' + new Date(x.savedAt).toLocaleString('de-DE') + ')' : ''}`;
$('pub-from-list').addEventListener('click', (e) => flBusy(e.currentTarget, async () => {
  flMsg('pub-from-msg');
  try {
    needFlow();
    FL.fromList = await listFlowDesigns({ flow: flowClient, orgId: FL.orgId, packageId: FL.packageId });
    const mine = FL.fromList.filter((x) => x.reportId === S.job.reportId);
    const others = FL.fromList.filter((x) => !mine.includes(x));
    const sel = $('pub-from');
    sel.innerHTML = '';
    for (const x of [...mine, ...others]) sel.append(new Option(entryLabel(x), String(FL.fromList.indexOf(x))));
    if (!sel.options.length) sel.append(new Option('– keine Designs im Modul RdReports –', ''));
    flMsg('pub-from-msg', FL.fromList.length ? 'ok' : 'info', FL.fromList.length ? `${FL.fromList.length} veröffentlichte(s) Design(s) gefunden.` : 'Im gewählten Package gibt es noch keine veröffentlichten Designs.');
  } catch (err) {
    flMsg('pub-from-msg', 'error', err.message);
  }
}));
$('pub-from-load').addEventListener('click', (e) => flBusy(e.currentTarget, async () => {
  flMsg('pub-from-msg');
  try {
    const entry = FL.fromList[Number($('pub-from').value)];
    if (!entry || $('pub-from').value === '') throw new Error('Erst „Liste aus Flow holen“ und ein Design wählen.');
    const taken = new Set((await dstore.list(entry.reportId)).map((d) => d.name));
    const base = `Flow: ${entry.layoutName || entry.reportId} (${new Date(entry.savedAt || Date.now()).toLocaleDateString('de-DE')})`;
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base} (${i})`;
    await dstore.save(entry.reportId, name, entry.design);
    const p = await flowPrefs();
    if (entry.layoutName) await saveFlowPrefs({ gatewayLayouts: { ...(p.gatewayLayouts || {}), [entry.reportId]: entry.layoutName } });
    if (entry.paging) await saveFlowPrefs({ paging: { ...((await flowPrefs()).paging || {}), [entry.reportId]: entry.paging } });
    if (entry.reportId === S.job.reportId) {
      commit(() => JSON.parse(JSON.stringify(entry.design)), { select: null });
      flMsg('pub-from-msg', 'ok', `In den Editor geladen und als „${name}“ gespeichert. Rückgängig mit Strg+Z.`);
    } else {
      flMsg('pub-from-msg', 'ok', `Als „${name}“ gespeichert. Es gehört zu ${entry.reportId}: dort im Side Panel den Report wählen und unter „Design“ öffnen.`);
    }
    if (tabShown('design')) refreshDesignTab();
  } catch (err) {
    flMsg('pub-from-msg', 'error', err.message);
  }
}));

// ---------- Start ----------
syncOptDot();
listenForFocus();
onJobChange((job) => loadAll(job));
updateEditBar();
loadJob().then((job) => {
  if (!job) {
    msg('info', 'Noch kein Report gewählt. Im Side Panel Umgebung, Report und Layout wählen und „Designer öffnen“.');
    return;
  }
  return loadAll(job);
}).catch((e) => msg('error', e.message));

// Für Tests und Fehlersuche (nur lesend gedacht)
globalThis.__rd = { S };
