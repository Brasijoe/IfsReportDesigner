// FlowScript-Erzeugung für Novacura Flow:
//   - Modul "RdReports": je Report eine Funktion, die aus dem IFS-Report-XML das HTML für
//     FileSystem.convertHtmlToPdf baut (aus der Vorlage von flow-template.js), plus render().
//     Die Designs liegen als gepackter Kommentar im Modul ("Designs in Flow abgelegt").
//   - Modul "RdGateway": GetFullXml (Einmal-Token!) und PDF-Upload über ReportGatewayHandler.
//   - Laufzeit-Flow: Gateway-Aufruf → XML → HTML → PDF → Upload.
// Regeln für den Code (FlowScript ist nicht JavaScript):
//   - Texte als "…" mit chr() für { } " \\ und Zeilenumbrüche (Flow liest { } in Strings als Ausdruck, kein Escape für ").
//   - Keine Template-Literale; Verkettung mit &.
//   - Hilfsfunktionen mit Präfix rd, keine Namen eingebauter Funktionen.
import { createFlowBuilder, verbatim } from './flow-elements.js';

export const MODULE_REPORTS = 'RdReports';
export const MODULE_GATEWAY = 'RdGateway';
export const GENERATOR_VERSION = 4;
/** Seitentrenner für convertHtmlToPdf (page-break-before/after wirken dort nicht). */
export const PAGE_BREAK = '<pagebreak />';

const vs = (s) => verbatim(s);
const ident = (s) => String(s).replace(/[^A-Za-z0-9_]/g, '_');

// ---------- Formate ----------
const BASE = '#BASEONLOCALE#';
export function numberPattern(f = {}) {
  const n = (v, d) => (v === undefined || v === null || v === '' || isNaN(Number(v)) ? d : Number(v));
  const minInt = Math.max(1, n(f.minInt, 1));
  const grp = n(f.groupSize, 3) > 0;
  const mn = Math.max(0, n(f.minFrac, 0));
  const mxRaw = n(f.maxFrac, -1);
  const mx = mxRaw >= 0 ? Math.max(mxRaw, mn) : Math.max(10, mn);
  const int = (grp ? '#,##' : '') + '0'.repeat(minInt);
  const p = int + (mx > 0 ? '.' + '0'.repeat(mn) + '#'.repeat(mx - mn) : '');
  const neg = f.negNumFormat || '';
  if (neg.startsWith('(')) return `${p};(${p})`;
  if (/1\.1 -$/.test(neg)) return `${p};${p} -`;
  if (/1\.1-$/.test(neg)) return `${p};${p}-`;
  if (neg.startsWith('- ')) return `${p};- ${p}`;
  return p;
}
const DATE = { short: 'd', medium: 'd', long: 'D', full: 'D' };
const TIME = { short: 't', medium: 'T', long: 'T', full: 'T' };

// ---------- Ausdrücke ----------
function E(x) {
  switch (x.k) {
    case 'str': return vs(x.v);
    case 'num': return String(x.v);
    case 'bool': return x.v ? 'true' : 'false';
    case 'sec': return x.name === 'none' ? 'take(c.data, 0)' : `c.${x.name}`;
    case 'item': return x.v.startsWith('f') ? `[${x.v}]` : x.v;
    case 'kids': return `rdKids(${E(x.base)}, "${ident(x.name)}")`;
    case 'tr': return `rdTr(c.lang, [${x.items.map(([k, t]) => `{ c: ${vs(k)}, t: ${vs(t)} }`).join(', ')}], ${E(x.e)})`;
    case 'extra': return `rdExtra(c.extra, ${E(x.base)}, "${ident(x.name)}", [${x.keys.map((k) => `"${ident(k)}"`).join(', ')}], ${vs(x.ph)})`;
    case 'idx': return `take(skip(${E(x.base)}, ${x.i}), 1)`;
    case 'filter': return `${E(x.base)}.filter(${x.v} => ${E(x.pred)})`;
    case 'var': return `rdVar(c.vars, ${vs(x.name)})`;
    case 'totext':
      if (x.e.type === 'n') return `rdText(${E(x.e)})`;
      if (x.e.type === 'num') return `str(${E(x.e)})`;
      return `(case when ${E(x.e)} then "true" else "false" end)`;
    case 'tobool':
      if (x.e.type === 'n') return `(count(${E(x.e)}) > 0)`;
      if (x.e.type === 'num') return `(${E(x.e)} != 0)`;
      return `(len(${E(x.e)}) > 0)`;
    case 'tonum':
      if (x.e.type === 'n') return `rdN(rdText(${E(x.e)}))`;
      if (x.e.type === 't') return `rdN(${E(x.e)})`;
      return `(case when ${E(x.e)} then 1 else 0 end)`;
    case 'tonumn':
      if (x.e.type === 'n') return `rdNN(rdText(${E(x.e)}))`;
      if (x.e.type === 't') return `rdNN(${E(x.e)})`;
      return `(case when ${E(x.e)} then 1 else 0 end)`;
    case 'not': return `(not ${E(x.e)})`;
    case 'neg': return `(0 - ${E(x.e)})`;
    case 'and': return `(${E(x.l)} and ${E(x.r)})`;
    case 'or': return `(${E(x.l)} or ${E(x.r)})`;
    case 'arith':
      if (x.op === '/') return `rdDiv(${E(x.l)}, ${E(x.r)})`;
      if (x.op === '%') return `rdMod(${E(x.l)}, ${E(x.r)})`;
      return `(${E(x.l)} ${x.op} ${E(x.r)})`;
    case 'ncmp': return `rdCmp(${E(x.l)}, ${E(x.r)}, "${x.op}")`;
    case 'anycmp': return `${x.op === '==' ? 'rdAnyEq' : 'rdAnyNe'}(${E(x.ns)}, ${E(x.v)})`;
    case 'tcmp': return `(${E(x.l)} ${x.op === '==' ? '=' : '!='} ${E(x.r)})`;
    case 'if': return `(case when ${E(x.c)} then ${E(x.a)} else ${E(x.b)} end)`;
    case 'fn': return `${x.name}(${E(x.args[0])})`;
    case 'count': return `count(${E(x.e)})`;
    case 'sum': return `rdSum(${E(x.e)})`;
    case 'concat': return x.args.length ? `(${x.args.map(E).join(' & ')})` : '""';
    case 'substr': return `rdSub(${E(x.s)}, ${E(x.start)}, ${x.n ? E(x.n) : '-1'})`;
    case 'contains': return `(inStr(${E(x.s)}, ${E(x.t)}) >= 0)`;
    case 'starts': return `rdStarts(${E(x.s)}, ${E(x.t)})`;
    case 'itemfn': return `rdItem(${E(x.s)}, ${E(x.i)})`;
    case 'join': return `rdJoin(${E(x.sep)}, flatten([${x.parts.map((p) => (p.type === 'n' ? `rdVals(${E(p)})` : `[${E(p)}]`)).join(', ')}]))`;
    case 'coalesce': return `rdCoalesce([${x.args.map(E).join(', ')}])`;
    case 'empty':
      if (x.e.type === 'n') return `rdEmptyN(${E(x.e)})`;
      if (x.e.type === 't') return `(trim(${E(x.e)}) = "")`;
      if (x.e.type === 'num') return `(${E(x.e)} = 0)`;
      return `(not ${E(x.e)})`;
    case 'rows': return 'c.rows';
    case 'page': return 'c.page';
    case 'pages': return 'c.pages';
    default: throw new Error('FlowScript: unbekannter Knoten ' + x.k);
  }
}

