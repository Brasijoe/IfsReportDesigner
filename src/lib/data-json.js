// IFS-Report-XML → Daten-JSON. Das ist die Datenform, mit der Designs arbeiten (und die später
// Novacura Flow aus dem Gateway-XML erzeugt). Regeln:
//   - Wurzel <REPORT>_REQUEST fällt weg; ihre Abschnitte bekommen feste Namen:
//       <REPORT>               → data
//       <REPORT>_TRANSLATIONS  → labels     (Beschriftungen)
//       PROCESSING_INFO        → info
//       <REPORT>_ARCHIVE_VARIABLES → variables  ({ NAME: VALUE })
//       <REPORT>_DATA_ASSEMBLY_PARAMETERS → params
//   - Blätter werden Strings, leere/nil-Elemente null.
//   - Wiederholte Elemente (laut .xsd) werden Arrays. Ein Behälter, der nur eine Liste enthält
//     (<ORDER_LINES><ORDER_LINE/>…</ORDER_LINES>), wird direkt zum Array: data.ORDER_LINES[0].LINE_NO
//   - Ohne Schema wird die Form aus dem XML geraten (gleichnamige Geschwister = Liste).

export const SECTION_KEYS = { data: '', labels: '_TRANSLATIONS', info: 'PROCESSING_INFO', variables: '_ARCHIVE_VARIABLES', params: '_DATA_ASSEMBLY_PARAMETERS' };

/** JSON-Schlüssel eines Abschnitts unter der _REQUEST-Wurzel. */
export function sectionKey(name, reportId) {
  if (name === reportId) return 'data';
  if (name === `${reportId}_TRANSLATIONS`) return 'labels';
  if (name === 'PROCESSING_INFO') return 'info';
  if (name === `${reportId}_ARCHIVE_VARIABLES`) return 'variables';
  if (name === `${reportId}_DATA_ASSEMBLY_PARAMETERS`) return 'params';
  return name;
}

// ---------- Form (Shape) ----------
// { kind: 'value' } | { kind: 'object', children: { key: shape }, xml: { key: xmlName } }
// | { kind: 'list', xmlItem: 'ORDER_LINE', item: shape, collapsed: bool }

function shapeOfModel(node) {
  if (!node.children || !node.children.length) return { kind: 'value' };
  if (node.children.length === 1 && node.children[0].repeat) {
    const c = node.children[0];
    return { kind: 'list', xmlItem: c.name, item: shapeOfModel({ ...c, repeat: false }), collapsed: true };
  }
  const children = {};
  for (const c of node.children) {
    children[c.name] = c.repeat ? { kind: 'list', xmlItem: c.name, item: shapeOfModel({ ...c, repeat: false }), collapsed: false } : shapeOfModel(c);
  }
  return { kind: 'object', children };
}

/** Form des Daten-JSON aus dem Schema-Modell (parseXsd). */
export function shapeFromModel(model) {
  const root = model.root;
  const reportId = root.name.replace(/_REQUEST$/, '');
  const children = {};
  for (const c of root.children || []) {
    const key = sectionKey(c.name, reportId);
    if (key === 'variables') children.variables = { kind: 'map', xml: c.name };
    else children[key] = { ...shapeOfModel(c), xmlName: c.name };
  }
  return { kind: 'object', children, reportId };
}

// ---------- Umwandlung ----------
const isNil = (el) => el.getAttribute('xsi:nil') === '1' || el.getAttribute('xsi:nil') === 'true' || el.getAttributeNS('http://www.w3.org/2001/XMLSchema-instance', 'nil') === 'true';
const kids = (el) => Array.from(el.children);

function leaf(el) {
  if (isNil(el)) return null;
  const t = el.textContent;
  return t === '' ? null : t;
}

function guess(el) {
  const cs = kids(el);
  if (!cs.length) return leaf(el);
  const names = cs.map((c) => c.localName);
  if (cs.length > 1 && names.every((n) => n === names[0])) return cs.map(guess);
  const out = {};
  const lists = new Set();
  for (const c of cs) {
    const v = guess(c);
    const n = c.localName;
    if (!(n in out)) out[n] = v;
    else {
      if (!lists.has(n)) {
        out[n] = [out[n]];
        lists.add(n);
      }
      out[n].push(v);
    }
  }
  return out;
}

function convert(el, shape) {
  if (!shape) return guess(el);
  if (shape.kind === 'value') return kids(el).length ? guess(el) : leaf(el);
  if (shape.kind === 'list') {
    // nur bei "collapsed": el ist der Behälter
    return kids(el).filter((c) => c.localName === shape.xmlItem).map((c) => convert(c, shape.item));
  }
  if (shape.kind === 'object') {
    const out = {};
    for (const [name, s] of Object.entries(shape.children)) {
      const found = kids(el).filter((c) => c.localName === name);
      if (s.kind === 'list' && !s.collapsed) out[name] = found.map((c) => convert(c, s.item));
      else out[name] = found.length ? convert(found[0], s) : s.kind === 'list' ? [] : null;
    }
    // Elemente, die das Schema nicht kennt, nicht verlieren
    for (const c of kids(el)) if (!(c.localName in shape.children) && !(c.localName in out)) out[c.localName] = guess(c);
    return out;
  }
  return guess(el);
}

function variablesMap(el) {
  const out = {};
  for (const v of kids(el)) {
    const name = kids(v).find((c) => c.localName === 'NAME');
    const val = kids(v).find((c) => c.localName === 'VALUE');
    if (name) out[name.textContent] = val ? leaf(val) : null;
  }
  return out;
}

/** Report-XML (normalisiertes Dokument mit _REQUEST-Wurzel) → Daten-JSON. */
export function xmlToJson(doc, shape) {
  const root = doc.documentElement;
  const reportId = (shape && shape.reportId) || root.localName.replace(/_REQUEST$/, '');
  const out = { report: reportId };
  for (const sec of kids(root)) {
    const key = sectionKey(sec.localName, reportId);
    if (key === 'variables') {
      out.variables = variablesMap(sec);
      continue;
    }
    const s = shape && shape.children[key];
    out[key] = convert(sec, s);
  }
  for (const k of ['data', 'labels', 'info', 'variables']) if (!(k in out)) out[k] = k === 'variables' ? {} : null;
  return out;
}

/** Alle Pfade im Daten-JSON (für Feldauswahl): [{ path, sample, list }] */
export function listPaths(json, { max = 3000 } = {}) {
  const out = [];
  function walk(v, path) {
    if (out.length >= max) return;
    if (Array.isArray(v)) {
      out.push({ path, list: true, sample: `${v.length} Einträge` });
      if (v.length) walk(v[0], path + '[]');
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
    } else out.push({ path, sample: v === null ? '' : String(v) });
  }
  walk(json, '');
  return out.filter((p) => p.path && p.path !== 'report');
}
