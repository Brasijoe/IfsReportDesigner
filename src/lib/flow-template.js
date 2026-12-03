// Design-JSON → Vorlage (Zwischenform) für die Laufzeit in Novacura Flow.
//
// Idee: Das Layout (Tabellen-Bänder, CSS 2) entsteht genau wie beim Connector-Export
// (html-export.js, Modus "template"). Statt fester Werte bleiben Platzhalter stehen:
//   { t: 'lit', s }                    fester HTML-Text
//   { t: 'val', e, fmt }               Wert eines Ausdrucks (escaped, formatiert)
//   { t: 'if', c, body }               Sichtbarkeit (visibleIf, leere Tabellen)
//   { t: 'each', src, as, body }       Wiederholung (Tabellenzeilen)
//   { t: 'last', src, as, body }       Tabellenfuß: Kontext = letzte Zeile
//   { t: 'img', cands, file, w, h }    Bild (Name aus Ausdrücken, Datei kommt zur Laufzeit)
// Ausdrücke (expr.js) werden in typisierte Knoten übersetzt, die direkt auf dem IFS-XML arbeiten
// (Elementlisten wie XPath, kein JSON nötig). Aus der Vorlage erzeugen flow-codegen.js den
// FlowScript-Code und flow-template-run.js eine JS-Ausführung für Tests und Vorschau.
import { exportConnect } from './html-export.js';
import { parse } from './expr.js';

// ---------- Daten zum Ausmessen ----------
/** Beispieldaten aus der Form: jede Liste genau eine Zeile, jedes Blatt "1". */
export function probeData(shape) {
  const walk = (s) => {
    if (!s) return '1';
    if (s.kind === 'value') return '1';
    if (s.kind === 'map') return {};
    if (s.kind === 'list') return [walk(s.item)];
    const o = {};
    for (const [k, c] of Object.entries(s.children || {})) o[k] = c.kind === 'list' && !c.collapsed ? [walk(c.item)] : walk(c);
    return o;
  };
  const out = { report: shape.reportId };
  for (const [k, s] of Object.entries(shape.children || {})) out[k] = walk(s);
  return out;
}

// ---------- Ausdrücke → typisierte Knoten ----------
// Typen: 'n' (Elementliste), 't' (Text), 'num' (Zahl), 'b' (Wahrheitswert)
const SECTIONS = ['data', 'labels', 'info', 'params'];

