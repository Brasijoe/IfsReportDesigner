// Führt eine Flow-Vorlage (flow-template.js) in JS aus – mit denselben Regeln wie der erzeugte
// FlowScript-Code (flow-codegen.js): Elementlisten auf dem IFS-XML, erster Wert als Text,
// Zahlen über isNumber/val. Dient den Tests (Vergleich mit dem Connector-Export) und der Vorschau.
import { formatNumber, formatDateTime } from './format.js';
import { pickTranslation } from './translations.js';

const kidsOf = (ns, name) => ns.flatMap((e) => Array.from(e.children).filter((c) => c.localName === name));
const isNil = (e) => e.getAttribute('xsi:nil') === '1' || e.getAttribute('xsi:nil') === 'true' || e.getAttributeNS('http://www.w3.org/2001/XMLSchema-instance', 'nil') === 'true';
const valueOf = (e) => (isNil(e) ? '' : e.textContent || '');
const text = (ns) => (ns.length ? valueOf(ns[0]) : '');
const isNumber = (s) => /^\s*-?(\d+([.,]\d*)?|[.,]\d+)([eE][+-]?\d+)?\s*$/.test(String(s));
const val = (s) => Number(String(s).trim().replace(',', '.'));
const numOr0 = (s) => (isNumber(s) ? val(s) : 0);
const numOrNull = (s) => (isNumber(s) ? val(s) : null);
const str = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1e10) / 1e10));
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Abschnitte des Report-XML wie im FlowScript-Code. */
export function sectionsOf(root, reportId) {
  if (!/_REQUEST$/.test(root.localName)) return { data: [root], labels: [], info: [], params: [], vars: [] };
  const sec = (n) => Array.from(root.children).filter((c) => c.localName === n);
  return { data: sec(reportId), labels: sec(`${reportId}_TRANSLATIONS`), info: sec('PROCESSING_INFO'), params: sec(`${reportId}_DATA_ASSEMBLY_PARAMETERS`), vars: sec(`${reportId}_ARCHIVE_VARIABLES`) };
}