function V(n) {
  const e = E(n.e);
  const f = n.fmt;
  let v = e;
  if (f && f.type === 'number') {
    const g = f.groupSymbol && f.groupSymbol !== BASE ? f.groupSymbol : '';
    const d = f.decimalSymbol && f.decimalSymbol !== BASE ? f.decimalSymbol : '';
    v = `rdFmtNum(${e}, "${numberPattern(f)}", c.locale, ${vs(g)}, ${vs(d)})`;
  } else if (f && f.type === 'datetime') {
    v = `rdFmtDate(${e}, "${DATE[f.dateFormat] || ''}", "${TIME[f.timeFormat] || ''}", c.locale)`;
  }
  return `rdEsc(${v})`;
}

/** Vorlagen-Liste → FlowScript-Ausdruck (Text). */
function T(list, ind) {
  if (!list.length) return '""';
  const nl = '\r\n' + ind;
  return list.map((n) => {
    if (n.t === 'lit') return vs(n.s);
    if (n.t === 'val') return V(n);
    if (n.t === 'if') return `(case when ${E(n.c)} then${nl}    ${T(n.body, ind + '    ')}${nl}else "" end)`;
    if (n.t === 'each') return `join(${E(n.src)}.map(e${n.v} => [e${n.v}]).map(${n.v} =>${nl}    ${T(n.body, ind + '    ')}), "")`;
    if (n.t === 'last') return `join([rdLast(${E(n.src)})].map(${n.v} =>${nl}    ${T(n.body, ind + '    ')}), "")`;
    if (n.t === 'img') {
      const names = [...n.cands.map(E), ...(n.file ? [vs(n.file)] : [])];
      const px = (pt) => (pt ? String(Math.round(pt / 0.75)) : '0');
      return `rdImg(c.images, [${names.join(', ') || '""'}], "${px(n.wPt)}", "${px(n.hPt)}")`;
    }
    if (n.t === 'imgname') return `rdImgNames([${n.names.map(E).concat(n.file ? [vs(n.file)] : []).join(', ') || '""'}])`;
    throw new Error('FlowScript: unbekannter Vorlagen-Teil ' + n.t);
  }).join(` &${nl}`);
}