export function createExprCompiler({ shape, warn = () => {} }) {
  const child = (s, name) => (s && s.kind === 'object' && s.children ? s.children[name] : null);

  /** Ein Namensschritt auf einer Elementliste mit bekannter Form. */
  function kidsStep(node, s, name) {
    const c = child(s, name);
    if (c && c.kind === 'list' && c.collapsed) return { node: { k: 'kids', base: { k: 'kids', base: node, name }, name: c.xmlItem }, shape: c.item };
    if (c && c.kind === 'list') return { node: { k: 'kids', base: node, name }, shape: c.item };
    return { node: { k: 'kids', base: node, name }, shape: c };
  }

  function compile(ast, scope) {
    switch (ast.k) {
      case 'lit':
        if (typeof ast.v === 'number') return { k: 'num', v: ast.v, type: 'num' };
        if (typeof ast.v === 'boolean') return { k: 'bool', v: ast.v, type: 'b' };
        return { k: 'str', v: ast.v === null ? '' : String(ast.v), type: 't' };
      case 'path': return path(ast, scope);
      case 'call': return call(ast, scope);
      case 'not': return { k: 'not', e: toB(compile(ast.e, scope)), type: 'b' };
      case 'neg': return { k: 'neg', e: toNum(compile(ast.e, scope)), type: 'num' };
      case 'and': case 'or': return { k: ast.k, l: toB(compile(ast.l, scope)), r: toB(compile(ast.r, scope)), type: 'b' };
      case 'arith': return { k: 'arith', op: ast.op, l: toNum(compile(ast.l, scope)), r: toNum(compile(ast.r, scope)), type: 'num' };
      case 'cmp': return cmp(ast, scope);
      default: throw new Error('Unbekannter Ausdruck');
    }
  }

  function cmp(ast, scope) {
    const L = compile(ast.l, scope);
    const R = compile(ast.r, scope);
    const numeric = ['<', '<=', '>', '>='].includes(ast.op) || L.type === 'num' || R.type === 'num';
    if (numeric) return { k: 'ncmp', op: ast.op, l: toNumN(L), r: toNumN(R), type: 'b' };
    if (L.type === 'n' && R.type !== 'n') return { k: 'anycmp', op: ast.op, ns: L, v: toT(R), type: 'b' };
    if (R.type === 'n' && L.type !== 'n') return { k: 'anycmp', op: ast.op, ns: R, v: toT(L), type: 'b' };
    return { k: 'tcmp', op: ast.op, l: toT(L), r: toT(R), type: 'b' };
  }

  function path(ast, scope) {
    let node;
    let s;
    let steps = ast.steps;
    if (ast.base) {
      const b = compile(ast.base, scope);
      if (b.type !== 'n') {
        warn(`Pfad auf berechnetem Wert wird nicht unterstützt (leer)`);
        return { k: 'str', v: '', type: 't' };
      }
      node = b;
      s = b.shape || null;
    } else {
      const head = steps[0].name;
      steps = steps.slice(1);
      const top = scope.items[scope.items.length - 1];
      const alias = [...scope.items].reverse().find((x) => x.as === head);
      if (head === '$this' && top) { node = { k: 'item', v: top.v }; s = top.shape; }
      else if (top && child(top.shape, head)) {
        const r = kidsStep({ k: 'item', v: top.v }, top.shape, head);
        node = r.node; s = r.shape;
      } else if (alias) { node = { k: 'item', v: alias.v }; s = alias.shape; }
      else if (head === 'variables') {
        const name = steps[0] && steps[0].name;
        if (!name) return { k: 'str', v: '', type: 't' };
        return { k: 'var', name, type: 't' };
      } else if (SECTIONS.includes(head)) { node = { k: 'sec', name: head }; s = shape && shape.children ? shape.children[head] : null; }
      else if (head === 'report') return { k: 'str', v: shape ? shape.reportId : '', type: 't' };
      else if (top && !top.shape) { // Form unbekannt: als Feld der Zeile lesen
        node = { k: 'kids', base: { k: 'item', v: top.v }, name: head };
        s = null;
      } else {
        warn(`Unbekanntes Feld „${head}“ (leer)`);
        return { k: 'str', v: '', type: 't' };
      }
    }
    for (const st of steps) {
      if (st.name !== undefined) {
        const r = kidsStep(node, s, st.name);
        node = r.node;
        s = r.shape;
      } else if (st.filter.k === 'lit' && typeof st.filter.v === 'number') {
        node = { k: 'idx', base: node, i: st.filter.v };
      } else {
        const v = `f${scope.depth + 1}`;
        const pred = toB(compile(st.filter, { ...scope, depth: scope.depth + 1, items: [...scope.items, { v, shape: s, as: null }] }));
        node = { k: 'filter', base: node, v, pred };
      }
    }
    return { ...node, type: 'n', shape: s };
  }

  function call(ast, scope) {
    const a = ast.args.map((x) => compile(x, scope));
    const n = ast.name;
    const T = (i) => (a[i] ? toT(a[i]) : { k: 'str', v: '', type: 't' });
    switch (n) {
      case 'if': {
        const c = toB(a[0]);
        const x = a[1] || { k: 'str', v: '', type: 't' };
        const y = a[2] || { k: 'str', v: '', type: 't' };
        const type = x.type === y.type && x.type !== 'n' ? x.type : 't';
        const conv = { t: toT, num: toNum, b: toB }[type];
        return { k: 'if', c, a: conv(x), b: conv(y), type };
      }
      case 'len': return { k: 'fn', name: 'len', args: [T(0)], type: 'num' };
      case 'count': return a[0] && a[0].type === 'n' ? { k: 'count', e: a[0], type: 'num' } : { k: 'num', v: a[0] ? 1 : 0, type: 'num' };
      case 'concat': return { k: 'concat', args: a.map(toT), type: 't' };
      case 'upper': case 'lower': case 'trim': return { k: 'fn', name: n, args: [T(0)], type: 't' };
      case 'substring': return { k: 'substr', s: T(0), start: toNum(a[1] || { k: 'num', v: 1, type: 'num' }), n: a[2] ? toNum(a[2]) : null, type: 't' };
      case 'contains': return { k: 'contains', s: T(0), t: T(1), type: 'b' };
      case 'startsWith': return { k: 'starts', s: T(0), t: T(1), type: 'b' };
      case 'number': return toNum(a[0] || { k: 'str', v: '', type: 't' });
      case 'string': return T(0);
      case 'sum': return a[0] && a[0].type === 'n' ? { k: 'sum', e: a[0], type: 'num' } : toNum(a[0] || { k: 'num', v: 0, type: 'num' });
      case 'item': return { k: 'itemfn', s: T(0), i: toNum(a[1] || { k: 'num', v: 0, type: 'num' }), type: 't' };
      case 'join': return { k: 'join', sep: T(0), parts: a.slice(1).map((x) => (x.type === 'n' ? x : toT(x))), type: 't' };
      case 'coalesce': return { k: 'coalesce', args: a.map(toT), type: 't' };
      case 'empty': return { k: 'empty', e: a[0] || { k: 'str', v: '', type: 't' }, type: 'b' };
      case 'not': return { k: 'not', e: toB(a[0] || { k: 'bool', v: false, type: 'b' }), type: 'b' };
      case 'pageNumber': return { k: 'page', type: 'num' };
      case 'totalPages': return { k: 'pages', type: 'num' };
      case 'split':
        warn('split() wird in Flow als Text behandelt');
        return T(0);
      default:
        warn(`Funktion ${n}() gibt es in Flow nicht (leer)`);
        return { k: 'str', v: '', type: 't' };
    }
  }

  return {
    compile,
    /** Quelltext → Knoten; Fehler → leerer Text + Hinweis */
    expr(src, scope, want = 't') {
      let ir;
      try {
        ir = src === null || src === undefined || src === '' ? { k: 'str', v: '', type: 't' } : compile(parse(src), scope);
      } catch (e) {
        warn(`Ausdruck nicht umsetzbar: ${src} (${e.message})`);
        ir = { k: 'str', v: '', type: 't' };
      }
      return { t: toT, b: toB, num: toNum, n: (x) => x }[want](ir);
    },
    listShape(src, scope) {
      const ir = this.expr(src, scope, 'n');
      return { ir: ir.type === 'n' ? ir : null, shape: ir.shape || null };
    }
  };
}

