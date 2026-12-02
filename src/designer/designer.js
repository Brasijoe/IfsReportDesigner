// Designer-Tab: Layout (.rdl) als HTML mit Report-Daten, daneben das IFS-PDF, rechts Inspektor.
import { createStore } from '../lib/store.js';
import { createIfsClient } from '../lib/ifs-client.js';
import { createIfsApi } from '../lib/ifs-api.js';
import { parseXml, normalizeReportXml, createEvaluator, serializeXml } from '../lib/xml-utils.js';
import { parseXsd, generateSample, enrichWithSample } from '../lib/xsd-sample.js';
import { createRenderer, describeLayout } from '../lib/rdl-render.js';
import { loadJob, onJobChange, listenForFocus } from '../lib/job.js';

const $ = (id) => document.getElementById(id);
const store = createStore();

const PREF_KEY = 'rd.designerPrefs';
const prefs = { data: 'ifs', cond: 'apply', page: 'first', view: 'both', rows: 3, zoom: 80, locale: null };
try {
  Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}'));
} catch { /* ohne gespeicherte Einstellungen */ }
const savePrefs = () => {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch { /* egal */ }
};

const S = { images: null, imageUrls: new Map(), job: null, rdlDoc: null, rdlText: null, xsdModel: null, xsdError: null, pdfUrl: null, renderer: null, layoutInfo: null };

function msg(kind, text) {
  const d = document.createElement('div');
  d.className = 'msg ' + kind;
  d.textContent = text;
  $('d-msg').appendChild(d);
}
const clearMsg = () => ($('d-msg').innerHTML = '');

function apiFor(job) {
  return createIfsApi(createIfsClient({
    baseUrl: job.baseUrl,
    getToken: () => store.getToken(job.baseUrl),
    clearToken: () => store.clearToken(job.baseUrl)
  }));
}

// ---------- Toolbar ----------
function bindSeg(attr, key) {
  const buttons = document.querySelectorAll(`[data-${attr}]`);
  const sync = () => buttons.forEach((b) => b.classList.toggle('on', b.dataset[attr] === prefs[key]));
  buttons.forEach((b) => b.addEventListener('click', () => {
    prefs[key] = b.dataset[attr];
    sync();
    savePrefs();
    if (key === 'view') applyView();
    else render();
  }));
  sync();
}
bindSeg('data', 'data');
bindSeg('cond', 'cond');
bindSeg('page', 'page');
bindSeg('view', 'view');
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
  savePrefs();
});
function applyView() {
  $('workspace').className = 'workspace view-' + prefs.view;
}
applyView();

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));
function selectTab(tab) {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x.dataset.tab === tab));
  document.querySelectorAll('[data-tab-body]').forEach((x) => (x.hidden = x.dataset.tabBody !== tab));
}

// ---------- Laden ----------
async function loadAll(job) {
  clearMsg();
  S.job = job;
  S.rdlDoc = S.rdlText = S.xsdModel = S.xsdError = null;
  S.layoutInfo = null;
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
  $('d-sub').textContent = [job.layoutName && `Layout ${job.layoutName}`, job.resultKey && `ResultKey ${job.resultKey}`, job.printJobId && `Druckauftrag ${job.printJobId}`, new URL(job.baseUrl).host].filter(Boolean).join(' · ');
  if (!prefs.locale) prefs.locale = job.numberFormatting || 'en-US';
  $('t-locale').value = prefs.locale;
  const src = $('d-source');
  src.textContent = job.xmlKind === 'full' ? 'volles XML (mit Beschriftungen)' : job.xmlKind === 'data' ? 'Daten-XML (ohne Beschriftungen)' : 'ohne IFS-Daten';
  src.className = 'pill ' + (job.xmlKind === 'full' ? 'ok' : 'warn');

  const api = apiFor(job);
  $('html-info').textContent = 'lädt …';
  const tasks = [];
  if (job.layoutName && /\.rdl$/i.test(job.layoutName)) {
    tasks.push(api.getLayout(job.reportId, job.layoutName).then((t) => {
      S.rdlText = t;
      S.rdlDoc = parseXml(t, 'Layout (.rdl)');
      S.layoutInfo = describeLayout(S.rdlDoc);
    }).catch((e) => msg('error', 'Layout nicht geladen: ' + e.message)));
  } else {
    msg('warn', job.layoutName ? `„${job.layoutName}“ ist kein .rdl-Layout; die HTML-Vorschau ist nur für Report-Designer-Layouts möglich.` : 'Kein Layout gewählt.');
  }
  S.images = null;
  for (const u of S.imageUrls.values()) if (u) URL.revokeObjectURL(u);
  S.imageUrls = new Map();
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
  render();
}

