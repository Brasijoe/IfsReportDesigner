// Side Panel: Verbindung → Report & Layout → Parameter → Daten holen → Designer-Tab.
import { createStore } from '../lib/store.js';
import { discoverRealm, normalizeBaseUrl } from '../lib/ifs-auth.js';
import { createIfsClient } from '../lib/ifs-client.js';
import { createIfsApi, reportIdToProjection } from '../lib/ifs-api.js';
import { createCombobox, autoEnhanceSelects } from '../ui/combobox.js';
autoEnhanceSelects(document.body); // jede Auswahlliste mit Sofort-Filter
import { saveJob, focusOrOpenDesigner } from '../lib/job.js';

const $ = (id) => document.getElementById(id);
const store = createStore();

const state = {
  instance: null,
  api: null,
  report: null,
  layout: null,
  meta: null,
  projection: null
};

// ---------- kleine Helfer ----------
function show(el, on) {
  el.hidden = !on;
}
function message(boxId, kind, text) {
  const box = $(boxId);
  box.innerHTML = '';
  if (!text) return;
  const d = document.createElement('div');
  d.className = 'msg ' + kind;
  d.textContent = text;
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
function enable(cardId, on) {
  $(cardId).classList.toggle('is-disabled', !on);
}
function done(cardId, on) {
  $(cardId).classList.toggle('is-done', !!on);
}
async function ensureHostPermission(origin) {
  const p = globalThis.chrome && chrome.permissions;
  if (!p) return true;
  const origins = [origin + '/*'];
  if (await p.contains({ origins })) return true;
  const ok = await p.request({ origins });
  if (!ok) throw new Error(`Zugriff auf ${origin} wurde nicht erlaubt.`);
  return true;
}

function makeApi(instance) {
  const client = createIfsClient({
    baseUrl: instance.baseUrl,
    getToken: () => store.getToken(instance.baseUrl),
    clearToken: () => store.clearToken(instance.baseUrl)
  });
  return createIfsApi(client);
}

// ---------- 1. Verbindung ----------
async function refreshConnection() {
  const lock = await store.getLockStatus();
  const inst = await store.getActive();
  state.instance = inst;
  show($('lock-setup'), !lock.passwordSet);
  show($('lock-unlock'), lock.passwordSet && !lock.unlocked);
  const ready = lock.unlocked && inst && inst.hasSecret;
  show($('conn-summary'), !!ready);
  show($('conn-form'), lock.unlocked && !ready);
  $('f-cancel').hidden = true;
  const pill = $('conn-pill');
  if (ready) {
    $('conn-name').textContent = inst.name;
    $('conn-detail').textContent = `${inst.baseUrl} · Realm ${inst.realm} · Client ${inst.clientId}${inst.company ? ' · Firma ' + inst.company : ''}`;
    pill.textContent = 'verbunden';
    pill.className = 'pill ok';
    state.api = makeApi(inst);
  } else {
    pill.textContent = lock.passwordSet && !lock.unlocked ? 'gesperrt' : 'nicht verbunden';
    pill.className = 'pill' + (lock.passwordSet && !lock.unlocked ? ' warn' : '');
    state.api = null;
    if (lock.unlocked) fillForm(inst);
  }
  done('card-conn', ready);
  enable('card-report', !!ready);
  if (!ready) {
    enable('card-params', false);
    enable('card-run', false);
  }
}

function fillForm(inst) {
  $('f-url').value = (inst && inst.baseUrl) || '';
  $('f-realm').value = (inst && inst.realm) || '';
  $('f-client').value = (inst && inst.clientId) || '';
  $('f-secret').value = '';
  $('f-secret').placeholder = inst && inst.hasSecret ? 'gespeichert – leer lassen zum Behalten' : '';
  $('f-company').value = (inst && inst.company) || '';
  $('f-lang').value = (inst && inst.langCode) || 'en';
}

$('mp-set').addEventListener('click', () => busy($('mp-set'), async () => {
  const a = $('mp-new').value;
  if (a.length < 8) return message('conn-msg', 'error', 'Bitte mindestens 8 Zeichen.');
  if (a !== $('mp-new2').value) return message('conn-msg', 'error', 'Die beiden Eingaben unterscheiden sich.');
  await store.unlock(a);
  $('mp-new').value = $('mp-new2').value = '';
  message('conn-msg', 'ok', 'Master-Passwort festgelegt. Jetzt die Verbindung eintragen.');
  await refreshConnection();
}));

async function doUnlock() {
  try {
    await store.unlock($('mp').value);
    $('mp').value = '';
    message('conn-msg');
    await refreshConnection();
    if (state.api) loadReportsHint();
  } catch (e) {
    message('conn-msg', 'error', e.message);
  }
}
$('mp-unlock').addEventListener('click', () => busy($('mp-unlock'), doUnlock));
$('mp').addEventListener('keydown', (e) => e.key === 'Enter' && doUnlock());
$('mp-forgot').addEventListener('click', () => show($('mp-reset-box'), true));
$('mp-reset-cancel').addEventListener('click', () => show($('mp-reset-box'), false));
$('mp-reset').addEventListener('click', async () => {
  await store.resetMasterPassword();
  show($('mp-reset-box'), false);
  message('conn-msg', 'info', 'Zurückgesetzt. Neues Master-Passwort festlegen und das Client-Secret neu eingeben.');
  await refreshConnection();
});

$('conn-edit').addEventListener('click', () => {
  fillForm(state.instance);
  show($('conn-summary'), false);
  show($('conn-form'), true);
  $('f-cancel').hidden = false;
});
$('f-cancel').addEventListener('click', () => refreshConnection());
$('conn-lock').addEventListener('click', async () => {
  await store.lock();
  message('conn-msg', 'info', 'Gesperrt.');
  await refreshConnection();
});

$('f-realm-detect').addEventListener('click', () => busy($('f-realm-detect'), async () => {
  try {
    const origin = normalizeBaseUrl($('f-url').value);
    await ensureHostPermission(origin);
    $('f-realm').value = await discoverRealm(origin);
    message('conn-msg', 'ok', `Realm erkannt: ${$('f-realm').value}`);
  } catch (e) {
    message('conn-msg', 'error', e.message);
  }
}));

$('conn-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  busy($('f-save'), async () => {
    try {
      const origin = normalizeBaseUrl($('f-url').value);
      await ensureHostPermission(origin);
      await store.saveInstance({
        baseUrl: origin,
        realm: $('f-realm').value,
        clientId: $('f-client').value,
        clientSecret: $('f-secret').value,
        company: $('f-company').value,
        langCode: $('f-lang').value
      });
      $('f-secret').value = '';
      message('conn-msg', 'ok', 'Verbunden. Token-Abruf hat geklappt.');
      await refreshConnection();
      loadReportsHint();
    } catch (e) {
      message('conn-msg', 'error', e.message);
    }
  });
});