export const toT = (x) => (x.type === 't' ? x : { k: 'totext', e: x, type: 't' });
export const toB = (x) => (x.type === 'b' ? x : { k: 'tobool', e: x, type: 'b' });
export const toNum = (x) => (x.type === 'num' ? x : { k: 'tonum', e: x, type: 'num' });
/** Zahl oder "keine Zahl" (für Vergleiche) */
const toNumN = (x) => (x.type === 'num' ? x : { k: 'tonumn', e: x, type: 'num?' });

// ---------- HTML → Vorlage ----------
const VOID = new Set(['img', 'br', 'col', 'hr', 'meta', 'input']);
const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const DROP_CLASSES = new Set(['rd-repeat', 'rd-graphic']);

function openTag(n) {
  const attrs = [];
  for (const a of Array.from(n.attributes)) {
    if (a.name.startsWith('data-')) continue;
    let v = a.value;
    if ((a.name === 'style' || a.name === 'class') && !v.trim()) continue;
    if (a.name === 'class') {
      v = v.split(/\s+/).filter((c) => c && !DROP_CLASSES.has(c)).join(' ');
      if (!v) continue;
    }
    attrs.push(`${a.name}="${escAttr(v)}"`);
  }
  return `<${n.tagName.toLowerCase()}${attrs.length ? ' ' + attrs.join(' ') : ''}>`;
}

