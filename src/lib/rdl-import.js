// IFS-Layout (.rdl) → Design-JSON (rd-design/1). Generisch: nur die .rdl-Elemente zählen,
// kein Report ist hier bekannt. Die .rdl bleibt unverändert die Quelle; das Design ist eine Kopie,
// die der Editor bearbeitet und die später in Flow gespeichert wird.
import { readProps, propsToStyle, len, readNumberFormat, readDateFormat } from './rdl-render.js';
import { createXPathConverter } from './xpath-convert.js';
import { quote } from './expr.js';

export const DESIGN_FORMAT = 'rd-design/1';

const kids = (el, name) => Array.from(el.children).filter((c) => !name || c.localName === name);
const kid = (el, name) => Array.from(el.children).find((c) => c.localName === name) || null;
const text = (el, name) => {
  const k = el && kid(el, name);
  return k ? k.textContent.trim() : null;
};
const clean = (o) => {
  const out = {};
  for (const [k, v] of Object.entries(o || {})) if (v !== null && v !== undefined && v !== '' && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) out[k] = v;
  return out;
};

function boxOf(p) {
  return clean({ left: len(p.left), top: len(p.top), width: len(p.width), height: len(p.height) });
}

function formatOf(el) {
  const nf = readNumberFormat(el);
  if (nf) {
    const f = clean({ ...nf, currency: nf.currency || null });
    return { type: 'number', ...f };
  }
  const df = readDateFormat(el);
  if (df) return { type: 'datetime', ...clean(df) };
  return null;
}

/**
 * @param layoutDoc  geparste .rdl
 * @param shape      Datenform (shapeFromModel aus dem .xsd)
 * @returns { design, warnings: [{ id, where, xpath, error }] , stats }
 */