// ---------- 2. Report & Layout ----------
const reportCombo = createCombobox($('report-combo'), {
  placeholder: 'Report-ID oder Titel suchen …',
  search: async (q) => {
    if (!state.api) return { items: [], info: 'Erst verbinden.' };
    const r = await state.api.listReports(q, 50);
    const items = (r.value || []).map((x) => ({ value: x.ReportId, label: x.ReportId, sub: [x.ReportTitle, x.ModuleName].filter(Boolean).join(' · '), data: x }));
    const total = r['@odata.count'];
    return { items, info: total > items.length ? `${items.length} von ${total} – Suche verfeinern` : null };
  },
  onSelect: (it) => selectReport(it.data)
});

const layoutCombo = createCombobox($('layout-combo'), {
  placeholder: 'Layout wählen …',
  onSelect: (it) => selectLayout(it.data)
});

function loadReportsHint() {
  message('report-msg', 'info', 'Report suchen und auswählen.');
}

async function selectReport(rep) {
  state.report = rep;
  state.layout = null;
  state.meta = null;
  message('report-msg');
  done('card-report', false);
  enable('card-params', false);
  enable('card-run', false);
  show($('layout-field'), true);
  layoutCombo.setValue(null);
  layoutCombo.setItems([]);
  try {
    const layouts = await state.api.listLayouts(rep.ReportId);
    const items = layouts.map((l) => ({
      value: l.LayoutName,
      label: l.LayoutName,
      sub: [l.LayoutTitle, l.LayoutType, l.PaperFormat, l.Status].filter(Boolean).join(' · '),
      data: l
    }));
    layoutCombo.setItems(items);
    if (!items.length) message('report-msg', 'warn', 'Dieser Report hat keine Layouts.');
    else {
      const rdl = items.find((i) => /\.rdl$/i.test(i.value) && i.data.IsCoreLayout !== false) || items.find((i) => /\.rdl$/i.test(i.value)) || items[0];
      layoutCombo.setValue(rdl);
      selectLayout(rdl.data);
    }
  } catch (e) {
    message('report-msg', 'error', e.message);
  }
  loadParams();
}