// ---------- Rendern ----------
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
    notes.push(`Beispieldaten aus ${reportId}.xsd, ${prefs.rows} Zeile(n) je Liste. Beschriftungen sind aus den Elementnamen gebildet.`);
    return { doc: normalizeReportXml(doc, { reportId, namespace: ns }).doc, notes };
  }
  const { doc, wrapped } = normalizeReportXml(job.xml, { reportId, namespace: ns });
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

function render() {
  const paper = $('paper');
  paper.innerHTML = '';
  $('inspect').innerHTML = '<span class="muted">Ein Element in der Vorschau anklicken: Datenbindung (XPath), Wert, Bedingung und Eigenschaften erscheinen hier.</span>';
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
  showXml(data.doc);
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
  paper.style.zoom = prefs.zoom / 100;
  S.renderer = r;
  $('html-info').textContent = `${Math.round(performance.now() - t0)} ms · ${r.stats.textFields} Textfelder · ${r.stats.repeatedRows} Wiederholzeilen · ${r.stats.hidden} ausgeblendet`;
  if (unknownFns.size) data.notes.push(`Unbekannte IFS-Funktionen (leer dargestellt): ${[...unknownFns].join(', ')}.`);
  renderNotes(data.notes, r);
  renderFields(r);
  loadImages();
}

/** Ersetzt Bild-Platzhalter durch die Bilder aus IFS (Report Logos / Report Images). */
async function loadImages() {
  if (!S.images || !S.images.size || !S.job) return;
  const api = apiFor(S.job);
  const nodes = [...$('paper').querySelectorAll('.rd-graphic[data-img-candidates]')].filter((n) => !n.dataset.imgDb);
  let missing = 0;
  for (const node of nodes) {
    const names = JSON.parse(node.dataset.imgCandidates || '[]');
    const name = names.find((n) => S.images.has(n.toLowerCase()));
    if (!name) {
      missing++;
      node.title = 'In IFS nicht gefunden: ' + names.join(', ');
      continue;
    }
    const k = name.toLowerCase();
    if (!S.imageUrls.has(k)) {
      S.imageUrls.set(k, api.getImage(S.images.get(k)).then((b) => URL.createObjectURL(b)).catch(() => null));
    }
    const url = await S.imageUrls.get(k);
    if (!url || !node.isConnected) continue;
    const img = document.createElement('img');
    img.src = url;
    img.alt = name;
    img.className = 'rd-img';
    node.textContent = '';
    node.classList.add('rd-graphic-loaded');
    node.appendChild(img);
  }
  if (missing) console.info(`[RD] ${missing} Bild(er) in IFS nicht gefunden`);
}

paperClick();
function paperClick() {
  $('paper').addEventListener('click', (e) => {
    const el = e.target.closest('[data-rd-id]');
    if (!el || !S.renderer) return;
    $('paper').querySelectorAll('.rd-selected').forEach((x) => x.classList.remove('rd-selected'));
    el.classList.add('rd-selected');
    showInspector(S.renderer.registry[Number(el.dataset.rdId)]);
    selectTab('inspect');
  });
}

function kv(dl, k, v, cls) {
  if (v === null || v === undefined || v === '') return;
  const dt = document.createElement('dt');
  dt.textContent = k;
  const dd = document.createElement('dd');
  if (cls) dd.className = cls;
  dd.textContent = v;
  dl.append(dt, dd);
}

function showInspector(info) {
  const box = $('inspect');
  box.innerHTML = '';
  box.classList.remove('muted');
  if (!info) return;
  const h = document.createElement('h3');
  h.textContent = '<' + info.tag + '>';
  h.style.fontSize = '13px';
  box.appendChild(h);
  const dl = document.createElement('dl');
  dl.className = 'kv';
  kv(dl, 'Wert', info.value === '' ? '(leer)' : info.value);
  if (info.raw !== undefined && info.raw !== info.value) kv(dl, 'Rohwert', info.raw);
  kv(dl, 'Format', info.format);
  kv(dl, 'Hinweis', info.note);
  box.appendChild(dl);
  if (info.data) {
    const l = document.createElement('div');
    l.className = 'label';
    l.textContent = 'Datenbindung (XPath)';
    const x = document.createElement('div');
    x.className = 'xpath';
    x.textContent = info.data;
    box.append(l, x);
  }
  if (info.condition) {
    const l = document.createElement('div');
    l.className = 'label';
    l.textContent = 'Sichtbar wenn';
    const x = document.createElement('div');
    x.className = 'xpath';
    x.textContent = info.condition;
    box.append(l, x);
  }
  const props = Object.entries(info.props || {});
  if (props.length) {
    const l = document.createElement('div');
    l.className = 'label';
    l.textContent = 'Eigenschaften';
    const pd = document.createElement('dl');
    pd.className = 'kv';
    for (const [k, v] of props) kv(pd, k, v);
    box.append(l, pd);
  }
}

