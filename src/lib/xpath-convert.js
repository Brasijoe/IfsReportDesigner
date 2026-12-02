// XPath aus IFS-Layouts (.rdl) → Ausdruck der Design-JSON-Sprache (expr.js).
//
// Grundidee: Jeder XPath-Pfad wird erst zu einem absoluten XML-Pfad aufgelöst (Kontext = aktuelle
// Wiederholung), dann über die Datenform (data-json.js) auf JSON-Schlüssel abgebildet:
//   /tns:R_REQUEST/tns:R/tns:ORDER_NO                         → data.ORDER_NO
//   ../../../tns:R_TRANSLATIONS/…/ORDER_LINE/CATALOG_NO        → labels.….ORDER_LINE.CATALOG_NO
//   tns:LINE_NO (in Wiederholung ORDER_LINE)                   → LINE_NO
//   ../../CURR_CODE (in ORDER_LINE, zeigt auf R/CURR_CODE)     → data.CURR_CODE
//   …/R_ARCHIVE_VARIABLES/VARIABLE[NAME='rhSysLogo']/VALUE     → variables.rhSysLogo
//   count(MEDIA_OBJECTS/MEDIA_OBJECT[ITEM_ID!=''])             → count(MEDIA_OBJECTS[ITEM_ID != ''])
//   vldtstr:strCase(2, …/PAGE_FOOTER_TITLES)                   → item(labels.….PAGE_FOOTER_TITLES, 2)
// Was nicht umsetzbar ist, wirft einen Fehler; der Import vermerkt das am Element.
import { sectionKey } from './data-json.js';
import { quote } from './expr.js';

// ---------- XPath-Teilmenge parsen ----------
const TOK = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|('[^']*'|"[^"]*")|(\.\.|\/\/|!=|<=|>=|[/()[\],=<>+\-*|@.])|([A-Za-z_][\w.-]*(?::[A-Za-z_*][\w.-]*)?))/y;

function tokenize(src) {
  const out = [];
  let pos = 0;
  const s = String(src);
  while (pos < s.length) {
    if (/^\s*$/.test(s.slice(pos))) break;
    TOK.lastIndex = pos;
    const m = TOK.exec(s);
    if (!m) throw new Error(`XPath: unerwartetes Zeichen "${s.slice(pos, pos + 8)}"`);
    pos = TOK.lastIndex;
    if (m[1] !== undefined) out.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ t: 'str', v: m[2].slice(1, -1) });
    else if (m[3] !== undefined) out.push({ t: 'op', v: m[3] });
    else out.push({ t: 'name', v: m[4] });
  }
  out.push({ t: 'eof' });
  return out;
}

const local = (qname) => qname.replace(/^[^:]*:/, '');