function selectLayout(l) {
  state.layout = l;
  const isRdl = /\.rdl$/i.test(l.LayoutName);
  message('report-msg', isRdl ? null : 'warn', isRdl ? null : `„${l.LayoutName}“ ist kein Report-Designer-Layout (.rdl). Die HTML-Vorschau braucht ein .rdl-Layout; das IFS-PDF geht trotzdem.`);
  done('card-report', true);
  enable('card-run', true);
}

// ---------- 3. Parameter ----------
async function loadParams(projectionOverride) {
  const box = $('params-box');
  box.innerHTML = '<div class="small muted"><span class="spinner"></span> Parameter werden gelesen …</div>';
  message('params-msg');
  const projection = (projectionOverride || reportIdToProjection(state.report.ReportId)).replace(/\.svc$/i, '');
  $('p-projection').value = projection;
  state.projection = projection;
  enable('card-params', true);
  try {
    state.meta = await state.api.getOrderMetadata(projection);
    renderParams(state.meta.params);
    done('card-params', true);
  } catch (e) {
    state.meta = null;
    box.innerHTML = '';
    done('card-params', false);
    message('params-msg', 'error', `${e.message} – Bestellen geht so nicht; „Archiv-Eintrag laden“ und „Nur Beispieldaten“ schon.`);
  }
}

$('p-reload').addEventListener('click', () => state.report && loadParams($('p-projection').value.trim()));

function renderParams(params) {
  const box = $('params-box');
  box.innerHTML = '';
  if (!params.length) {
    box.innerHTML = '<div class="small muted">Dieser Report hat keine Parameter.</div>';
    return;
  }
  for (const p of params) {
    const f = document.createElement('div');
    f.className = 'field';
    const lab = document.createElement('label');
    lab.textContent = p.label;
    lab.htmlFor = 'param-' + p.name;
    const code = document.createElement('code');
    code.className = 'muted';
    code.textContent = p.name;
    code.style.fontWeight = '400';
    lab.append(' ', code);
    let input;
    if (p.enumMembers) {
      input = document.createElement('select');
      input.appendChild(new Option('', ''));
      for (const m of p.enumMembers) input.appendChild(new Option(m, m));
    } else {
      input = document.createElement('input');
      input.type = /Edm\.(Decimal|Int|Double)/.test(p.type) ? 'number' : /Edm\.Date$/.test(p.type) ? 'date' : 'text';
      if (p.maxLength) input.maxLength = p.maxLength;
    }
    input.id = 'param-' + p.name;
    input.dataset.param = p.name;
    f.append(lab, input);
    box.appendChild(f);
  }
  restoreParamValues();
}

function paramValues() {
  const v = {};
  for (const el of document.querySelectorAll('[data-param]')) if (el.value !== '') v[el.dataset.param] = el.value;
  return v;
}
async function rememberParamValues() {
  if (!state.report) return;
  const k = 'rd.params.' + state.report.ReportId;
  await chrome.storage.local.set({ [k]: paramValues() });
}
async function restoreParamValues() {
  const k = 'rd.params.' + state.report.ReportId;
  const { [k]: v = {} } = await chrome.storage.local.get(k);
  for (const el of document.querySelectorAll('[data-param]')) if (v[el.dataset.param] !== undefined) el.value = v[el.dataset.param];
}

// ---------- 4. Daten holen ----------
function stepper() {
  const ul = $('run-steps');
  ul.innerHTML = '';
  let cur = null;
  return {
    step(text) {
      if (cur) cur.className = 'done';
      cur = document.createElement('li');
      cur.className = 'run';
      cur.textContent = text;
      ul.appendChild(cur);
    },
    finish(ok) {
      if (cur) cur.className = ok ? 'done' : 'fail';
      cur = null;
    }
  };
}

function setRunning(on) {
  for (const id of ['run-order', 'run-archive', 'run-sample']) $(id).disabled = on;
}

