// XML-Hilfen: Report-XML vereinheitlichen und XPath 1.0 (nativ im Browser) auswerten.
//
// Das Layout (.rdl) adressiert Daten als /tns:<REPORT>_REQUEST/tns:<REPORT>/…, Beschriftungen
// als /tns:<REPORT>_REQUEST/tns:<REPORT>_TRANSLATIONS/…. "Save XML Data" liefert dagegen nur
// <REPORT> ohne Namespace und ohne Hülle. normalizeReportXml bringt beides in die Form des Layouts.

export function parseXml(text, what = 'XML') {
  const doc = new DOMParser().parseFromString(String(text).replace(/^﻿/, ''), 'application/xml');
  const err = doc.getElementsByTagName('parsererror')[0];
  if (err) throw new Error(`${what} ist nicht lesbar: ${err.textContent.slice(0, 200)}`);
  return doc;
}

export const serializeXml = (doc) => new XMLSerializer().serializeToString(doc);

export const defaultNamespace = (reportId) => `urn:ifsworld-com:${String(reportId).toLowerCase()}`;

function cloneInto(targetDoc, node, ns) {
  if (node.nodeType === 1) {
    const el = targetDoc.createElementNS(ns, node.localName);
    for (const a of Array.from(node.attributes)) {
      if (a.name === 'xmlns' || a.name.startsWith('xmlns:')) continue;
      if (a.namespaceURI) el.setAttributeNS(a.namespaceURI, a.name, a.value);
      else el.setAttribute(a.name, a.value);
    }
    for (const c of Array.from(node.childNodes)) {
      const x = cloneInto(targetDoc, c, ns);
      if (x) el.appendChild(x);
    }
    return el;
  }
  if (node.nodeType === 3 || node.nodeType === 4) return targetDoc.createTextNode(node.nodeValue);
  return null;
}

/** Liefert ein Dokument mit Wurzel <REPORT>_REQUEST im Report-Namespace. */
export function normalizeReportXml(input, { reportId, namespace } = {}) {
  const src = typeof input === 'string' ? parseXml(input, 'Report-XML') : input;
  const root = src.documentElement;
  const name = root.localName;
  const isRequest = /_REQUEST$/.test(name);
  const rid = reportId || (isRequest ? name.replace(/_REQUEST$/, '') : name);
  const ns = root.namespaceURI || namespace || defaultNamespace(rid);
  if (isRequest && root.namespaceURI === ns) return { doc: src, namespace: ns, wrapped: false, reportId: rid };
  const doc = document.implementation.createDocument(ns, `${rid}_REQUEST`, null);
  const newRoot = doc.documentElement;
  if (isRequest) for (const c of Array.from(root.childNodes)) { const x = cloneInto(doc, c, ns); if (x) newRoot.appendChild(x); }
  else newRoot.appendChild(cloneInto(doc, root, ns));
  return { doc, namespace: ns, wrapped: !isRequest, reportId: rid };
}

/** Direkte Kind-Elemente nach lokalem Namen. */
export const childrenNamed = (el, name) => Array.from(el.children).filter((c) => c.localName === name);
export const firstChild = (el, name) => Array.from(el.children).find((c) => c.localName === name) || null;