export function importRdl(layoutDoc, { shape, reportId: rid, layoutName = null } = {}) {
  const root = layoutDoc.documentElement;
  if (root.localName !== 'report-layout') throw new Error(`Kein IFS-Report-Layout (Wurzel <${root.localName}>).`);
  const rp = readProps(root);
  const reportId = rid || rp['report-id'] || (shape && shape.reportId);
  if (!reportId) throw new Error('Report-ID unbekannt.');
  const conv = createXPathConverter({ shape, reportId });
  const rootCtx = [`${reportId}_REQUEST`];
  const warnings = [];
  const stats = { elements: 0, expressions: 0, converted: 0 };
  let seq = 0;
  const nextId = () => `e${++seq}`;

  function expr(xpath, where, ctx, scopes, id) {
    if (!xpath) return null;
    stats.expressions++;
    try {
      const e = conv.toExpr(xpath, ctx, scopes);
      stats.converted++;
      return e;
    } catch (err) {
      warnings.push({ id, where, xpath, error: err.message });
      return undefined; // = nicht umsetzbar
    }
  }

  /** Bedingung der <conditions><visible>; ergänzt el.visibleIf oder el.xpathVisible. */
  function visibleInto(target, el, ctx, scopes, id) {
    const c = kid(el, 'conditions');
    const x = c && text(c, 'visible');
    if (!x) return;
    const e = expr(x, 'Bedingung', ctx, scopes, id);
    if (e === undefined) target.xpathVisible = x;
    else target.visibleIf = e;
  }

  function textField(el, ctx, scopes, inherited) {
    const id = nextId();
    const p = readProps(el);
    const data = text(el, 'data');
    const out = { id, type: 'text' };
    if (data) {
      const e = expr(data, 'Wert', ctx, scopes, id);
      if (e === undefined) {
        out.value = null;
        out.xpath = data;
      } else out.value = e;
    } else out.value = quote(p.text || '');
    const box = boxOf(p);
    if (Object.keys(box).length) out.box = box;
    const style = propsToStyle(p, { skipBox: true });
    if (Object.keys(style).length) out.style = style;
    const fmt = formatOf(el) || inherited || null;
    if (fmt) out.format = fmt;
    visibleInto(out, el, ctx, scopes, id);
    return out;
  }

  function graphic(el, ctx, scopes) {
    const id = nextId();
    const p = readProps(el);
    const out = { id, type: 'image' };
    const sources = [];
    for (const k of ['runtime_path', 'fallback_path']) {
      if (!p[k]) continue;
      const e = expr(p[k], 'Bildquelle', ctx, scopes, id);
      if (e !== undefined && e) sources.push(e);
    }
    if (sources.length) out.sources = sources;
    if (p.src) out.file = String(p.src).split(/[\\/]/).pop().trim();
    if (p.dynamic_image_on_DB === 'true') {
      out.fromDatabase = true;
      if (p.image_bind_variable) out.bind = p.image_bind_variable;
    }
    const box = boxOf(p);
    if (Object.keys(box).length) out.box = box;
    const style = propsToStyle(p, { skipBox: true });
    if (Object.keys(style).length) out.style = style;
    visibleInto(out, el, ctx, scopes, id);
    return out;
  }

  function line(el, ctx, scopes) {
    const id = nextId();
    const p = readProps(el);
    const out = { id, type: 'line' };
    const box = boxOf(p);
    delete box.height;
    if (Object.keys(box).length) out.box = box;
    const style = propsToStyle(p, { skipBox: true });
    if (!style.borderTop) style.borderTop = `${len(p['border-top-width']) || '0.5pt'} solid currentColor`;
    out.style = style;
    visibleInto(out, el, ctx, scopes, id);
    return out;
  }

  function container(el, ctx, scopes) {
    const id = nextId();
    const p = readProps(el);
    const out = { id, type: 'box' };
    const box = boxOf(p);
    if (Object.keys(box).length) out.box = box;
    const style = propsToStyle(p, { skipBox: true });
    if (Object.keys(style).length) out.style = style;
    visibleInto(out, el, ctx, scopes, id);
    out.elements = elements(el, ctx, scopes);
    return out;
  }

  function cell(el, ctx, scopes) {
    const p = readProps(el);
    const out = {};
    const span = Number(p['number-columns-spanned'] || 1);
    if (span > 1) out.span = span;
    const style = propsToStyle(p, { skipBox: true });
    if (Object.keys(style).length) out.style = style;
    visibleInto(out, el, ctx, scopes, null);
    const fmt = formatOf(el);
    out.elements = elements(el, ctx, scopes, fmt);
    const data = text(el, 'data');
    if (!out.elements.length && data && !kid(el, 'text-field')) {
      const e = expr(data, 'Zellwert', ctx, scopes, null);
      if (e === undefined) out.xpath = data;
      else out.value = e;
      if (fmt) out.format = fmt;
    }
    return out;
  }

  function rows(sectionEl, ctx, scopes) {
    return kids(sectionEl, 'table-row').map((re) => {
      const p = readProps(re);
      const out = {};
      if (len(p.height)) out.height = len(p.height);
      const style = propsToStyle(p, { skipBox: true });
      if (Object.keys(style).length) out.style = style;
      if (p['break-after'] === 'page' || p['page-break'] === 'true' || p['break-before'] === 'page') out.pageBreak = true;
      visibleInto(out, re, ctx, scopes, null);
      out.cells = kids(re, 'table-cell').map((c) => cell(c, ctx, scopes));
      return out;
    });
  }

  function table(el, ctx, scopes) {
    const id = nextId();
    const p = readProps(el);
    const out = { id, type: 'table' };
    const box = clean({ left: len(p.left), top: len(p.top) });
    if (Object.keys(box).length) out.box = box;
    const style = propsToStyle({ ...p, left: null, top: null, width: null, height: null }, { skipBox: true });
    if (Object.keys(style).length) out.style = style;
    visibleInto(out, el, ctx, scopes, id);
    const cols = kids(el, 'table-column').map((c) => len(readProps(c).width));
    if (cols.length) out.columns = cols;
    if (p['show-table-when-empty'] === 'true') out.showWhenEmpty = true;
    if (p['show-footer-when-empty'] === 'true') out.showFooterWhenEmpty = true;

    const header = kid(el, 'table-header');
    if (header) {
      out.header = { rows: rows(header, ctx, scopes) };
      visibleInto(out.header, header, ctx, scopes, id);
    }
    const body = kid(el, 'table-body');
    const data = body && text(body, 'data');
    let bodyCtx = ctx;
    let bodyScopes = scopes;
    if (data) {
      try {
        stats.expressions++;
        const r = conv.repeatOf(data, ctx, scopes);
        stats.converted++;
        out.repeat = { source: r.source, as: r.as };
        bodyCtx = r.xml;
        bodyScopes = [...scopes, { xml: r.xml, depth: r.xml.length, as: r.as }];
      } catch (err) {
        warnings.push({ id, where: 'Wiederholung', xpath: data, error: err.message });
        out.repeat = { source: null, as: 'ROW', xpath: data };
      }
    }
    out.rows = body ? rows(body, bodyCtx, bodyScopes) : [];
    const footer = kid(el, 'table-footer');
    if (footer) out.footer = { rows: rows(footer, bodyCtx, bodyScopes) };
    return out;
  }

  function node(el, ctx, scopes, fmt) {
    stats.elements++;
    switch (el.localName) {
      case 'text-field': return textField(el, ctx, scopes, fmt);
      case 'table': return table(el, ctx, scopes);
      case 'container': return container(el, ctx, scopes);
      case 'external-graphic': return graphic(el, ctx, scopes);
      case 'line-horizontal': return line(el, ctx, scopes);
      default: {
        const id = nextId();
        warnings.push({ id, where: 'Element', xpath: null, error: `<${el.localName}> wird nicht unterstützt` });
        return { id, type: 'unknown', tag: el.localName };
      }
    }
  }

  const SKIP = new Set(['properties', 'conditions', 'data', 'number-format', 'datetime-format', 'history']);
  function elements(parent, ctx, scopes, fmt) {
    const out = [];
    for (const c of kids(parent)) {
      if (SKIP.has(c.localName)) continue;
      out.push(node(c, ctx, scopes, fmt));
    }
    return out;
  }

  // Bereiche (Kopf/Fuß) und Seiten
  const areas = {};
  for (const a of kids(root, 'static-area')) {
    const p = readProps(a);
    const aid = p.id || `area${Object.keys(areas).length + 1}`;
    areas[aid] = clean({ height: len(p.height), elements: elements(a, rootCtx, []) });
    if (!areas[aid].elements) areas[aid].elements = [];
  }
  const bodyEl = kid(root, 'page-body');
  const body = { elements: bodyEl ? elements(bodyEl, rootCtx, []) : [] };
  const pages = {};
  for (const pg of kids(root, 'page')) {
    const type = readProps(pg)['page-type'] || 'first';
    const refs = kids(pg, 'reference').map((r) => readProps(r).id).filter(Boolean);
    pages[type] = refs.includes('page-body') ? refs : [...refs, 'page-body'];
  }
  if (!Object.keys(pages).length) pages.first = [...Object.keys(areas), 'page-body'];

  const design = {
    format: DESIGN_FORMAT,
    report: clean({ id: reportId, title: rp['report-title'] || null }),
    source: clean({ layout: layoutName, schema: rp.schema || null, importedAt: new Date().toISOString() }),
    page: clean({
      width: len(rp.width) || '21cm',
      height: len(rp.height) || '29.7cm',
      margin: clean({ top: len(rp['margin-top']), right: len(rp['margin-right']), bottom: len(rp['margin-bottom']), left: len(rp['margin-left']) }),
      fontFamily: rp['font-family'] || null,
      fontSize: len(rp['font-size'])
    }),
    pages,
    areas,
    body
  };
  return { design, warnings, stats };
}
