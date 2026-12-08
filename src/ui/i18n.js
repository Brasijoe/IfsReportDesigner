// Sprachumschaltung DE/EN für alle Seiten der Extension.
// Die Oberfläche ist auf Deutsch geschrieben; im englischen Modus übersetzt dieses Modul Texte,
// Tooltips (title), Platzhalter und aria-label anhand von src/ui/i18n-en.js – auch alles, was später
// dynamisch eingefügt wird (MutationObserver). Report-Inhalte (Vorschau, Code, Eingaben) bleiben unberührt.
import { EN, EN_PATTERNS } from './i18n-en.js';

const KEY = 'rd.uiLang';
const ATTRS = ['title', 'placeholder', 'aria-label'];
// Hier wird nie übersetzt: Report-Vorschau, Code, Eingaben, Datenlisten
const SKIP = '#paper, #export-frame, #pdf-frame, pre, code, textarea, script, style, .xml, .rd-mini .sz, [data-no-i18n]';

let lang = 'de';
const listeners = new Set();
const missing = new Set();
globalThis.__i18nMissing = missing;

// Häufige Teilsätze aus Fehlermeldungen, die in übersetzten Sätzen stecken
const INNER = [[/IFS-Aufruf fehlgeschlagen/g, 'IFS call failed'], [/Flow-Aufruf fehlgeschlagen/g, 'Flow call failed'], [/ – Bestellen geht so nicht/g, ' – ordering does not work this way']];
const inner = (x) => INNER.reduce((a, [re, en]) => a.replace(re, en), x);

function lookup(text) {
  const t = text.trim();
  if (!t) return null;
  if (Object.prototype.hasOwnProperty.call(EN, t)) return text.replace(t, EN[t]);
  for (const [re, fn] of EN_PATTERNS) {
    const m = re.exec(t);
    if (m) return text.replace(t, inner(typeof fn === 'function' ? fn(t, ...m.slice(1)) : t.replace(re, fn)));
  }
  if (/[äöüÄÖÜß]|\b(und|oder|nicht|kein|keine|wählen|holen|laden|anlegen|Seite|Zeile|Feld|Wert|Bitte|Erst)\b/.test(t)) missing.add(t);
  return null;
}

const skipped = (el) => !!(el && el.closest && el.closest(SKIP));

function translateText(node) {
  const parent = node.parentElement;
  if (!parent || skipped(parent)) return;
  if (node.__en !== undefined && node.data === node.__en) {
    if (lang === 'en') return; // schon übersetzt
    node.__en = undefined;
    node.data = node.__de; // zurück zum deutschen Original
    return;
  }
  node.__de = node.data; // neuer Originaltext
  node.__en = undefined;
  if (lang !== 'en') return;
  const tr = lookup(node.__de);
  if (tr !== null && tr !== node.data) {
    node.__en = tr;
    node.data = tr;
  }
}

function translateAttrs(el) {
  if (skipped(el) && !(el.matches && el.matches('textarea, input'))) return;
  if (!el.__deAttr) el.__deAttr = {};
  if (!el.__enAttr) el.__enAttr = {};
  for (const a of ATTRS) {
    if (!el.hasAttribute(a)) continue;
    const v = el.getAttribute(a);
    if (el.__enAttr[a] !== undefined && v === el.__enAttr[a]) {
      if (lang === 'de') { el.setAttribute(a, el.__deAttr[a]); el.__enAttr[a] = undefined; }
      continue;
    }
    el.__deAttr[a] = v;
    el.__enAttr[a] = undefined;
    if (lang === 'en') {
      const tr = lookup(v);
      if (tr !== null && tr !== v) { el.__enAttr[a] = tr; el.setAttribute(a, tr); }
    }
  }
}

function walk(root) {
  if (!root) return;
  if (root.nodeType === 3) return translateText(root);
  if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
  if (root.nodeType === 1) {
    if (skipped(root) && !root.matches('textarea, input')) return;
    translateAttrs(root);
  }
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeType === 1 && n.matches(SKIP) && !n.matches('textarea, input') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  });
  let n = tw.nextNode();
  while (n) {
    if (n.nodeType === 3) translateText(n);
    else translateAttrs(n);
    n = tw.nextNode();
  }
}