export function parseXPath(src) {
  const T = tokenize(src);
  let i = 0;
  const isOp = (v) => T[i].t === 'op' && T[i].v === v;
  const isWord = (v) => T[i].t === 'name' && T[i].v === v;
  const expect = (v) => {
    if (!isOp(v)) throw new Error(`XPath: "${v}" erwartet`);
    i++;
  };
  const bin = (next, ops, words = []) => () => {
    let l = next();
    for (;;) {
      const t = T[i];
      const op = t.t === 'op' && ops.includes(t.v) ? t.v : t.t === 'name' && words.includes(t.v) ? t.v : null;
      if (!op) return l;
      i++;
      l = { k: 'bin', op, l, r: next() };
    }
  };
  const unary = () => {
    if (isOp('-')) { i++; return { k: 'neg', e: unary() }; }
    return union();
  };
  const union = () => {
    let l = pathExpr();
    while (isOp('|')) { i++; l = { k: 'union', l, r: pathExpr() }; }
    return l;
  };
  const mul = bin(unary, ['*'], ['div', 'mod']);
  const add = bin(mul, ['+', '-']);
  const rel = bin(add, ['<', '<=', '>', '>=']);
  const eq = bin(rel, ['=', '!=']);
  const and = bin(eq, [], ['and']);
  const or = bin(and, [], ['or']);

  function preds() {
    const ps = [];
    while (isOp('[')) { i++; ps.push(or()); expect(']'); }
    return ps;
  }
  function step() {
    const t = T[i];
    if (isOp('..')) { i++; return { axis: 'parent' }; }
    if (isOp('.')) { i++; return { axis: 'self', preds: preds() }; }
    if (isOp('@')) {
      i++;
      const n = T[i++];
      return { axis: 'attr', name: local(n.v) };
    }
    if (isOp('*')) { i++; return { axis: 'child', name: '*', preds: preds() }; }
    if (t.t === 'name') {
      i++;
      if (isOp('(')) {
        // Knotentest text() / node()
        i++;
        expect(')');
        return { axis: 'self', test: t.v, preds: [] };
      }
      return { axis: 'child', name: local(t.v), preds: preds() };
    }
    throw new Error('XPath: Pfadschritt erwartet');
  }
  function steps(first) {
    const out = first ? [first] : [];
    while (isOp('/') || isOp('//')) {
      if (isOp('//')) throw new Error('XPath: "//" wird nicht unterstützt');
      i++;
      out.push(step());
    }
    return out;
  }
  function pathExpr() {
    const t = T[i];
    if (isOp('/')) {
      i++;
      if (T[i].t === 'eof' || (T[i].t === 'op' && ![ '.', '..', '@', '*'].includes(T[i].v))) return { k: 'path', abs: true, steps: [] };
      return { k: 'path', abs: true, steps: steps(step()) };
    }
    if (isOp('//')) throw new Error('XPath: "//" wird nicht unterstützt');
    if (t.t === 'num') { i++; return { k: 'num', v: t.v }; }
    if (t.t === 'str') { i++; return { k: 'str', v: t.v }; }
    if (isOp('(')) {
      i++;
      const e = or();
      expect(')');
      const ps = preds();
      if (ps.length || isOp('/')) throw new Error('XPath: Filter auf geklammerten Ausdruck nicht unterstützt');
      return e;
    }
    if (t.t === 'name' && T[i + 1].t === 'op' && T[i + 1].v === '(' && !['text', 'node'].includes(t.v)) {
      i += 2;
      const args = [];
      if (!isOp(')')) {
        args.push(or());
        while (isOp(',')) { i++; args.push(or()); }
      }
      expect(')');
      if (isOp('/') || isOp('[')) throw new Error('XPath: Pfad nach Funktionsaufruf nicht unterstützt');
      return { k: 'call', name: t.v, fn: local(t.v), args };
    }
    return { k: 'path', abs: false, steps: steps(step()) };
  }
  const ast = or();
  if (T[i].t !== 'eof') throw new Error(`XPath: unerwartet "${T[i].v}"`);
  return ast;
}

// ---------- Umsetzung ----------
const IDENT = /^[A-Za-z_][\w]*$/;

/**
 * Konverter für ein Layout. shape = Datenform (shapeFromModel), reportId = Report-ID.
 * Ein Scope beschreibt eine Wiederholung: { xml: ['R_REQUEST','R','ORDER_LINES','ORDER_LINE'], as: 'ORDER_LINE' }.
 */