function ev(x, c, env) {
  switch (x.k) {
    case 'str': return x.v;
    case 'num': return x.v;
    case 'bool': return x.v;
    case 'sec': return c[x.name] || [];
    case 'item': return env[x.v];
    case 'kids': return kidsOf(ev(x.base, c, env), x.name);
    case 'tr': {
      const hit = pickTranslation(Object.fromEntries(x.items), c.lang);
      return hit !== null ? hit : ev(x.e, c, env);
    }
    case 'extra': {
      // Zusatzfeld: liefert IFS es doch, gilt IFS; sonst zugeordneter Wert, sonst Platzhalter
      const base = ev(x.base, c, env);
      const own = kidsOf(base, x.name);
      if (own.length) return text(own);
      const key = x.keys.map((k) => `${k}=${text(kidsOf(base, k))}`).join(';');
      const hit = (c.extra || []).find((v) => v.field === x.name && v.key === key);
      return hit ? hit.value : x.ph;
    }
    case 'idx': return ev(x.base, c, env).slice(x.i, x.i + 1);
    case 'filter': return ev(x.base, c, env).filter((e) => ev(x.pred, c, { ...env, [x.v]: [e] }));
    case 'var': {
      const v = c.vars.flatMap((e) => Array.from(e.children)).filter((e) => text(kidsOf([e], 'NAME')) === x.name);
      return text(kidsOf(v, 'VALUE'));
    }
    case 'totext': {
      const v = ev(x.e, c, env);
      return x.e.type === 'n' ? text(v) : x.e.type === 'num' ? str(v) : x.e.type === 'b' ? String(v) : String(v);
    }
    case 'tobool': {
      const v = ev(x.e, c, env);
      return x.e.type === 'n' ? v.length > 0 : x.e.type === 'num' ? v !== 0 : x.e.type === 't' ? v.length > 0 : !!v;
    }
    case 'tonum': {
      const v = ev(x.e, c, env);
      return x.e.type === 'n' ? numOr0(text(v)) : x.e.type === 't' ? numOr0(v) : x.e.type === 'b' ? (v ? 1 : 0) : v;
    }
    case 'tonumn': {
      const v = ev(x.e, c, env);
      return x.e.type === 'n' ? numOrNull(text(v)) : x.e.type === 't' ? numOrNull(v) : x.e.type === 'b' ? (v ? 1 : 0) : v;
    }
    case 'not': return !ev(x.e, c, env);
    case 'neg': return -ev(x.e, c, env);
    case 'and': return ev(x.l, c, env) && ev(x.r, c, env);
    case 'or': return ev(x.l, c, env) || ev(x.r, c, env);
    case 'arith': {
      const a = ev(x.l, c, env);
      const b = ev(x.r, c, env);
      return { '+': a + b, '-': a - b, '*': a * b, '/': b === 0 ? 0 : a / b, '%': b === 0 ? 0 : a % b }[x.op];
    }
    case 'ncmp': {
      const a = ev(x.l, c, env);
      const b = ev(x.r, c, env);
      if (a === null || b === null) return false;
      return { '==': a === b, '!=': a !== b, '<': a < b, '<=': a <= b, '>': a > b, '>=': a >= b }[x.op];
    }
    case 'anycmp': {
      const ns = ev(x.ns, c, env);
      const v = ev(x.v, c, env);
      if (x.op === '==') return ns.some((e) => valueOf(e) === v) || (!ns.length && v === '');
      return ns.some((e) => valueOf(e) !== v) || (!ns.length && v !== '');
    }
    case 'tcmp': {
      const a = ev(x.l, c, env);
      const b = ev(x.r, c, env);
      return x.op === '==' ? a === b : a !== b;
    }
    case 'if': return ev(x.c, c, env) ? ev(x.a, c, env) : ev(x.b, c, env);
    case 'fn': {
      const s = ev(x.args[0], c, env);
      return { len: () => s.length, upper: () => s.toUpperCase(), lower: () => s.toLowerCase(), trim: () => s.trim() }[x.name]();
    }
    case 'count': return ev(x.e, c, env).length;
    case 'sum': return ev(x.e, c, env).reduce((a, e) => a + numOr0(valueOf(e)), 0);
    case 'concat': return x.args.map((a) => ev(a, c, env)).join('');
    case 'substr': {
      const s = ev(x.s, c, env);
      const b = Math.max(0, Math.round(ev(x.start, c, env)) - 1);
      if (b >= s.length) return '';
      return x.n ? s.substr(b, Math.max(0, Math.min(Math.round(ev(x.n, c, env)), s.length - b))) : s.slice(b);
    }
    case 'contains': return ev(x.s, c, env).includes(ev(x.t, c, env));
    case 'starts': return ev(x.s, c, env).startsWith(ev(x.t, c, env));
    case 'itemfn': {
      const parts = ev(x.s, c, env).split(',');
      const i = Math.round(ev(x.i, c, env));
      return i >= 0 && i < parts.length ? parts[i] : '';
    }
    case 'join': {
      const sep = ev(x.sep, c, env);
      const vals = x.parts.flatMap((p) => (p.type === 'n' ? ev(p, c, env).map(valueOf) : [ev(p, c, env)]));
      return vals.filter((v) => v.trim() !== '').join(sep);
    }
    case 'coalesce': {
      const vals = x.args.map((a) => ev(a, c, env));
      return vals.find((v) => v !== '') ?? '';
    }
    case 'empty': {
      const v = ev(x.e, c, env);
      if (x.e.type === 'n') return v.length === 0 || text(v).trim() === '';
      if (x.e.type === 't') return v.trim() === '';
      if (x.e.type === 'num') return v === 0;
      return !v;
    }
    case 'rows': return c.rows || [];
    case 'page': return c.page || 1;
    case 'pages': return c.pages || 1;
    default: throw new Error('Unbekannter Vorlagen-Knoten ' + x.k);
  }
}

function formatted(raw, fmt, locale) {
  if (!fmt) return raw;
  if (fmt.type === 'number') return isNumber(raw) ? formatNumber(raw, fmt, locale) : raw;
  if (fmt.type === 'datetime') return formatDateTime(raw, fmt, locale);
  return raw;
}

function run(list, c, env) {
  let out = '';
  for (const n of list) {
    if (n.t === 'lit') out += n.s;
    else if (n.t === 'val') out += esc(formatted(ev(n.e, c, env), n.fmt, c.locale));
    else if (n.t === 'if') out += ev(n.c, c, env) ? run(n.body, c, env) : '';
    else if (n.t === 'each') for (const e of ev(n.src, c, env)) out += run(n.body, c, { ...env, [n.v]: [e] });
    else if (n.t === 'last') {
      const all = ev(n.src, c, env);
      out += run(n.body, c, { ...env, [n.v]: all.slice(-1) });
    } else if (n.t === 'img') {
      const names = [...n.cands.map((x) => ev(x, c, env)), n.file || ''].map((s) => String(s).split(/[\\/]/).pop().trim().toLowerCase()).filter(Boolean);
      const hit = (c.images || []).find((im) => names.includes(String(im.name).toLowerCase()));
      if (hit) out += `<img src="${esc(hit.dataUrl)}" alt=""${n.wPt ? ` width="${Math.round(n.wPt / 0.75)}"` : ''}${n.hPt ? ` height="${Math.round(n.hPt / 0.75)}"` : ''}>`;
    }
  }
  return out;
}

