// Führt eine Flow-Vorlage (flow-template.js) in JS aus – mit denselben Regeln wie der erzeugte
// FlowScript-Code (flow-codegen.js): Elementlisten auf dem IFS-XML, erster Wert als Text,
// Zahlen über isNumber/val. Dient den Tests (Vergleich mit dem Connector-Export) und der Vorschau.
import { formatNumber, formatDateTime } from './format.js';

const kidsOf = (ns, name) => ns.flatMap((e) => Array.from(e.children).filter((c) => c.localName === name));
const isNil = (e) => e.getAttribute('xsi:nil') === '1' || e.getAttribute('xsi:nil') === 'true' || e.getAttributeNS('http://www.w3.org/2001/XMLSchema-instance', 'nil') === 'true';
const valueOf = (e) => (isNil(e) ? '' : e.textContent || '');
const text = (ns) => (ns.length ? valueOf(ns[0]) : '');
const isNumber = (s) => /^\s*-?(\d+([.,]\d*)?|[.,]\d+)([eE][+-]?\d+)?\s*$/.test(String(s));
const val = (s) => Number(String(s).trim().replace(',', '.'));
const numOr0 = (s) => (isNumber(s) ? val(s) : 0);
const numOrNull = (s) => (isNumber(s) ? val(s) : null);
const str = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1e10) / 1e10));
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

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

/** Vorlage + Report-XML (Dokument) → HTML wie zur Laufzeit in Flow. */
export function runTemplate(tpl, xmlDoc, { locale = 'en-US', images = [], page = 1, pages = 1 } = {}) {
  const c = { ...sectionsOf(xmlDoc.documentElement, tpl.reportId), locale, images, page, pages };
  return tpl.head + run(tpl.body, c, {}) + tpl.tail;
}