// ---------- Hilfsfunktionen im Modul ----------
const HELPERS = String.raw`open XML;
open Seq;

type RdImage = { name: text, dataUrl: text };
type RdExtra = { field: text, key: text, value: text };
type RdTr = { c: text, t: text };
type RdCtx = { data: Element*, labels: Element*, info: Element*, params: Element*, vars: Element*, locale: text, images: RdImage*, page: number, pages: number, rows: Element*, extra: RdExtra*, lang: text };
type RdResult = { html: text, pages: text*, css: text, pageSize: text, pageOrientation: text, pageWidth: number, pageHeight: number, marginTop: number, marginBottom: number, marginLeft: number, marginRight: number, warnings: text };

private function rdKids(ns: Element*, n: text): Element* => flatten(ns.map(e => e.getNamedChildren(n)));
private function rdVal(e: Element): text => isNull(e.value, "");
private function rdText(ns: Element*): text => case when count(ns) > 0 then rdVal(first(ns)) else "" end;
private function rdVals(ns: Element*): text* => ns.map(e => rdVal(e));
private function rdLast(ns: Element*): Element* => skip(ns, max(count(ns) - 1, 0));
private function rdN(s: text): number => case when isNumber(s) then val(s) else 0 end;
private function rdNN(s: text): number? => case when isNumber(s) then val(s) else null end;
private function rdDiv(a: number, b: number): number => case when b = 0 then 0 else a / b end;
private function rdMod(a: number, b: number): number => case when b = 0 then 0 else a mod b end;

private function rdCmp(a: number?, b: number?, op: text): boolean {
    if a = null or b = null {
        return false;
    }
    let x = isNull(a, 0);
    let y = isNull(b, 0);
    return case when op = "<" then x < y
                when op = "<=" then x <= y
                when op = ">" then x > y
                when op = ">=" then x >= y
                when op = "==" then x = y
                else x != y end;
}

private function rdAnyEq(ns: Element*, v: text): boolean => ns.exists(e => rdVal(e) = v) or (count(ns) = 0 and v = "");
private function rdAnyNe(ns: Element*, v: text): boolean => ns.exists(e => rdVal(e) != v) or (count(ns) = 0 and v != "");
private function rdSum(ns: Element*): number => sum(ns.map(e => rdN(rdVal(e))));
private function rdEmptyN(ns: Element*): boolean => count(ns) = 0 or trim(rdText(ns)) = "";
private function rdStarts(s: text, t: text): boolean => len(t) <= len(s) and left(s, len(t)) = t;
private function rdJoin(sep: text, vals: text*): text => join(vals.filter(v => trim(v) != ""), sep);
private function rdCoalesce(vals: text*): text => isNull(firstOrNull(vals.filter(v => v != "")), "");

private function rdSub(s: text, start: number, n: number): text {
    let b = max(round(start) - 1, 0);
    if b >= len(s) {
        return "";
    }
    if n < 0 {
        return mid(s, b, len(s) - b);
    }
    return mid(s, b, min(max(round(n), 0), len(s) - b));
}

private function rdItem(s: text, i: number): text {
    let parts = split(s, ",");
    let k = round(i);
    if k < 0 or k >= count(parts) {
        return "";
    }
    return first(skip(parts, k));
}

private function rdVar(vs: Element*, n: text): text {
    let all = flatten(vs.map(e => e.getChildren()));
    let hits = all.filter(v => rdText(v.getNamedChildren("NAME")) = n);
    return rdText(rdKids(hits, "VALUE"));
}

private function rdEsc(s: text): text => s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace(chr(34), "&quot;").replace("'", "&#39;");

private function rdFmtNum(s: text, pattern: text, locale: text, grp: text, dec: text): text {
    if not isNumber(s) {
        return s;
    }
    if grp = "" and dec = "" {
        return formatLocale(val(s), pattern, locale);
    }
    let raw = formatLocale(val(s), pattern, "en-US");
    let g = case when grp = "" then "," else grp end;
    let d = case when dec = "" then "." else dec end;
    return raw.replace(",", chr(1)).replace(".", d).replace(chr(1), g);
}

private function rdIsDate(s: text): boolean => len(s) >= 10 and isNumber(left(s, 4)) and mid(s, 4, 1) = "-" and mid(s, 7, 1) = "-";

private function rdFmtDate(s: text, dp: text, tp: text, locale: text): text {
    if not rdIsDate(s) {
        return s;
    }
    let d = date(s);
    let a = case when dp = "" then "" else formatLocale(d, dp, locale) end;
    let b = case when tp = "" then "" else formatLocale(d, tp, locale) end;
    return trim(a & " " & b);
}

private function rdLast(xs: text*): text => case when count(xs) = 0 then "" else last(xs) end;
private function rdBase(n: text): text => trim(rdLast(split(rdLast(split(n, "/")), chr(92))));
private function rdImgNames(names: text*): text => join(names.map(n => rdBase(n)).filter(n => n != ""), "|") & "|";

/** Seitenzahl: n Zeilen, f auf Seite 1, m je Folgeseite, p Zeilen-Aequivalent fuer den Rest nach der Liste. */
private function rdPageCount(n: number, f: number, m: number, p: number): number {
    if n <= f {
        return case when n + p <= f then 1 else 2 end;
    }
    let full = ceil((n - f) / m);
    let lastRows = (n - f) - (full - 1) * m;
    return 1 + full + (case when lastRows + p > m then 1 else 0 end);
}
private function rdRows(all: Element*, k: number, f: number, m: number): Element* =>
    case when k = 1 then take(all, f) else take(skip(all, f + (k - 2) * m), m) end;

private function rdImg(images: RdImage*, names: text*, w: text, h: text): text {
    let wanted = names.map(n => lower(rdBase(n))).filter(n => n != "");
    let hits = images.filter(i => lower(i.name) in wanted);
    if count(hits) = 0 {
        return "";
    }
    let im = first(hits);
    return "<img src='" & rdEsc(im.dataUrl) & "' alt=''" &
        (case when w = "0" then "" else " width='" & w & "'" end) &
        (case when h = "0" then "" else " height='" & h & "'" end) & ">";
}

private function rdSec(root: Element, n: text): Element* => root.getNamedChildren(n);

/** Zusatzfelder: Schlüssel einer Zeile ("ORDER_NO=1;LINE_NO=2") und zugeordneter Wert (sonst Platzhalter). */
/** Eigene Übersetzung zur Sprache des Reports: genau, sonst gleiche Grundsprache (de-AT -> de), sonst Grundtext. */
private function rdTr(lang: text, items: RdTr*, def: text): text {
    let l = lower(trim(lang));
    let exact = items.filter(x => lower(x.c) = l);
    if count(exact) > 0 {
        return first(exact).t;
    }
    let b = first(split(l, "-"));
    let near = items.filter(x => first(split(lower(x.c), "-")) = b);
    if count(near) > 0 {
        return first(near).t;
    }
    return def;
}
private function rdKey(base: Element*, keys: text*): text => join(keys.map(k => k & "=" & rdText(rdKids(base, k))), ";");
private function rdExtra(xs: RdExtra*, base: Element*, name: text, keys: text*, ph: text): text {
    let own = rdKids(base, name);
    if count(own) > 0 {
        return rdText(own);
    }
    let k = rdKey(base, keys);
    let hits = xs.filter(x => x.field = name and x.key = k);
    if count(hits) = 0 {
        return ph;
    }
    return first(hits).value;
}

private function rdContext(xmlText: text, reportId: text, locale: text, lang: text, images: RdImage*, extra: RdExtra*): RdCtx {
    let root = parse(xmlText).root;
    if right(root.name.localName, 8) != "_REQUEST" {
        return { data: [root], labels: rdSec(root, "#"), info: rdSec(root, "#"), params: rdSec(root, "#"), vars: rdSec(root, "#"), locale: locale, images: images, page: 1, pages: 1, rows: rdSec(root, "#"), extra: extra, lang: lang };
    }
    return {
        data: rdSec(root, reportId),
        labels: rdSec(root, reportId & "_TRANSLATIONS"),
        info: rdSec(root, "PROCESSING_INFO"),
        params: rdSec(root, reportId & "_DATA_ASSEMBLY_PARAMETERS"),
        vars: rdSec(root, reportId & "_ARCHIVE_VARIABLES"),
        locale: locale, images: images, page: 1, pages: 1, rows: rdSec(root, "#"), extra: extra, lang: lang
    };
}

private function rdMissing(reportKey: text, layoutName: text) {
    let msg = "IFS Report Designer: Im Modul RdReports gibt es kein Design fuer Report " & reportKey & " / Layout " & layoutName & ". Design in der Extension veroeffentlichen.";
    error msg;
}
`;