async function fetchDataForResult(resultKey, s) {
  const api = state.api;
  const langCode = state.instance.langCode || 'en';
  const numberFormatting = $('opt-numfmt').value.trim() || 'en-US';
  const job = {
    baseUrl: state.instance.baseUrl,
    reportId: state.report.ReportId,
    reportTitle: state.report.ReportTitle || '',
    layoutName: state.layout ? state.layout.LayoutName : null,
    resultKey,
    langCode,
    numberFormatting,
    xmlKind: 'none',
    hasPdf: false,
    createdAt: new Date().toISOString()
  };
  if ($('opt-pdf').checked && job.layoutName) {
    const jobRec = await api.printToNoPrintout({ resultKey, layoutName: job.layoutName, langCode, numberFormatting, onStep: (t) => s.step(t) });
    job.printJobId = jobRec.PrintJobId;
    s.step(`Volles XML mit Beschriftungen holen (Druckauftrag ${jobRec.PrintJobId})`);
    try {
      job.xml = await api.getFullXml(jobRec.PrintJobId);
      job.xmlKind = 'full';
    } catch (e) {
      s.step(`Volles XML nicht verfügbar (${e.message}), hole Daten-XML ohne Beschriftungen`);
      job.xml = await api.getXml(resultKey);
      job.xmlKind = 'data';
    }
    job.hasPdf = true;
  } else {
    s.step('Daten-XML aus dem Archiv holen');
    job.xml = await api.getXml(resultKey);
    job.xmlKind = 'data';
  }
  return job;
}

async function finishJob(job, s) {
  s.step('Designer vorbereiten');
  await saveJob(job);
  s.finish(true);
  done('card-run', true);
  show($('run-done'), true);
  message('run-msg', 'ok', job.resultKey ? `Fertig. ResultKey ${job.resultKey}${job.printJobId ? ', Druckauftrag ' + job.printJobId : ''}.` : 'Fertig.');
  openDesigner();
}

$('run-order').addEventListener('click', async () => {
  if (!state.meta) return message('run-msg', 'error', 'Parameter konnten nicht gelesen werden; Bestellen ist so nicht möglich.');
  const s = stepper();
  setRunning(true);
  message('run-msg');
  show($('run-done'), false);
  try {
    await rememberParamValues();
    const { resultKey } = await state.api.orderReport({
      projection: state.projection,
      meta: state.meta,
      reportId: state.report.ReportId,
      company: state.instance.company,
      langCode: state.instance.langCode || 'en',
      values: paramValues(),
      onStep: (t) => s.step(t)
    });
    s.step(`Auf Archiv-Eintrag ${resultKey} warten`);
    await state.api.waitForArchive(resultKey);
    $('opt-rk').value = resultKey;
    await finishJob(await fetchDataForResult(resultKey, s), s);
  } catch (e) {
    s.finish(false);
    message('run-msg', 'error', e.message);
  } finally {
    setRunning(false);
  }
});

$('run-archive').addEventListener('click', async () => {
  const rk = Number($('opt-rk').value);
  if (!rk) return message('run-msg', 'error', 'Bitte einen ResultKey eingeben.');
  const s = stepper();
  setRunning(true);
  message('run-msg');
  show($('run-done'), false);
  try {
    s.step(`Archiv-Eintrag ${rk} prüfen`);
    await state.api.waitForArchive(rk);
    await finishJob(await fetchDataForResult(rk, s), s);
  } catch (e) {
    s.finish(false);
    message('run-msg', 'error', e.message);
  } finally {
    setRunning(false);
  }
});

$('run-sample').addEventListener('click', async () => {
  const s = stepper();
  message('run-msg');
  try {
    await finishJob({
      baseUrl: state.instance.baseUrl,
      reportId: state.report.ReportId,
      reportTitle: state.report.ReportTitle || '',
      layoutName: state.layout ? state.layout.LayoutName : null,
      langCode: state.instance.langCode || 'en',
      numberFormatting: $('opt-numfmt').value.trim() || 'en-US',
      xmlKind: 'none',
      hasPdf: false,
      createdAt: new Date().toISOString()
    }, s);
  } catch (e) {
    s.finish(false);
    message('run-msg', 'error', e.message);
  }
});

$('open-designer').addEventListener('click', openDesigner);

async function openDesigner() {
  await focusOrOpenDesigner();
}

refreshConnection().then(() => state.api && loadReportsHint());