let observer = null;
function observe() {
  if (observer) return;
  observer = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'childList') m.addedNodes.forEach(walk);
      else if (m.type === 'characterData') translateText(m.target);
      else if (m.type === 'attributes') translateAttrs(m.target);
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

function apply() {
  document.documentElement.lang = lang;
  if (document.title) {
    if (!document.__deTitle) document.__deTitle = document.title;
    document.title = lang === 'en' ? (lookup(document.__deTitle) || document.__deTitle) : document.__deTitle;
  }
  walk(document.body);
  document.querySelectorAll('.lang-switch button').forEach((b) => b.classList.toggle('on', b.dataset.lang === lang));
  listeners.forEach((fn) => fn(lang));
}

/** Übersetzt einen Text für Stellen, die keinen DOM-Text nutzen (z. B. confirm()). */
export function t(text) {
  return lang === 'en' ? lookup(text) || text : text;
}
export const currentLang = () => lang;
export const onLangChange = (fn) => listeners.add(fn);

export async function setLang(next) {
  lang = next === 'en' ? 'en' : 'de';
  try { localStorage.setItem(KEY, lang); } catch { /* egal */ }
  try { await chrome.storage.local.set({ [KEY]: lang }); } catch { /* egal */ }
  apply();
}

const FLAG_DE = '<svg viewBox="0 0 5 3" width="20" height="12" aria-hidden="true"><rect width="5" height="1" fill="#000"/><rect y="1" width="5" height="1" fill="#D00"/><rect y="2" width="5" height="1" fill="#FFCE00"/></svg>';
const FLAG_EN = '<svg viewBox="0 0 60 30" width="20" height="12" aria-hidden="true"><clipPath id="rd-uk-c"><path d="M0,0 v30 h60 v-30 z"/></clipPath><clipPath id="rd-uk-t"><path d="M30,15 h30 v15 z v15 h-30 z h-30 v-15 z v-15 h30 z"/></clipPath><g clip-path="url(#rd-uk-c)"><path d="M0,0 v30 h60 v-30 z" fill="#012169"/><path d="M0,0 L60,30 M60,0 L0,30" stroke="#fff" stroke-width="6"/><path d="M0,0 L60,30 M60,0 L0,30" clip-path="url(#rd-uk-t)" stroke="#C8102E" stroke-width="4"/><path d="M30,0 v30 M0,15 h60" stroke="#fff" stroke-width="10"/><path d="M30,0 v30 M0,15 h60" stroke="#C8102E" stroke-width="6"/></g></svg>';

/** Zwei Flaggen-Knöpfe (Deutsch / English) in die Kopfzeile setzen. */
export function mountLangSwitch(host = document.querySelector('.app-head')) {
  if (!host || host.querySelector('.lang-switch')) return;
  const box = document.createElement('div');
  box.className = 'lang-switch';
  box.setAttribute('data-no-i18n', '');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Sprache / Language');
  for (const [code, flag, label] of [['de', FLAG_DE, 'Deutsch'], ['en', FLAG_EN, 'English']]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.lang = code;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = flag;
    b.addEventListener('click', () => setLang(code));
    box.append(b);
  }
  const logo = host.querySelector('.logo');
  const grow = host.querySelector('.grow');
  (grow || logo) ? (grow || logo).after(box) : host.prepend(box);
  box.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.lang === lang));
}

/** Startet die Übersetzung für diese Seite. */
export async function initI18n() {
  try { lang = localStorage.getItem(KEY) || lang; } catch { /* egal */ }
  try {
    const { [KEY]: v } = await chrome.storage.local.get(KEY);
    if (v) lang = v;
  } catch { /* egal */ }
  mountLangSwitch();
  observe();
  apply();
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[KEY] && changes[KEY].newValue && changes[KEY].newValue !== lang) {
        lang = changes[KEY].newValue;
        apply();
      }
    });
  } catch { /* egal */ }
}