/** Text-Funktion aus einer Vorlagen-Liste; große Listen in Teilfunktionen zu je 25 Teilen. */
function textFn(name, list, out) {
  const parts = [];
  for (let i = 0; i < list.length; i += 25) parts.push(list.slice(i, i + 25));
  if (parts.length <= 1) {
    out.push(`private function ${name}(c: RdCtx): text =>\r\n    ${T(list, '    ')};\r\n`);
    return;
  }
  parts.forEach((p, i) => out.push(`private function ${name}_${i + 1}(c: RdCtx): text =>\r\n    ${T(p, '    ')};\r\n`));
  out.push(`private function ${name}(c: RdCtx): text => ${parts.map((_, i) => `${name}_${i + 1}(c)`).join(' & ')};\r\n`);
}

/** Nur die Bilder einer Vorlage (Schleifen und Bedingungen bleiben), für RdReports.images. */
function imgOnly(list) {
  const out = [];
  for (const n of list) {
    if (n.t === 'img') out.push({ t: 'imgname', names: n.cands, file: n.file });
    else if (n.body) {
      const body = imgOnly(n.body);
      if (body.length) out.push({ ...n, body });
    }
  }
  return out;
}

/** PDF-Aufruf je Seitenformat/Ausrichtung: Flow nimmt für layout nur feste Werte, keine Text-Variablen. */
export const PDF_PAGE_SIZES = ['A4', 'A3', 'A5', 'B4', 'B5'];
function pdfLayoutCases() {
  const call = (layout) => `FileSystem.convertHtmlToPdf(fileName, report.html, { css: report.css, layout: ${layout}, margin: margin })`;
  const branches = [];
  for (const o of ['portrait', 'landscape']) {
    for (const size of PDF_PAGE_SIZES) branches.push([`report.pageSize = "${size}" and report.pageOrientation = "${o}"`, call(`{ pageSize: "${size}", pageOrientation: "${o}" }`)]);
    branches.push([`report.pageSize = "Manual" and report.pageOrientation = "${o}"`, call(`{ pageSize: "Manual", pageWidth: report.pageWidth, pageHeight: report.pageHeight, pageOrientation: "${o}" }`)]);
  }
  // verschachtelt (case … else case … end end), Standard A4 hoch
  const out = branches.map(([c, v], i) => `${i ? '    else ' : 'return '}case when ${c} then ${v}`);
  out.push(`    else ${call('{ pageSize: "A4", pageOrientation: "portrait" }')}`);
  out.push('    ' + branches.map(() => 'end').join(' ') + ';');
  return out;
}

/** FlowScript-Code für einen Report (Funktion rd<N>, Bildnamen rd<N>_img). */
function reportFunctions(entry, n) {
  const { tpl } = entry;
  const fn = `rd${n}`;
  const out = [];
  const o = tpl.options;
  const l = o.layout;
  const m = o.margin;
  const result = (pagesExpr, htmlExpr = `first(${pagesExpr})`) => `{
        html: ${htmlExpr},
        pages: ${pagesExpr},
        css: ${vs(tpl.css)},
        pageSize: "${l.pageSize}", pageOrientation: "${l.pageOrientation}", pageWidth: ${l.pageWidth || 0}, pageHeight: ${l.pageHeight || 0},
        marginTop: ${m.marginTop}, marginBottom: ${m.marginBottom}, marginLeft: ${m.marginLeft}, marginRight: ${m.marginRight},
        warnings: ${vs((tpl.warnings || []).join(' | '))}
    }`;
  textFn(`${fn}_img`, imgOnly(tpl.body), out);
  const ex = tpl.extras || [];
  out.push(`private function ${fn}_extra(c: RdCtx): RdExtra* => ${ex.length ? `flatten([${ex.map((x) => `\r\n    ${E(x.src)}.map(e => { field: "${ident(x.name)}", key: rdKey([e], [${x.keys.map((k) => `"${ident(k)}"`).join(', ')}]), value: ${vs(x.ph)} })`).join(',')}\r\n])` : '[]'};\r\n`);
  const pg = tpl.paged;
  if (!pg) {
    textFn(`${fn}_body`, tpl.body, out);
    out.push(`private function ${fn}(c: RdCtx): RdResult {
    let pages = [${vs(tpl.head)} & ${fn}_body(c) & ${vs(tpl.tail)}];
    return ${result('pages')};
}
`);
    return out.join('\r\n');
  }
  // Seitenumbruch durch Flow: Seitenblöcke in EINEM HTML, getrennt durch <pagebreak /> (live geprüft 2026-12-03)
  textFn(`${fn}_h1`, pg.first.head, out);
  textFn(`${fn}_hn`, pg.next.head, out);
  textFn(`${fn}_f1`, pg.first.foot, out);
  textFn(`${fn}_fn`, pg.next.foot, out);
  const wrap = (inner) => `${vs(pg.pageOpen)} & (case when c.page = 1 then ${fn}_h1(c) else ${fn}_hn(c) end) & ${inner} & (case when c.page = 1 then ${fn}_f1(c) else ${fn}_fn(c) end) & ${vs(pg.pageClose)}`;
  const doc = `${vs(tpl.head)} & join(pages, "${PAGE_BREAK}") & ${vs(tpl.tail)}`;
  if (!pg.split) {
    textFn(`${fn}_body`, pg.body, out);
    out.push(`private function ${fn}(c: RdCtx): RdResult {
    let pages = [${wrap(`${fn}_body(c)`)}];
    return ${result('pages', doc)};
}
`);
    return out.join('\r\n');
  }
  const sp = pg.split;
  textFn(`${fn}_pre`, sp.pre, out);
  textFn(`${fn}_reopen`, sp.reopen, out);
  textFn(`${fn}_rows`, [sp.rowsBody], out);
  textFn(`${fn}_post`, sp.post, out);
  const { first: F, next: N, post: P } = pg.rows;
  out.push(`private function ${fn}_page(c: RdCtx): text =>
    ${wrap(`(case when c.page = 1 then ${fn}_pre(c) else ${fn}_reopen(c) end) & ${fn}_rows(c) & (case when c.page = c.pages then ${fn}_post(c) else ${vs(sp.close)} end)`)};
`);
  out.push(`private function ${fn}(c: RdCtx): RdResult {
    // Seitenumbruch durch Flow: ${F} Zeilen auf Seite 1, ${N} je Folgeseite
    let all = ${sp.cond ? `case when ${E(sp.cond)} then ${E(sp.src)} else c.rows end` : E(sp.src)};
    let pc = rdPageCount(count(all), ${F}, ${N}, ${P});
    let pages = range(1, pc).map(k => ${fn}_page(c with { page: k, pages: pc, rows: rdRows(all, k, ${F}, ${N}) }));
    return ${result('pages', doc)};
}
`);
  return out.join('\r\n');
}