/** Seitenzahl wie im FlowScript (rdPageCount): n Zeilen, F auf Seite 1, N je Folgeseite, P Zeilen-Äquivalent für den Rest. */
export function pageCount(n, F, N, P) {
  if (n <= F) return n + P <= F ? 1 : 2;
  const rest = n - F;
  const full = Math.ceil(rest / N);
  const lastRows = rest - (full - 1) * N;
  return 1 + full + (lastRows + P > N ? 1 : 0);
}

/** Vorlage mit Seitenumbruch durch Flow → HTML je Seite (wie RdResult.pages). */
/** Seitenblöcke (ohne Dokument-Kopf/-Ende) wie im Modul RdReports; null = ohne Seitenumbruch durch Flow. */
function pageBlocks(tpl, xmlDoc, { locale = 'en-US', lang = null, images = [], extra = [] } = {}) {
  const pg = tpl.paged;
  if (!pg) return null;
  const base = { ...sectionsOf(xmlDoc.documentElement, tpl.reportId), locale, lang: lang || locale, images, extra };
  const wrap = (c, k, inner) => pg.pageOpen + run(k === 1 ? pg.first.head : pg.next.head, c, {}) + inner + run(k === 1 ? pg.first.foot : pg.next.foot, c, {}) + pg.pageClose;
  if (!pg.split) return [wrap({ ...base, page: 1, pages: 1 }, 1, run(pg.body, { ...base, page: 1, pages: 1 }, {}))];
  const sp = pg.split;
  const all = !sp.cond || ev(sp.cond, base, {}) ? ev(sp.src, base, {}) : [];
  const { first: F, next: N, post: P } = pg.rows;
  const pc = pageCount(all.length, F, N, P);
  const out = [];
  for (let k = 1; k <= pc; k++) {
    const rows = k === 1 ? all.slice(0, F) : all.slice(F + (k - 2) * N, F + (k - 1) * N);
    const c = { ...base, page: k, pages: pc, rows };
    out.push(wrap(c, k, run(k === 1 ? sp.pre : sp.reopen, c, {}) + run([sp.rowsBody], c, {}) + (k === pc ? run(sp.post, c, {}) : sp.close)));
  }
  return out;
}

/** Jede Seite als eigenes ganzes Dokument (Vorschau/Tests). */
export function runTemplatePages(tpl, xmlDoc, opts = {}) {
  const blocks = pageBlocks(tpl, xmlDoc, opts);
  if (!blocks) return [runTemplate(tpl, xmlDoc, opts)];
  return blocks.map((b) => tpl.head + b + tail(tpl));
}

/** Ein Dokument wie RdReports.render().html: Seiten mit <pagebreak /> getrennt. */
export function runTemplateDoc(tpl, xmlDoc, opts = {}) {
  const blocks = pageBlocks(tpl, xmlDoc, opts);
  if (!blocks) return runTemplate(tpl, xmlDoc, opts);
  return tpl.head + blocks.join('<pagebreak />') + tail(tpl);
}
const tail = (tpl) => tpl.tail;

/** Bildnamen, die der Report braucht (wie RdReports.images). */
export function imageNames(tpl, xmlDoc) {
  const c = { ...sectionsOf(xmlDoc.documentElement, tpl.reportId), page: 1, pages: 1 };
  const names = [];
  const walk = (list, env) => {
    for (const n of list) {
      if (n.t === 'img') names.push(...n.cands.map((x) => ev(x, c, env)), n.file || '');
      else if (n.t === 'if') walk(n.body, env);
      else if (n.t === 'each') for (const e of ev(n.src, c, env)) walk(n.body, { ...env, [n.v]: [e] });
      else if (n.t === 'last') walk(n.body, { ...env, [n.v]: ev(n.src, c, env).slice(-1) });
    }
  };
  walk(tpl.body, {});
  const seen = new Set();
  return names.map((s) => String(s).split(/[\\/]/).pop().trim()).filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
}

/** Vorlage + Report-XML (Dokument) → HTML wie zur Laufzeit in Flow. */
export function runTemplate(tpl, xmlDoc, { locale = 'en-US', lang = null, images = [], page = 1, pages = 1, extra = [] } = {}) {
  const c = { ...sectionsOf(xmlDoc.documentElement, tpl.reportId), locale, lang: lang || locale, images, page, pages, extra };
  return tpl.head + run(tpl.body, c, {}) + tpl.tail;
}

/** Zeilen für die Zuordnung der Zusatzfelder (wie RdReports.extraKeys): [{ field, key, value }] mit Platzhalter. */
export function extraKeys(tpl, xmlDoc) {
  const c = { ...sectionsOf(xmlDoc.documentElement, tpl.reportId), page: 1, pages: 1 };
  return (tpl.extras || []).flatMap((x) => ev(x.src, c, {}).map((e) => ({ field: x.name, key: x.keys.map((k) => `${k}=${text(kidsOf([e], k))}`).join(';'), value: x.ph })));
}
