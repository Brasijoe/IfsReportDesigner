// Side Panel: Umgebung → Report & Layout → Designer-Tab (echte Daten holt der Designer selbst).
import { createStore } from '../lib/store.js';
import { discoverRealm, normalizeBaseUrl } from '../lib/ifs-auth.js';
import { createIfsClient } from '../lib/ifs-client.js';
import { createIfsApi } from '../lib/ifs-api.js';
import { sortLayouts, layoutGroup, isExternalLayout, sourceLayoutFor } from '../lib/report-data.js';
import { createCombobox, autoEnhanceSelects } from '../ui/combobox.js';
autoEnhanceSelects(document.body); // jede Auswahlliste mit Sofort-Filter
import { saveJob, focusOrOpenDesigner } from '../lib/job.js';
import { initI18n } from '../ui/i18n.js';
initI18n(); // Sprachumschaltung DE/EN (Flaggen in der Kopfzeile)

const $ = (id) => document.getElementById(id);
const store = createStore();

const state = {
  instance: null,
  api: null,
  report: null,
  layout: null,
  layouts: []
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
  await refreshEnvList(inst);
  if (ready) {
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
}

// Umgebung wählen (alle gespeicherten Verbindungen, mit Sofort-Filter)
const envCombo = createCombobox($('env-combo'), {
  placeholder: 'Umgebung suchen …',
  onSelect: async (it) => {
    if (state.instance && it.value === state.instance.baseUrl) return;
    await store.setActive(it.value);
    resetReport();
    message('conn-msg');
    await refreshConnection();
  }
});
async function refreshEnvList(active) {
  const list = await store.listInstances();
  const items = list.map((i) => ({ value: i.baseUrl, label: i.name || new URL(i.baseUrl).hostname, sub: i.baseUrl + (i.hasSecret ? '' : ' · Secret fehlt'), data: i }));
  envCombo.setItems(items);
  envCombo.setValue(active ? items.find((x) => x.value === active.baseUrl) || null : null);
}
function resetReport() {
  state.report = state.layout = null;
  state.layouts = [];
  reportCombo.setValue(null);
  layoutCombo.setValue(null);
  layoutCombo.setItems([]);
  show($('layout-field'), false);
  $('open-designer').disabled = true;
  done('card-report', false);
  message('report-msg');
}

function fillForm(inst) {
  $('f-name').value = (inst && inst.name) || '';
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
$('conn-new').addEventListener('click', () => {
  fillForm(null);
  show($('conn-summary'), false);
  show($('conn-form'), true);
  $('f-cancel').hidden = false;
  $('f-name').focus();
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
      const prev = state.instance && state.instance.baseUrl;
      await store.saveInstance({
        name: $('f-name').value,
        baseUrl: origin,
        realm: $('f-realm').value,
        clientId: $('f-client').value,
        clientSecret: $('f-secret').value,
        company: $('f-company').value,
        langCode: $('f-lang').value
      });
      $('f-secret').value = '';
      if (prev !== origin) resetReport();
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
  placeholder: 'Layout suchen …',
  onSelect: (it) => selectLayout(it.data)
});

function loadReportsHint() {
  message('report-msg', 'info', 'Report suchen und auswählen.');
}

async function selectReport(rep) {
  state.report = rep;
  state.layout = null;
  state.layouts = [];
  message('report-msg');
  done('card-report', false);
  $('open-designer').disabled = true;
  show($('layout-field'), true);
  layoutCombo.setValue(null);
  layoutCombo.setItems([]);
  try {
    state.layouts = sortLayouts(await state.api.listLayouts(rep.ReportId));
    const items = state.layouts.map((l) => ({
      value: l.LayoutName,
      label: l.LayoutName,
      sub: [l.LayoutTitle, l.PaperFormat, l.Status].filter(Boolean).join(' · '),
      group: layoutGroup(l),
      data: l
    }));
    layoutCombo.setItems(items);
    if (!items.length) message('report-msg', 'warn', 'Dieser Report hat keine Layouts.');
    else {
      // Externe Layouts zuerst: dafür entstehen die Designs
      layoutCombo.setValue(items[0]);
      selectLayout(items[0].data);
    }
  } catch (e) {
    message('report-msg', 'error', e.message);
  }
}

function selectLayout(l) {
  state.layout = l;
  const src = sourceLayoutFor(l, state.layouts);
  let note = null;
  if (!src) note = ['warn', 'Dieser Report hat kein .rdl-Layout. Der Designer beginnt mit einem leeren Design; Beschriftungen und IFS-PDF gibt es dann nicht.'];
  else if (src !== l.LayoutName) note = ['info', `Vorlage für das Design: ${src}`];
  message('report-msg', note && note[0], note && note[1]);
  done('card-report', true);
  $('open-designer').disabled = false;
}

// ---------- Designer öffnen (Übersicht mit Beispieldaten) ----------
$('open-designer').addEventListener('click', async () => {
  if (!state.report || !state.layout) return;
  try {
    await saveJob({
      baseUrl: state.instance.baseUrl,
      reportId: state.report.ReportId,
      reportTitle: state.report.ReportTitle || '',
      layoutName: state.layout.LayoutName,
      layoutType: state.layout.LayoutType || null,
      layoutExternal: isExternalLayout(state.layout),
      sourceLayout: sourceLayoutFor(state.layout, state.layouts),
      langCode: state.instance.langCode || 'en',
      numberFormatting: 'en-US',
      xmlKind: 'none',
      hasPdf: false,
      createdAt: new Date().toISOString()
    });
    await focusOrOpenDesigner();
  } catch (e) {
    message('report-msg', 'error', e.message);
  }
});

refreshConnection().then(() => state.api && loadReportsHint());