/**
 * Modul RdReports. entries: [{ reportId, layoutName (Gateway-Layout, '' = alle), name, tpl, packed }]
 * packed: gepacktes Design (für späteres Neu-Erzeugen), steht als Kommentar im Modul.
 */
export function generateReportsModule(entries, { generatedAt = new Date().toISOString() } = {}) {
  const head = [
    '/*',
    `IFS Report Designer – erzeugter Code (Generator v${GENERATOR_VERSION}, ${generatedAt}).`,
    'Nicht von Hand ändern: Die Extension erzeugt dieses Modul aus den Designs neu.',
    'Aufruf: RdReports.render(reportKey, layoutName, xmlText, locale, images) -> RdResult (html = ganzes Dokument, Seiten mit <pagebreak /> getrennt)',
    '        RdReports.renderWith(reportKey, layoutName, xmlText, locale, language, images, extra) -> wie render, mit Sprache (eigene Übersetzungen) und zugeordneten Zusatzfeldern',
    '        RdReports.extraKeys(reportKey, layoutName, xmlText) -> Zusatzfelder je Zeile { field, key, value = Platzhalter } zum Zuordnen',
    '        RdReports.keyValue(key, "ORDER_NO") -> ein Schlüsselwert aus key',
    '        RdReports.images(reportKey, layoutName, xmlText) -> Bildnamen für RdGateway.getImages',
    ...entries.map((e) => `rd-design ${e.reportId} ${e.layoutName || '*'} ${e.name || ''}`.trim()),
    '*/',
    ...entries.map((e) => `/*rd:${e.packed || ''}*/`),
    ''
  ].join('\r\n');
  const fns = entries.map((e, i) => reportFunctions(e, i + 1)).join('\r\n');
  const dispatch = [
    '/** Wie render, mit Sprache des Reports (language aus dem Gateway, für eigene Übersetzungen) und zugeordneten Zusatzfeldern (Zeilen aus extraKeys). */',
    'function renderWith(reportKey: text, layoutName: text, xmlText: text, locale: text, language: text, images: RdImage*, extra: RdExtra*) {',
    ...entries.map((e, i) => `    if reportKey = "${ident(e.reportId)}"${e.layoutName ? ` and layoutName = ${vs(e.layoutName)}` : ''} {\r\n        return rd${i + 1}(rdContext(xmlText, "${ident(e.reportId)}", locale, language, images, extra));\r\n    }`),
    '    return rdMissing(reportKey, layoutName);',
    '}',
    '',
    '/** Bleibt unverändert für bestehende Laufzeit-Flows: Sprache aus locale, Zusatzfelder zeigen ihren Platzhalter. */',
    'function render(reportKey: text, layoutName: text, xmlText: text, locale: text, images: RdImage*) => renderWith(reportKey, layoutName, xmlText, locale, locale, images, []);',
    '',
    '/** Zusatzfelder (nicht im IFS-XML) je Zeile ihrer Ebene, mit Platzhalter. Im Laufzeit-Flow value zuordnen. */',
    'function extraKeys(reportKey: text, layoutName: text, xmlText: text): RdExtra* {',
    ...entries.map((e, i) => `    if reportKey = "${ident(e.reportId)}"${e.layoutName ? ` and layoutName = ${vs(e.layoutName)}` : ''} {\r\n        return rd${i + 1}_extra(rdContext(xmlText, "${ident(e.reportId)}", "en-US", "en", [], []));\r\n    }`),
    '    return [];',
    '}',
    '',
    '/** Ein Schlüsselwert aus einem Zusatzfeld-Schlüssel: keyValue("ORDER_NO=1;LINE_NO=2", "LINE_NO") = "2". */',
    'function keyValue(key: text, name: text): text {',
    '    let hits = split(key, ";").filter(p => left(p, len(name) + 1) = name & "=");',
    '    if count(hits) = 0 {',
    '        return "";',
    '    }',
    '    let p = first(hits);',
    '    return mid(p, len(name) + 1, len(p) - len(name) - 1);',
    '}',
    '',
    '/** Bildnamen (Logos), die der Report für dieses XML braucht. Dateien holt RdGateway.getImages. */',
    'function images(reportKey: text, layoutName: text, xmlText: text): text* {',
    ...entries.map((e, i) => `    if reportKey = "${ident(e.reportId)}"${e.layoutName ? ` and layoutName = ${vs(e.layoutName)}` : ''} {\r\n        return split(rd${i + 1}_img(rdContext(xmlText, "${ident(e.reportId)}", "en-US", "en", [], [])), "|").filter(n => n != "");\r\n    }`),
    '    return [];',
    '}',
    '',
    '/** Welche Reports dieses Modul kennt (zur Kontrolle). */',
    `function reports(): text* => [${entries.map((e) => vs(`${e.reportId}${e.layoutName ? ' / ' + e.layoutName : ''}`)).join(', ')}];`,
    ''
  ].join('\r\n');
  return head + '\r\n' + HELPERS + '\r\n' + fns + '\r\n' + dispatch;
}