function renderNotes(notes, r) {
  const box = $('notes');
  box.innerHTML = '';
  if (S.layoutInfo) {
    const st = document.createElement('div');
    st.className = 'stat';
    const li = S.layoutInfo;
    for (const t of [`Seite ${li.size}`, `${li.counts.tables} Tabellen`, `${li.counts.textFields} Textfelder`, `${li.counts.conditions} Bedingungen`, `${li.counts.images} Bilder`, `Seitentypen: ${li.pageTypes.join(', ') || '–'}`]) {
      const s = document.createElement('span');
      s.textContent = t;
      st.appendChild(s);
    }
    box.appendChild(st);
  }
  const all = [...notes];
  if (r) for (const w of r.warnings) all.push(w.msg + (w.count > 1 ? ` (${w.count}×)` : ''));
  all.push('Vorschau ohne echten Seitenumbruch: die rote Linie markiert die Seitenhöhe, gestrichelt = Seitenumbruch im Layout. Logos kommen aus IFS (Report Logos/Images); Bilder aus der Datenbank (Media Library) sind Platzhalter.');
  const ul = document.createElement('ul');
  ul.className = 'note-list';
  for (const n of all) {
    const li = document.createElement('li');
    li.textContent = n;
    ul.appendChild(li);
  }
  box.appendChild(ul);
}

function renderFields(r) {
  const box = $('fields');
  const filter = $('fields-filter').value.trim().toLowerCase();
  box.innerHTML = '';
  const seen = new Set();
  r.registry.forEach((info, idx) => {
    if (info.tag !== 'text-field' || !info.data) return;
    const key = info.data + '|' + info.value;
    if (seen.has(key)) return;
    seen.add(key);
    if (filter && !(info.data + ' ' + info.value).toLowerCase().includes(filter)) return;
    const row = document.createElement('div');
    row.className = 'fieldrow';
    const v = document.createElement('span');
    v.className = 'v';
    v.textContent = info.value || '(leer)';
    const x = document.createElement('span');
    x.className = 'x';
    x.textContent = info.data;
    row.append(v, x);
    row.addEventListener('click', () => {
      const el = $('paper').querySelector(`[data-rd-id="${idx}"]`);
      if (el) {
        $('paper').querySelectorAll('.rd-selected').forEach((y) => y.classList.remove('rd-selected'));
        el.classList.add('rd-selected');
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    });
    box.appendChild(row);
  });
}
$('fields-filter').addEventListener('input', () => S.renderer && renderFields(S.renderer));

function showXml(doc) {
  const text = pretty(doc.documentElement);
  $('xml-info').textContent = `${Math.round(serializeXml(doc).length / 1024)} KB`;
  $('xml').textContent = text.slice(0, 400000);
}

/** Eingerückte Darstellung; Blätter in einer Zeile. */
function pretty(el, depth = 0, out = []) {
  const pad = '  '.repeat(depth);
  const kids = Array.from(el.children);
  const name = el.localName;
  if (!kids.length) {
    const t = el.textContent;
    out.push(t ? `${pad}<${name}>${t}</${name}>` : `${pad}<${name}/>`);
  } else {
    out.push(`${pad}<${name}>`);
    for (const k of kids) pretty(k, depth + 1, out);
    out.push(`${pad}</${name}>`);
  }
  return depth === 0 ? out.join('\n') : out;
}

// ---------- Start ----------
listenForFocus();
onJobChange((job) => loadAll(job));
loadJob().then((job) => {
  if (!job) {
    msg('info', 'Noch kein Report gewählt. Im Side Panel verbinden, Report und Layout wählen und Daten holen.');
    return;
  }
  return loadAll(job);
}).catch((e) => msg('error', e.message));