/** Alle Elemente des Designs nach ID; Tabellenzellen nach Schlüssel "tabelle:bereich:zeile:zelle". */
function indexDesign(design) {
  const els = new Map();
  const cells = new Map();
  const rows = new Map();
  const visit = (list) => {
    for (const e of list || []) {
      if (e.id) els.set(e.id, e);
      if (e.type === 'box') visit(e.elements);
      if (e.type === 'table') {
        for (const [sec, rs] of [['header', e.header && e.header.rows], ['rows', e.rows], ['footer', e.footer && e.footer.rows]]) {
          (rs || []).forEach((r, ri) => {
            rows.set(`${e.id}:${sec}:${ri}`, r);
            (r.cells || []).forEach((c, ci) => {
              cells.set(`${e.id}:${sec}:${ri}:${ci}`, c);
              visit(c.elements);
            });
          });
        }
      }
    }
  };
  for (const a of Object.values(design.areas || {})) visit(a.elements);
  visit(design.body && design.body.elements);
  return { els, cells, rows };
}

/**
 * Design + Form → { head, tail, body: Vorlage[], css, options, warnings }.
 * shape: Form des Daten-JSON (data-json.js shapeFromModel). doc: DOM-Dokument zum Rendern.
 */
export function buildTemplate(design, shape, { doc = document, pageType = 'first', title } = {}) {
  if (!shape) throw new Error('Ohne Schema (.xsd) kann die Flow-Vorlage nicht erzeugt werden.');
  const warnings = new Set();
  const warn = (m) => warnings.add(m);
  const ex = exportConnect(design, probeData(shape), { doc, pageType, template: true, title });
  const idx = indexDesign(design);
  const cx = createExprCompiler({ shape, warn });
  let loopNo = 0;

  const wrapIf = (cond, body) => (cond ? [{ t: 'if', c: cond, body }] : body);
  const visible = (obj, scope) => (obj && obj.visibleIf && !obj.xpathVisible ? cx.expr(obj.visibleIf, scope, 'b') : null);

  function children(n, scope) {
    const out = [];
    const kids = Array.from(n.childNodes);
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (k.nodeType === 3) {
        if (k.data) out.push({ t: 'lit', s: escText(k.data) });
        continue;
      }
      if (k.nodeType !== 1) continue;
      // Wiederholte Zeilen: alle rd-repeat-Zeilen einer Tabelle bilden eine Schleife
      if (k.tagName === 'TR' && k.classList.contains('rd-repeat')) {
        const group = [k];
        while (kids[i + 1] && kids[i + 1].nodeType === 1 && kids[i + 1].classList.contains('rd-repeat')) group.push(kids[++i]);
        out.push(...repeatRows(group, scope));
        continue;
      }
      out.push(...element(k, scope));
    }
    return out;
  }

  const cellKey = (tr) => {
    const td = Array.from(tr.children).find((c) => c.dataset && c.dataset.rdCell);
    return td ? td.dataset.rdCell : null;
  };
  const tableOf = (key) => (key ? idx.els.get(key.split(':')[0]) : null);

  function repeatScope(table, scope) {
    const rep = table.repeat;
    const { ir, shape: itemShape } = cx.listShape(rep.source, scope);
    const v = `x${++loopNo}`;
    return { src: ir || { k: 'sec', name: 'none', type: 'n' }, inner: { ...scope, items: [...scope.items, { v, shape: itemShape, as: rep.as }] }, v, as: rep.as };
  }

  function repeatRows(group, scope) {
    const table = tableOf(cellKey(group[0]));
    if (!table || !table.repeat || !table.repeat.source) {
      warn('Wiederholung ohne Quelle (Zeilen einmal ausgegeben)');
      return group.flatMap((tr) => element(tr, scope));
    }
    const r = repeatScope(table, scope);
    return [{ t: 'each', src: r.src, v: r.v, body: group.flatMap((tr) => element(tr, r.inner)) }];
  }

  function element(n, scope) {
    const tag = n.tagName.toLowerCase();
    const id = n.dataset && n.dataset.rdId;
    const def = id ? idx.els.get(id) : null;
    const open = { t: 'lit', s: openTag(n) };
    const close = VOID.has(tag) ? [] : [{ t: 'lit', s: `</${tag}>` }];

    if (def && def.type === 'text') {
      if (def.xpath) warn(`Wert nicht umgesetzt: ${def.xpath}`);
      return wrapIf(visible(def, scope), [open, { t: 'val', e: cx.expr(def.value, scope, 't'), fmt: def.format || null }, ...close]);
    }
    if (def && def.type === 'image') {
      const cands = (def.sources || []).map((s) => cx.expr(s, scope, 't'));
      const w = parseFloat(n.style.width) || null;
      const h = parseFloat(n.style.height) || null;
      return wrapIf(visible(def, scope), [open, { t: 'img', cands, file: def.file || null, wPt: w, hPt: h }, ...close]);
    }
    if (def && def.type === 'table') {
      let cond = visible(def, scope);
      if (def.repeat && def.repeat.source && !def.showWhenEmpty) {
        const { ir } = cx.listShape(def.repeat.source, scope);
        if (ir) {
          const notEmpty = { k: 'tobool', e: ir, type: 'b' };
          cond = cond ? { k: 'and', l: cond, r: notEmpty, type: 'b' } : notEmpty;
        }
      }
      return wrapIf(cond, [open, ...children(n, scope), ...close]);
    }
    if (def) return wrapIf(visible(def, scope), [open, ...children(n, scope), ...close]);

    if (tag === 'thead' || tag === 'tfoot') {
      const key = n.querySelector('tr') && cellKey(n.querySelector('tr'));
      const table = tableOf(key);
      if (tag === 'tfoot' && table && table.repeat && table.repeat.source) {
        const r = repeatScope(table, scope);
        const body = [open, ...children(n, r.inner), ...close];
        const inner = [{ t: 'last', src: r.src, v: r.v, body }];
        if (!table.showFooterWhenEmpty) return [{ t: 'if', c: { k: 'tobool', e: r.src, type: 'b' }, body: inner }];
        return inner;
      }
      if (tag === 'thead' && table && table.header) return wrapIf(visible(table.header, scope), [open, ...children(n, scope), ...close]);
    }
    if (tag === 'tr') {
      const key = cellKey(n);
      const rowDef = key ? idx.rows.get(key.split(':').slice(0, 3).join(':')) : null;
      return wrapIf(visible(rowDef, scope), [open, ...children(n, scope), ...close]);
    }
    if (tag === 'td' && n.dataset && n.dataset.rdCell) {
      const c = idx.cells.get(n.dataset.rdCell);
      if (c) {
        const hasEls = (c.elements || []).length > 0;
        const content = hasEls ? children(n, scope) : c.value ? [{ t: 'val', e: cx.expr(c.value, scope, 't'), fmt: c.format || null }] : children(n, scope);
        return [open, ...wrapIf(visible(c, scope), content), ...close];
      }
    }
    return [open, ...children(n, scope), ...close];
  }

  const scope = { items: [], depth: 0 };
  const body = merge(element(ex.bodyNode, scope));
  const html = ex.html;
  const at = html.indexOf('<body>') + '<body>'.length;
  const end = html.lastIndexOf('</body>');
  return {
    reportId: shape.reportId,
    head: html.slice(0, at) + '\n',
    tail: '\n' + html.slice(end),
    body,
    css: ex.css,
    options: ex.options,
    warnings: [...ex.warnings.filter((w) => !/Bild\(er\) ohne Datei/.test(w)), ...warnings]
  };
}

/** Benachbarte lit-Stücke zusammenfassen (kleinerer Code). */
export function merge(list) {
  const out = [];
  for (let x of list) {
    if (x.t === 'val' && !x.fmt && x.e.k === 'str') x = { t: 'lit', s: escText(x.e.v).replace(/"/g, '&quot;') };
    if (x.t === 'lit' && out.length && out[out.length - 1].t === 'lit') out[out.length - 1] = { t: 'lit', s: out[out.length - 1].s + x.s };
    else if (x.body) out.push({ ...x, body: merge(x.body) });
    else out.push(x);
  }
  return out;
}