/** Gepackte Designs aus einem bestehenden Modul lesen. */
export function packedDesignsOf(source) {
  return [...String(source || '').matchAll(/\/\*rd:([A-Za-z0-9+/=_-]*)\*\//g)].map((m) => m[1]).filter(Boolean);
}

// ---------- Packen (gzip + base64) ----------
export async function pack(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const cs = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  const buf = new Uint8Array(await new Response(cs).arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}
export async function unpack(b64) {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const ds = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(ds).text());
}

// ---------- Gateway-Modul ----------
// Die Anfrage-Funktionen sind wörtlich aus Novacuras Code-Gen-Modul ReportGatewayHandler übernommen
// (live in Flow genutzt). Basis-URL und Anmeldung kommen vom IFS-Connector des Script-Steps.
export function generateGatewayModule() {
  return String.raw`/*
IFS Report Designer – Gateway-Aufrufe (ReportGatewayHandler, /int/-Projection).
Basis-URL und Anmeldung kommen vom IFS-Connector des Script-Steps (Service-User mit ReportGatewayHandler).
getFullXml: Der Token (traceId) gilt nur EINMAL – nie wiederholen; bei Fehler Druck in IFS neu auslösen.
*/
open Seq;

let basePath = 'int/ifsapplications/projection/v1';

type Header = {
    Name: text,
    Value: text,
};

type IFSErrorMessage = {
    code: text?,
    message: text?,
};

type IFSError = {
    error: { code: text?, message: text?, details: IFSErrorMessage* = [] },
};

private function HandleHeaders(headers: Header* = []): {} {
    let localHeaders = headers;
    if (not headers.exists(h => h.Name == "Content-Type")):
        localHeaders = localHeaders & [new Header { Name: "Content-Type", Value: "application/json" }];
    return Record.fromMembers(localHeaders.map(h => Record.getMembers(h)).map(x => { label:str(x.value[0]), value: x.value[1] }))
}

private function HandleFailedRequest(response: text) {
    let errorResponse = JSON.deserialize<IFSError>(response)
    let errorMsg = ` + '`{errorResponse.error.message} {errorResponse.error.details.map(e => e.message).join(",")}`' + String.raw`
    error errorMsg;
}

private function HandleHTTPResponse(response: { statusCode: number, reasonPhrase: text, headers: { name: text, values: text* }*, contents: text}): text =>
     case when response.statusCode == 200 then response.contents
          when response.statusCode == 201 then response.contents
          when response.statusCode == 202 then response.statusCode
          when response.statusCode == 204 then response.statusCode
          else HandleFailedRequest(response.contents) end;

private function addBasePath(url): text {
    if url.left(1) = '/':
        return ` + '`{basePath}{url}`' + String.raw`;
    else:
        return ` + '`{basePath}/{url}`' + String.raw`;
}

private function request(url: text, headers: Header*, modifyOptions: HTTP.RequestOptions -> HTTP.RequestOptions) =>
    HTTP.request(finalUrl, modifyOptions(options with {continueOnError: true})) given {
        finalUrl = case when baseUrl is text then baseUrl & addBasePath(url)
                             else addBasePath(url)
                             end,
        baseUrl = ContextParams.get("BaseURL"),
        options = case when oidcParams is HTTP.OpenIDConnectParameters then baseOptions with { authParameters: oidcParams } else baseOptions end,
        baseOptions = {headers: HandleHeaders(headers)},
        oidcParams = ContextParams.get("OIDC")
    }

private function GetResponse(url: text, headers: Header* = []) =>
    HandleHTTPResponse(response as r with {contents: response.asText()}) given {
        response = request(url, headers, identity)
    }

private function PostResponse(url: text, body: text, headers: Header* = []): text =>
    HandleHTTPResponse(response as r with {contents: response.asText()}) given {
        response = request(url, headers, o => o with { method: "POST", body: body })
    }

type RdLob = {
    "@odata.etag": text,
    LobId: text,
};

/** Report-XML zum Druckauftrag holen. Token = traceId aus dem Gateway-Aufruf, nur EINMAL gültig. */
function getFullXml(printJobKey: number, traceId: text): text {
    let r = request("/ReportGatewayHandler.svc/GetFullXml", [], o => o with { method: "POST", body: JSON.serialize({ PrintJobId: str(printJobKey), Token: traceId }) });
    if r.statusCode = 204 {
        error "GetFullXml lieferte nichts (204): Token schon verbraucht, noch nicht gueltig oder Benutzer ohne Recht. Druck in IFS neu ausloesen.";
    }
    if r.statusCode >= 300 {
        error "GetFullXml HTTP " & str(r.statusCode) & ": " & r.asText();
    }
    let objkey = JSON.deserialize<{value: text?}>(r.asText()).value;
    if objkey = null {
        error "GetFullXml lieferte keinen Schluessel. Der Token gilt nur einmal: Druck in IFS neu ausloesen.";
    }
    return str(GetResponse("/ReportGatewayHandler.svc/Reference_XmlVirtual(Objkey='" & str(objkey) & "')/FileData"));
}

/** PDF an IFS zurückgeben: Temp-LOB anlegen, Binärdaten hochladen, Upload auslösen. */
function uploadPdf(printJobKey: number, traceId: text, dataKey: number, fileName: text, pdf: binary) {
    let lob = JSON.deserialize<RdLob>(PostResponse("/ReportGatewayHandler.svc/FndTempLobs", JSON.serialize({ CreatedByModule: "ReportGatewayHandler" })));
    let headers = [
        new Header { Name: "If-Match", Value: lob."@odata.etag" },
        new Header { Name: "Content-Type", Value: "application/octet-stream" },
        new Header { Name: "X-IFS-Content-Disposition", Value: "filename=" & base64Encode(encodeText(fileName, "utf-8")) }
    ];
    let put = request("/ReportGatewayHandler.svc/FndTempLobs(LobId='" & lob.LobId & "')/BlobData", headers, o => o with { method: "PUT", body: pdf });
    if put.statusCode >= 300 {
        error "PDF-Upload (BlobData) fehlgeschlagen: " & str(put.statusCode) & " " & put.asText();
    }
    return PostResponse("/ReportGatewayHandler.svc/Upload", JSON.serialize({ PrintJobId: str(printJobKey), CorrelationId: traceId, ResultKey: str(dataKey), PdfTempLobId: lob.LobId }));
}

// ---------- Bilder (Logos) aus ReportImagesHandling ----------
// Der Service-User des IFS-Connectors braucht Zugriff auf die Projection ReportImagesHandling.
private function rdKey(s: text): text => "'" & urlEncode(replace(s, "'", "''")) & "'";
private function rdLast(xs: text*): text => case when count(xs) = 0 then "" else last(xs) end;
private function rdMime(n: text): text {
    let e = lower(rdLast(split(n, ".")));
    return case when e = "gif" then "image/gif" when e = "jpg" then "image/jpeg" when e = "jpeg" then "image/jpeg" when e = "bmp" then "image/bmp" else "image/png" end;
}
private function rdFile(url: text): text? {
    let r = request(url, [], identity);
    return case when r.statusCode = 200 then base64Encode(r.asBinary()) else null end;
}
private function rdImageData(reportKey: text, name: text): text? {
    let own = rdFile("/ReportImagesHandling.svc/ReportImageSet(ReportId=" & rdKey(reportKey) & ",ImageName=" & rdKey(name) & ")/FileData");
    return case when own != null then own else rdFile("/ReportImagesHandling.svc/ReportLogoSet(ImageName=" & rdKey(name) & ")/FileData") end;
}
private function rdDistinct(names: text*): text* {
    let ns = names.map(n => trim(n)).filter(n => n != "");
    let low = ns.map(n => lower(n));
    return range(0, count(ns)).filter(i => not (first(skip(low, i)) in take(low, i))).map(i => first(skip(ns, i)));
}

/** Bilder holen (erst Report-Bild, dann Logo). Fehlende Bilder fehlen einfach im PDF. */
function getImages(reportKey: text, names: text*) =>
    rdDistinct(names)
        .map(n => { name: n, data: rdImageData(reportKey, n) })
        .filter(x => x.data != null)
        .map(x => { name: x.name, dataUrl: "data:" & rdMime(x.name) & ";base64," & str(x.data) });
`;
}

// ---------- Laufzeit-Flow ----------
export const GATEWAY_PARAMS = '{\r\n    traceId: text,\r\n    reportKey: text,\r\n    dataKey: number,\r\n    layoutName: text,\r\n    printJobKey: number,\r\n    language: text,\r\n    numberFormatting: text\r\n}';

/**
 * Designer-Daten des Laufzeit-Flows. modules: { reports: {id, headVersionId}, gateway: {id, headVersionId} }
 */
/** Ausdrücke für die gemeinsamen Schritte: im Laufzeit-Flow die Gateway-Parameter, in der Test-App ein Testdatensatz. */
const RUNTIME_SRC = { reportKey: 'reportKey', layoutName: 'layoutName', xml: 'reportXml', locale: 'isNullOrEmpty(numberFormatting, language)', lang: 'isNullOrEmpty(language, numberFormatting)', fileName: 'reportKey & "_" & str(dataKey) & ".pdf"' };
const TEST_SRC = { reportKey: 'rdTest.reportKey', layoutName: 'rdTest.layoutName', xml: 'rdTest.xml', locale: 'rdTest.locale', lang: 'rdTest.lang', fileName: 'rdTest.reportKey & "_Test.pdf"' };

/** Logos holen → Zusatzfelder zuordnen → HTML bauen → PDF rendern (gleich für Laufzeit-Flow und Test-App). Liefert den PDF-Step. */
function reportSteps(f, { after, ifsConnector, fileSystemConnector, src }) {
  const imgs = f.script('Logos holen', 'reportImages', [
    '// Bildnamen aus dem XML (laut Design), Dateien aus IFS ReportImagesHandling.',
    `let names = RdReports.images(${src.reportKey}, ${src.layoutName}, ${src.xml});`,
    `return RdGateway.getImages(${src.reportKey}, names);`
  ].join('\r\n'), { connector: ifsConnector, loadingMessage: 'Logos werden geholt …', after });
  const extra = f.script('Zusatzfelder zuordnen', 'reportExtra', [
    '// Zusatzfelder aus dem Designer (nicht im IFS-XML). Je Zeile ihrer Ebene: field, key, value (= Platzhalter).',
    '// key enthält die Schlüssel der Ebene, z. B. "ORDER_NO=1;LINE_NO=2"; einzelne Werte mit RdReports.keyValue(x.key, "LINE_NO").',
    '// Hier die Werte zuordnen (dieser Schritt hat den IFS-Connector), z. B.:',
    '//   return rows.map(x => x with { value: case when x.field = "MEIN_FELD" then "..." else x.value end });',
    '// Ohne Zuordnung erscheint im PDF der Platzhalter.',
    `let rows = RdReports.extraKeys(${src.reportKey}, ${src.layoutName}, ${src.xml});`,
    'return rows;'
  ].join('\r\n'), { connector: ifsConnector, loadingMessage: 'Zusatzfelder werden zugeordnet …', after: imgs });
  const html = f.script('HTML bauen', 'report', [
    '// Design aus dem Modul RdReports (in der Extension veröffentlicht). html = ganzes Dokument.',
    `return RdReports.renderWith(${src.reportKey}, ${src.layoutName}, ${src.xml}, ${src.locale}, ${src.lang}, reportImages, reportExtra);`
  ].join('\r\n'), { after: extra });
  return f.script('PDF rendern', 'pdf', [
    'open FileSystem;',
    '',
    '// Ein Aufruf: Seiten sind im HTML mit <pagebreak /> getrennt (Kopf/Fuß/Seitenzahl je Seite).',
    `let fileName = ${src.fileName};`,
    'let margin = { marginTop: report.marginTop, marginBottom: report.marginBottom, marginLeft: report.marginLeft, marginRight: report.marginRight };',
    '// Seitenformat muss ein fester Wert sein (FileSystem.LayoutType), daher je Format ein Zweig.',
    ...pdfLayoutCases()
  ].join('\r\n'), { connector: fileSystemConnector, loadingMessage: 'PDF wird gerendert …', after: html });
}

/**
 * Test-App für den Laufzeit-Flow: gleiche Schritte (Logos, RdReports.render, PDF), aber mit dem XML aus der
 * Extension statt GetFullXml (Einmal-Token) und ohne Upload. Das PDF wird im User-Step angezeigt.
 */
export function buildRuntimeTestFlow({ userId, ifsConnector, fileSystemConnector, modules, test, deterministic = false }) {
  if (!ifsConnector) throw new Error('Kein IFS-Connector gewählt.');
  if (!fileSystemConnector) throw new Error('Kein File-System-Connector gewählt.');
  if (!test || !test.xml) throw new Error('Kein Report-XML vorhanden. Im Side Panel einen Report holen (Druck auf NO_PRINTOUT).');
  const f = createFlowBuilder({ userId, deterministic });
  f.module(MODULE_REPORTS, modules.reports.id, modules.reports.headVersionId);
  f.module(MODULE_GATEWAY, modules.gateway.id, modules.gateway.headVersionId);
  const start = f.start();
  const data = f.script('Testdaten (XML aus der Extension)', 'rdTest', [
    '// Statt GetFullXml: das XML, das die Extension beim Holen des Reports bekommen hat.',
    `return { reportKey: ${vs(test.reportKey)}, layoutName: ${vs(test.layoutName || '')}, locale: ${vs(test.locale || 'en-US')}, lang: ${vs(test.lang || String(test.locale || 'en').split('-')[0])},`,
    `    xml: ${vs(test.xml)} };`
  ].join('\r\n'), { after: start });
  const pdf = reportSteps(f, { after: data, ifsConnector, fileSystemConnector, src: TEST_SRC });
  const list = f.script('Zum Anzeigen', 'testPdfs', 'return [pdf];', { after: pdf });
  const show = f.user('PDF ansehen', [f.fileGallery('Test-PDF (gleiche Schritte wie der Laufzeit-Flow)', 'testPdfs')], { after: list, buttons: [{ label: 'Fertig' }] });
  const end = f.end();
  show.buttons[0].to = end;
  show.connect();
  f.annotation([
    `IFS Report Designer – Testlauf ${test.reportKey}${test.layoutName ? ' / ' + test.layoutName : ''}`,
    'Gleiche Schritte wie der Laufzeit-Flow (Logos, RdReports.render, PDF), aber mit dem XML aus der Extension. Kein GetFullXml, kein Upload an IFS.'
  ].join('\n'), { x: 0, y: 180 }, { width: 900, height: 100 });
  return f.toDesigner();
}

export function buildRuntimeFlow({ userId, ifsConnector, fileSystemConnector, modules, deterministic = false }) {
  if (!ifsConnector) throw new Error('Kein IFS-Connector gewählt.');
  if (!fileSystemConnector) throw new Error('Kein File-System-Connector gewählt.');
  const f = createFlowBuilder({ userId, deterministic });
  f.module(MODULE_REPORTS, modules.reports.id, modules.reports.headVersionId);
  f.module(MODULE_GATEWAY, modules.gateway.id, modules.gateway.headVersionId);
  const start = f.start({ params: GATEWAY_PARAMS });
  const xml = f.script('Report-XML holen', 'reportXml', [
    '// Einmal-Token: nicht wiederholen. Bei Fehler den Druck in IFS neu auslösen.',
    'return RdGateway.getFullXml(printJobKey, traceId);'
  ].join('\r\n'), { connector: ifsConnector, loadingMessage: 'Report-XML wird geholt …', after: start });
  const pdf = reportSteps(f, { after: xml, ifsConnector, fileSystemConnector, src: RUNTIME_SRC });
  const up = f.script('PDF an IFS zurückgeben', 'upload', 'return RdGateway.uploadPdf(printJobKey, traceId, dataKey, pdf.filename, pdf.data);', { connector: ifsConnector, loadingMessage: 'PDF wird hochgeladen …', after: pdf });
  f.end({ after: up });
  f.annotation([
    'IFS Report Designer – Laufzeit-Flow (External Reports Gateway)',
    'Start-Parameter = Gateway-Aufruf von IFS. Ablauf: XML holen (Einmal-Token) → Logos holen → HTML aus Modul RdReports (Seiten mit <pagebreak />) → PDF (File System) → Upload an IFS.',
    'Designs ändern nur das Modul RdReports, dieser Flow bleibt gleich.'
  ].join('\n'), { x: 0, y: 180 }, { width: 900, height: 120 });
  return f.toDesigner();
}