// IFS-Erweiterungsfunktionen aus dem Layout-Prozessor (vldtstr:…). Die Vorschau bildet die
// bekannten nach; unbekannte liefern "" und eine Warnung.
const EXTENSIONS = {
  pageNumber: () => '1',
  totalPages: () => '1',
  /** strCase(n, "a,b,c") → n-tes Element (ab 0) einer Komma-Liste. */
  strCase: (n, list) => String(list || '').split(',')[Number(n)] ?? '',
  upper: (s) => String(s || '').toUpperCase(),
  lower: (s) => String(s || '').toLowerCase()
};
const EXT_CALL = /([A-Za-z_][\w-]*):([A-Za-z_][\w-]*)\s*\(/g;

function xpathLiteral(s) {
  s = String(s);
  if (!s.includes("'")) return `'${s}'`;
  if (!s.includes('"')) return `"${s}"`;
  return 'concat(' + s.split("'").map((p) => `'${p}'`).join(`, "'", `) + ')';
}

/** Teilt "a, f(b, c), 'x,y'" auf oberster Ebene an Kommas. */
export function splitArgs(s) {
  const out = [];
  let depth = 0, quote = null, cur = '';
  for (const ch of s) {
    if (quote) { if (ch === quote) quote = null; cur += ch; continue; }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** XPath-Auswertung gegen ein Report-Dokument; jedes Präfix (tns:, …) zeigt auf den Report-Namespace. */
export function createEvaluator(doc, { onUnknownFunction } = {}) {
  const ns = doc.documentElement.namespaceURI;
  const resolver = { lookupNamespaceURI: (prefix) => (prefix === 'xsi' ? 'http://www.w3.org/2001/XMLSchema-instance' : ns) };
  const cache = new Map();
  const prep = (expr) => {
    let e = String(expr || '').trim();
    if (!ns) e = e.replace(/(^|[^\w:'"-])[A-Za-z_][\w.-]*:(?=[A-Za-z_*])/g, '$1');
    return e;
  };
  function compile(expr) {
    if (!cache.has(expr)) {
      try {
        cache.set(expr, { x: doc.createExpression(prep(expr), resolver) });
      } catch (err) {
        cache.set(expr, { err });
      }
    }
    const c = cache.get(expr);
    if (c.err) throw c.err;
    return c.x;
  }
  const ctxOf = (ctx) => ctx || doc.documentElement;

  /** Ersetzt Erweiterungs-Aufrufe (innerste zuerst) durch ihr Ergebnis als Literal. */
  function expand(expr, ctx) {
    let e = String(expr || '');
    for (let guard = 0; guard < 50; guard++) {
      EXT_CALL.lastIndex = 0;
      let m, last = null;
      while ((m = EXT_CALL.exec(e))) last = { index: m.index, prefix: m[1], name: m[2], open: m.index + m[0].length };
      if (!last) return e;
      let depth = 1, i = last.open, quote = null;
      for (; i < e.length && depth; i++) {
        const ch = e[i];
        if (quote) { if (ch === quote) quote = null; continue; }
        if (ch === "'" || ch === '"') quote = ch;
        else if (ch === '(') depth++;
        else if (ch === ')') depth--;
      }
      const inner = e.slice(last.open, i - 1);
      const args = splitArgs(inner).map((a) => compile(a).evaluate(ctxOf(ctx), XPathResult.STRING_TYPE, null).stringValue);
      const fn = EXTENSIONS[last.name];
      if (!fn && onUnknownFunction) onUnknownFunction(`${last.prefix}:${last.name}`);
      e = e.slice(0, last.index) + xpathLiteral(fn ? fn(...args) : '') + e.slice(i);
    }
    return e;
  }
  const hasExt = (expr) => { EXT_CALL.lastIndex = 0; return EXT_CALL.test(String(expr || '')); };
  const run = (expr, ctx, type) => compile(hasExt(expr) ? expand(expr, ctx) : expr).evaluate(ctxOf(ctx), type, null);

  return {
    doc,
    string(expr, ctx) {
      return run(expr, ctx, XPathResult.STRING_TYPE).stringValue;
    },
    boolean(expr, ctx) {
      return run(expr, ctx, XPathResult.BOOLEAN_TYPE).booleanValue;
    },
    nodes(expr, ctx) {
      const r = run(expr, ctx, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
      const out = [];
      for (let i = 0; i < r.snapshotLength; i++) out.push(r.snapshotItem(i));
      return out;
    },
    /** Erster Knoten (für Typ-Infos), sonst null. */
    node(expr, ctx) {
      try {
        const r = run(expr, ctx, XPathResult.FIRST_ORDERED_NODE_TYPE);
        return r.singleNodeValue;
      } catch {
        return null;
      }
    }
  };
}