export function createXPathConverter({ shape, reportId }) {
  const rootName = `${reportId}_REQUEST`;

  /** XML-Schritte (ab Wurzel, inkl. Filter) → JSON-Segmente; je XML-Tiefe die Anzahl Segmente davor. */
  function mapToJson(xsteps, convertPred) {
    if (!xsteps.length || xsteps[0].name !== rootName) throw new Error(`Pfad außerhalb von ${rootName}`);
    const segs = [];
    const segCountAtDepth = [0, 0]; // Tiefe 1 = Wurzel
    if (xsteps.length === 1) return { segs, segCountAtDepth, root: true };
    const sec = xsteps[1];
    const key = sectionKey(sec.name, reportId);
    let s = shape && shape.children ? shape.children[key] : undefined;
    if (key === 'variables') {
      // VARIABLE[NAME='x']/VALUE → variables.x
      const v = xsteps[2];
      const val = xsteps[3];
      if (xsteps.length === 2) return { segs: [{ key: 'variables', preds: [] }], segCountAtDepth: [0, 0, 0], root: false };
      const p = v && v.preds && v.preds[0];
      const lit = p && p.k === 'bin' && p.op === '=' && p.l.k === 'path' && !p.l.abs && p.l.steps.length === 1 && p.l.steps[0].name === 'NAME' && p.r.k === 'str' ? p.r.v : null;
      if (v && v.name === 'VARIABLE' && v.preds.length === 1 && lit && IDENT.test(lit) && val && val.name === 'VALUE' && xsteps.length === 4 && !val.preds.length) {
        return { segs: [{ key: 'variables', preds: [] }, { key: lit, preds: [] }], segCountAtDepth: [0, 0, 1, 1, 2], root: false };
      }
      throw new Error('Archiv-Variable nur als VARIABLE[NAME=\'…\']/VALUE umsetzbar');
    }
    segs.push({ key, preds: (sec.preds || []).map((p) => convertPred(p, 2)) });
    segCountAtDepth.push(segs.length);
    // Sektion selbst: Liste (collapsed)?
    for (let d = 2; d < xsteps.length; d++) {
      const st = xsteps[d];
      const preds = (st.preds || []).map((p) => convertPred(p, d + 1));
      if (s && s.kind === 'list' && s.collapsed) {
        if (st.name !== s.xmlItem) throw new Error(`Erwartet ${s.xmlItem}, gefunden ${st.name}`);
        segs[segs.length - 1].preds.push(...preds);
        s = s.item;
      } else {
        const c = s && s.kind === 'object' ? s.children[st.name] : undefined;
        if (!IDENT.test(st.name)) throw new Error(`Name ${st.name} nicht als JSON-Schlüssel nutzbar`);
        segs.push({ key: st.name, preds });
        s = c && c.kind === 'list' && !c.collapsed ? c.item : c;
      }
      segCountAtDepth.push(segs.length);
    }
    return { segs, segCountAtDepth, root: false };
  }

  const segText = (segs) => segs.map((g, i) => (i ? '.' : '') + g.key + g.preds.map((p) => `[${p}]`).join('')).join('');

  /**
   * Pfad-AST → JSON-Ausdruck. ctx = XML-Schritte des Kontextknotens (ab Wurzel),
   * scopes = Wiederholungen von außen nach innen (+ Filter-Zeilen), jede { depth, as, top }.
   */
  function convertPath(node, ctx, scopes) {
    let cur = node.abs ? [] : ctx.map((n) => ({ name: n.name, preds: [] }));
    let minDepth = node.abs ? 0 : cur.length;
    const steps = node.steps;
    if (node.abs && !steps.length) throw new Error('"/" allein nicht umsetzbar');
    for (const st of steps) {
      if (st.axis === 'parent') {
        cur = cur.slice(0, -1);
        minDepth = Math.min(minDepth, cur.length);
        if (!cur.length) throw new Error('Pfad verlässt das Dokument');
      } else if (st.axis === 'self') {
        if (st.test && st.test !== 'text' && st.test !== 'node') throw new Error(`Knotentest ${st.test}() nicht unterstützt`);
        if (st.preds && st.preds.length) throw new Error('Filter auf "." nicht unterstützt');
      } else if (st.axis === 'attr') {
        throw new Error('Attribute (@) nicht unterstützt');
      } else {
        if (st.name === '*') throw new Error('"*" nicht unterstützt');
        cur = [...cur, { name: st.name, preds: st.preds || [], fresh: true }];
      }
    }
    // Filter werden mit dem gefilterten Knoten als Kontext umgesetzt.
    const xmlNames = cur.map((c) => c.name);
    const convertPred = (p, depth) => {
      if (p.k === 'num') return String(p.v - 1);
      const predCtx = cur.slice(0, depth).map((c) => ({ name: c.name }));
      return convert(p, predCtx, [...scopes.map((s) => ({ ...s, top: false })), { depth, as: null, top: true, xml: xmlNames.slice(0, depth) }]);
    };
    const freshPreds = cur.map((c) => (c.fresh ? c.preds : []));
    const m = mapToJson(cur.map((c, i) => ({ name: c.name, preds: freshPreds[i] })), convertPred);
    // Verankert in einer Wiederholung? (Pfad bleibt unterhalb ihrer Zeile)
    let anchor = null;
    for (let k = scopes.length - 1; k >= 0; k--) {
      const sc = scopes[k];
      if (sc.depth <= minDepth && sc.depth <= cur.length && sc.xml.every((n, i) => xmlNames[i] === n)) {
        anchor = sc;
        break;
      }
    }
    if (m.root) throw new Error('Wurzelknoten selbst nicht umsetzbar');
    if (anchor) {
      const rest = m.segs.slice(m.segCountAtDepth[anchor.depth]);
      if (anchor.top) return rest.length ? segText(rest) : '$this';
      if (!anchor.as) throw new Error('Bezug auf äußere Filterzeile nicht umsetzbar');
      return rest.length ? `${anchor.as}.${segText(rest)}` : anchor.as;
    }
    return segText(m.segs);
  }

  const FN = {
    concat: (a) => `concat(${a.join(', ')})`,
    count: (a) => `count(${a[0]})`,
    'string-length': (a) => `len(${a[0] ?? '$this'})`,
    sum: (a) => `sum(${a[0]})`,
    'normalize-space': (a) => `trim(${a[0] ?? '$this'})`,
    contains: (a) => `contains(${a[0]}, ${a[1]})`,
    'starts-with': (a) => `startsWith(${a[0]}, ${a[1]})`,
    substring: (a) => `substring(${a.join(', ')})`,
    not: (a) => `!(${a[0]})`,
    string: (a) => `string(${a[0] ?? '$this'})`,
    number: (a) => `number(${a[0] ?? '$this'})`,
    true: () => 'true',
    false: () => 'false',
    boolean: (a) => `!empty(${a[0]})`,
    'upper-case': (a) => `upper(${a[0]})`,
    'lower-case': (a) => `lower(${a[0]})`,
    // IFS-Erweiterungen (vldtstr:…)
    upper: (a) => `upper(${a[0]})`,
    lower: (a) => `lower(${a[0]})`,
    strCase: (a) => `item(${a[1]}, ${a[0]})`,
    pageNumber: () => 'pageNumber()',
    totalPages: () => 'totalPages()'
  };
  const PREC = { or: 1, and: 2, '=': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, div: 6, mod: 6 };
  const OPMAP = { or: '||', and: '&&', '=': '==', div: '/', mod: '%' };

  function convert(node, ctx, scopes, parentPrec = 0) {
    switch (node.k) {
      case 'num': return String(node.v);
      case 'str': return quote(node.v);
      case 'neg': return `-${convert(node.e, ctx, scopes, 7)}`;
      case 'path': return convertPath(node, ctx, scopes);
      case 'union': throw new Error('"|" (Vereinigung) nicht unterstützt');
      case 'call': {
        const f = FN[node.fn];
        if (!f) throw new Error(`Funktion ${node.name}() nicht unterstützt`);
        return f(node.args.map((a) => convert(a, ctx, scopes, 0)));
      }
      case 'bin': {
        const p = PREC[node.op];
        const s = `${convert(node.l, ctx, scopes, p)} ${OPMAP[node.op] || node.op} ${convert(node.r, ctx, scopes, p + 1)}`;
        return p < parentPrec ? `(${s})` : s;
      }
      default: throw new Error('XPath-Ausdruck nicht unterstützt');
    }
  }

  /** XPath (String) → Ausdruck. ctx: XML-Namen des Kontextknotens ab Wurzel. */
  function toExpr(xpath, ctxNames, scopes = []) {
    const ast = parseXPath(String(xpath).trim());
    return convert(ast, ctxNames.map((n) => ({ name: n })), scopes.map((s) => ({ ...s, top: false })).map((s, i, a) => (i === a.length - 1 ? { ...s, top: true } : s)));
  }

  /** Wiederholung: XPath der Zeilen → { source, as, xml (Zeilenknoten ab Wurzel) }. */
  function repeatOf(xpath, ctxNames, scopes = []) {
    const ast = parseXPath(String(xpath).trim());
    if (ast.k !== 'path') throw new Error('Wiederholung muss ein Pfad sein');
    const source = toExpr(xpath, ctxNames, scopes);
    // XML-Pfad der Zeile bestimmen
    let cur = ast.abs ? [] : [...ctxNames];
    for (const st of ast.steps) {
      if (st.axis === 'parent') cur = cur.slice(0, -1);
      else if (st.axis === 'child') cur = [...cur, st.name];
    }
    return { source, as: cur[cur.length - 1], xml: cur };
  }

  return { toExpr, repeatOf, rootNames: [rootName] };
}
