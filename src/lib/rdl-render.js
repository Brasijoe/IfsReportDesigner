// Generischer Renderer: IFS-Report-Layout (.rdl, IFS-eigenes XML, Basis für XSL-FO) → HTML.
//
// Unterstützt die Elemente, die IFS-Standardlayouts verwenden:
//   report-layout/properties (Seitengröße, Ränder, Schrift), page + reference (Seitenaufbau),
//   static-area (Kopf/Fuß, absolut positioniert), page-body (Fließbereich), container,
//   table / table-column / table-header / table-body (mit <data> = Wiederholung über XPath) /
//   table-footer / table-row / table-cell (colspan), text-field (<data> = XPath-Ausdruck),
//   external-graphic (Platzhalter), line-horizontal, conditions/visible (XPath-Bedingung),
//   number-format, datetime-format.
// Nichts hier kennt einen bestimmten Report: Daten kommen ausschließlich über XPath aus dem XML.
import { formatNumber, formatDateTime } from './format.js';

const UNIT = /^-?\d*\.?\d+(cm|mm|in|pt|px|pc|em|%)?$/;
const kids = (el, name) => Array.from(el.children).filter((c) => !name || c.localName === name);
const kid = (el, name) => Array.from(el.children).find((c) => c.localName === name) || null;
const text = (el, name) => {
  const k = el && kid(el, name);
  return k ? k.textContent.trim() : null;
};

/** <properties> als einfaches Objekt. */
export function readProps(el) {
  const p = el && kid(el, 'properties');
  const out = {};
  if (p) for (const c of kids(p)) out[c.localName] = c.textContent.trim();
  return out;
}

export function len(v) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  if (!UNIT.test(s)) return null;
  if (/^-/.test(s)) return null; // negative Höhen (z. B. -0.026458cm) = automatisch
  return /[a-z%]$/.test(s) ? s : s + 'pt';
}

export function readNumberFormat(el) {
  const nf = el && kid(el, 'number-format');
  if (!nf) return null;
  const v = (n) => text(nf, n);
  return {
    groupSize: v('group-size'), minInt: v('min-int'), minFrac: v('min-frac'), maxFrac: v('max-frac'),
    negNumFormat: v('neg-num-format'), negSign: v('neg-sign'), groupSymbol: v('group-symbol'),
    decimalSymbol: v('decimal-symbol'), currency: v('currency') === 'true'
  };
}

export function readDateFormat(el) {
  const df = el && kid(el, 'datetime-format');
  if (!df) return null;
  return { dateFormat: text(df, 'date-format'), timeFormat: text(df, 'time-format') };
}

/** CSS aus RDL-Properties. mode "abs" = absolut positioniert (static-area, container). */
export function propsToStyle(p, { mode = 'flow', skipBox = false } = {}) {
  const s = {};
  if (p['font-family']) s.fontFamily = `${p['font-family']}, Arial, sans-serif`;
  if (len(p['font-size'])) s.fontSize = len(p['font-size']);
  if (p['font-weight']) s.fontWeight = p['font-weight'];
  if (p['font-style']) s.fontStyle = p['font-style'];
  if (p.color) s.color = p.color;
  if (p['background-color']) s.backgroundColor = p['background-color'];
  if (p['text-align']) s.textAlign = { start: 'left', end: 'right', justify: 'justify' }[p['text-align']] || p['text-align'];
  if (p['display-align']) s.verticalAlign = { before: 'top', center: 'middle', after: 'bottom' }[p['display-align']] || 'top';
  if (p['wrap-option'] === 'no-wrap') s.whiteSpace = 'nowrap';
  if (p.hyphenate === 'true') s.hyphens = 'auto';
  if (p.overflow === 'hidden' || p.overflow === 'auto') s.overflow = 'hidden';
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const st = p[`border-${side}-style`];
    if (st && st !== 'none') {
      const w = len(p[`border-${side}-width`]) || len(p['border-width']) || '0.5pt';
      s[`border${side[0].toUpperCase()}${side.slice(1)}`] = `${w} ${st} ${p[`border-${side}-color`] || p['border-color'] || 'currentColor'}`;
    }
    const pad = len(p[`padding-${side}`]);
    if (pad) s[`padding${side[0].toUpperCase()}${side.slice(1)}`] = pad;
  }
  if (p['border-style'] && p['border-style'] !== 'none') s.border = `${len(p['border-width']) || '0.5pt'} ${p['border-style']} ${p['border-color'] || 'currentColor'}`;
  if (len(p.padding)) s.padding = len(p.padding);
  if (!skipBox) {
    if (mode === 'abs') {
      s.position = 'absolute';
      s.left = len(p.left) || '0';
      s.top = len(p.top) || '0';
    } else if (len(p.left) && parseFloat(p.left) !== 0) {
      s.marginLeft = len(p.left);
    }
    if (len(p.width)) s.width = len(p.width);
    if (len(p.height)) s.height = len(p.height);
  }
  return s;
}

const applyStyle = (node, s) => Object.assign(node.style, s);

export function createRenderer({ evaluator, locale = 'en-US', conditions = 'apply', inspect = true, doc = document } = {}) {
  const warnings = new Map();
  const registry = [];
  const stats = { textFields: 0, tables: 0, repeatedRows: 0, hidden: 0, images: 0, unknown: {} };
  const warn = (key, msg) => {
    const w = warnings.get(key);
    if (w) w.count++;
    else warnings.set(key, { msg, count: 1 });
  };

  function evalString(expr, ctx) {
    if (!expr) return '';
    try {
      return evaluator.string(expr, ctx);
    } catch (e) {
      warn('xp:' + expr, `XPath nicht auswertbar: ${expr} (${e.message})`);
      return '';
    }
  }

  /** true = sichtbar. Bei "show" bleibt alles sichtbar, wird aber markiert. */
  function visibility(el, ctx) {
    const c = kid(el, 'conditions');
    const expr = c && text(c, 'visible');
    if (!expr) return { visible: true };
    let ok = true;
    try {
      ok = evaluator.boolean(expr, ctx);
    } catch (e) {
      warn('cond:' + expr, `Bedingung nicht auswertbar (als sichtbar behandelt): ${expr}`);
    }
    if (!ok) stats.hidden++;
    return { visible: ok, expr };
  }

  function register(node, el, info) {
    if (!inspect) return;
    node.dataset.rdId = String(registry.length);
    registry.push({ tag: el.localName, props: readProps(el), ...info });
  }

  /** Gibt null zurück, wenn das Element weggelassen wird. */
  function guard(el, ctx, build) {
    const vis = visibility(el, ctx);
    if (!vis.visible && conditions === 'apply') return null;
    const node = build();
    if (node && !vis.visible) node.classList.add('rd-hidden');
    if (node && vis.expr) node.dataset.rdCond = vis.visible ? 'true' : 'false';
    return { node, cond: vis.expr };
  }

  function textField(el, ctx, mode, fmt) {
    stats.textFields++;
    const r = guard(el, ctx, () => {
      const node = doc.createElement(mode === 'abs' ? 'div' : 'span');
      node.className = 'rd-text';
      const p = readProps(el);
      applyStyle(node, propsToStyle(p, { mode, skipBox: mode !== 'abs' }));
      if (mode !== 'abs') node.style.display = 'block';
      const data = text(el, 'data');
      const raw = evalString(data, ctx);
      const nf = readNumberFormat(el) || (fmt && fmt.nf);
      const df = readDateFormat(el) || (fmt && fmt.df);
      let value = raw;
      if (df) value = formatDateTime(raw, df, locale);
      else if (nf) value = formatNumber(raw, nf, locale);
      node.textContent = value;
      if (!value) node.classList.add('rd-empty');
      register(node, el, { data, value, raw, format: df ? 'datetime' : nf ? 'number' : null });
      return node;
    });
    if (r && r.cond && inspect) registry[Number(r.node.dataset.rdId)].condition = r.cond;
    return r && r.node;
  }

  function graphic(el, ctx, mode) {
    stats.images++;
    const r = guard(el, ctx, () => {
      const p = readProps(el);
      const node = doc.createElement('div');
      node.className = 'rd-graphic';
      applyStyle(node, propsToStyle(p, { mode }));
      if (!len(p.height)) node.style.minHeight = '1cm';
      if (mode !== 'abs') {
        // Bilder aus der Datenbank haben in IFS ihre echte Größe; als Platzhalter klein halten.
        node.style.maxWidth = '100%';
        node.style.maxHeight = p.dynamic_image_on_DB === 'true' ? '1.5cm' : '4cm';
      }
      // IFS löst ein Bild so auf: Wert von runtime_path (z. B. Firmenlogo aus ARCHIVE_VARIABLES),
      // sonst fallback_path (PROCESSING_INFO/…/DEFAULT_LOGOTYPE), sonst die Design-Datei aus src.
      // Die Dateien liegen in IFS unter "Report Images"/"Report Logos"; der Designer lädt sie nach.
      const runtime = p.runtime_path ? evalString(p.runtime_path, ctx) : '';
      const fallback = p.fallback_path ? evalString(p.fallback_path, ctx) : '';
      const base = (v) => String(v || '').split(/[\\/]/).pop().trim();
      const candidates = [...new Set([runtime, fallback, p.src].map(base).filter(Boolean))];
      const fromDb = p.dynamic_image_on_DB === 'true';
      node.dataset.imgCandidates = JSON.stringify(candidates);
      if (fromDb) node.dataset.imgDb = 'true';
      const src = candidates[0] || '';
      node.textContent = '🖼 ' + (fromDb ? 'Bild aus Datenbank' : src || 'Bild');
      register(node, el, { data: p.runtime_path || p.image_bind_variable || null, value: candidates.join(' → '), note: fromDb ? 'Bild kommt in IFS per SQL aus der Datenbank (Media Library); die Vorschau zeigt einen Platzhalter.' : 'Bild aus IFS „Report Logos“ / „Report Images“ (erster gefundener Name).' });
      return node;
    });
    return r && r.node;
  }

  function line(el, ctx, mode) {
    const r = guard(el, ctx, () => {
      const p = readProps(el);
      const node = doc.createElement('div');
      node.className = 'rd-line';
      applyStyle(node, propsToStyle(p, { mode }));
      if (!node.style.borderTop) node.style.borderTop = `${len(p['border-top-width']) || '0.5pt'} solid currentColor`;
      node.style.height = '0';
      register(node, el, {});
      return node;
    });
    return r && r.node;
  }

  function container(el, ctx, mode) {
    const r = guard(el, ctx, () => {
      const p = readProps(el);
      const node = doc.createElement('div');
      node.className = 'rd-container';
      applyStyle(node, propsToStyle(p, { mode }));
      if (mode !== 'abs') node.style.position = 'relative';
      for (const c of kids(el)) {
        if (c.localName === 'properties' || c.localName === 'conditions') continue;
        const x = renderNode(c, ctx, 'abs');
        if (x) node.appendChild(x);
      }
      register(node, el, {});
      return node;
    });
    return r && r.node;
  }

  function cell(el, ctx) {
    const td = doc.createElement('td');
    const p = readProps(el);
    const span = Number(p['number-columns-spanned'] || 1);
    if (span > 1) td.colSpan = span;
    td.className = 'rd-cell';
    applyStyle(td, propsToStyle(p, { mode: 'flow', skipBox: true }));
    const vis = visibility(el, ctx);
    if (!vis.visible && conditions === 'apply') return td; // Zelle bleibt für das Spaltenraster stehen
    if (!vis.visible) td.classList.add('rd-hidden');
    const fmt = { nf: readNumberFormat(el), df: readDateFormat(el) };
    let content = 0;
    for (const c of kids(el)) {
      if (['properties', 'conditions', 'data', 'number-format', 'datetime-format'].includes(c.localName)) continue;
      const x = renderNode(c, ctx, 'flow', fmt);
      if (x) {
        td.appendChild(x);
        content++;
      }
    }
    const data = text(el, 'data');
    if (!content && data && !kid(el, 'text-field')) {
      const raw = evalString(data, ctx);
      td.textContent = fmt.df ? formatDateTime(raw, fmt.df, locale) : fmt.nf ? formatNumber(raw, fmt.nf, locale) : raw;
    }
    return td;
  }

  function row(el, ctx, repeated) {
    const r = guard(el, ctx, () => {
      const tr = doc.createElement('tr');
      tr.className = 'rd-row' + (repeated ? ' rd-repeat' : '');
      const p = readProps(el);
      applyStyle(tr, propsToStyle(p, { mode: 'flow', skipBox: true }));
      if (len(p.height)) tr.style.height = len(p.height);
      if (p['break-after'] === 'page' || p['page-break'] === 'true' || p['break-before'] === 'page') tr.classList.add('rd-break');
      for (const c of kids(el, 'table-cell')) tr.appendChild(cell(c, ctx));
      return tr;
    });
    return r && r.node;
  }

  function rowsInto(target, sectionEl, ctx, repeated) {
    for (const re of kids(sectionEl, 'table-row')) {
      const tr = row(re, ctx, repeated);
      if (tr) target.appendChild(tr);
    }
  }

  function table(el, ctx, mode) {
    stats.tables++;
    const r = guard(el, ctx, () => {
      const p = readProps(el);
      const wrap = doc.createElement('div');
      wrap.className = 'rd-table-wrap';
      const t = doc.createElement('table');
      t.className = 'rd-table';
      applyStyle(wrap, propsToStyle({ left: p.left, top: p.top }, { mode }));
      applyStyle(t, propsToStyle({ ...p, left: null, top: null, width: null, height: null }, { mode: 'flow', skipBox: true }));
      const cols = kids(el, 'table-column').map((c) => len(readProps(c).width));
      if (cols.length) {
        const cg = doc.createElement('colgroup');
        for (const w of cols) {
          const col = doc.createElement('col');
          if (w) col.style.width = w;
          cg.appendChild(col);
        }
        t.appendChild(cg);
        if (cols.every(Boolean)) t.style.width = `calc(${cols.join(' + ')})`;
      }
      const body = kid(el, 'table-body');
      const data = body && text(body, 'data');
      let items = [ctx];
      if (data) {
        try {
          items = evaluator.nodes(data, ctx);
        } catch (e) {
          warn('xp:' + data, `Wiederholung nicht auswertbar: ${data}`);
          items = [];
        }
      }
      const empty = data && items.length === 0;
      if (empty && p['show-table-when-empty'] !== 'true') {
        const ph = doc.createElement('div');
        ph.className = 'rd-empty-table';
        ph.textContent = `Leere Liste: ${data.split('/').pop().replace(/^\w+:/, '')}`;
        register(ph, el, { data, value: '0 Zeilen', note: 'Tabelle ohne Daten wird in IFS nicht gedruckt.' });
        return inspect ? ph : null;
      }
      const header = kid(el, 'table-header');
      if (header) {
        const vh = visibility(header, ctx);
        if (vh.visible || conditions !== 'apply') {
          const th = doc.createElement('thead');
          if (!vh.visible) th.classList.add('rd-hidden');
          rowsInto(th, header, ctx, false);
          t.appendChild(th);
        }
      }
      const tb = doc.createElement('tbody');
      if (body) {
        for (const item of items) {
          if (data) stats.repeatedRows++;
          rowsInto(tb, body, item, !!data);
        }
      }
      t.appendChild(tb);
      const footer = kid(el, 'table-footer');
      if (footer && (!empty || p['show-footer-when-empty'] === 'true')) {
        const tf = doc.createElement('tfoot');
        rowsInto(tf, footer, data && items.length ? items[items.length - 1] : ctx, false);
        t.appendChild(tf);
      }
      wrap.appendChild(t);
      register(wrap, el, { data: data || null, value: data ? `${items.length} Zeile(n)` : null });
      return wrap;
    });
    if (r && r.cond && inspect && r.node.dataset.rdId) registry[Number(r.node.dataset.rdId)].condition = r.cond;
    return r && r.node;
  }

  function renderNode(el, ctx, mode, fmt) {
    switch (el.localName) {
      case 'text-field': return textField(el, ctx, mode, fmt);
      case 'table': return table(el, ctx, mode);
      case 'container': return container(el, ctx, mode);
      case 'external-graphic': return graphic(el, ctx, mode);
      case 'line-horizontal': return line(el, ctx, mode);
      case 'properties': case 'conditions': case 'data': case 'history': return null;
      default: {
        stats.unknown[el.localName] = (stats.unknown[el.localName] || 0) + 1;
        warn('el:' + el.localName, `Element <${el.localName}> wird noch nicht dargestellt.`);
        const ph = doc.createElement('div');
        ph.className = 'rd-unknown';
        ph.textContent = `<${el.localName}>`;
        return inspect ? ph : null;
      }
    }
  }

  function staticArea(area, ctx) {
    const p = readProps(area);
    const node = doc.createElement('div');
    node.className = 'rd-static';
    node.dataset.area = p.id || '';
    node.style.position = 'relative';
    if (len(p.height)) node.style.height = len(p.height);
    for (const c of kids(area)) {
      const x = renderNode(c, ctx, 'abs');
      if (x) node.appendChild(x);
    }
    return node;
  }

  function pageBody(bodyEl, ctx) {
    const node = doc.createElement('div');
    node.className = 'rd-body';
    for (const c of kids(bodyEl)) {
      const x = renderNode(c, ctx, 'flow');
      if (x) node.appendChild(x);
    }
    return node;
  }

  /** Rendert eine Seite des Layouts. pageType: "first" | "repeating" (fällt auf die erste Seite zurück). */
  function renderReport(layoutDoc, { pageType = 'first' } = {}) {
    const root = layoutDoc.documentElement;
    if (root.localName !== 'report-layout') throw new Error(`Kein IFS-Report-Layout (Wurzel <${root.localName}>, erwartet <report-layout>).`);
    const p = readProps(root);
    const ctx = evaluator.doc.documentElement;
    const areas = {};
    for (const a of kids(root, 'static-area')) areas[readProps(a).id || ''] = a;
    const bodyEl = kid(root, 'page-body');

    const pages = kids(root, 'page');
    const page = pages.find((pg) => readProps(pg)['page-type'] === pageType) || pages[0];
    let refs = page ? kids(page, 'reference').map((r) => readProps(r).id) : [...Object.keys(areas), 'page-body'];
    if (!refs.includes('page-body') && bodyEl) refs.push('page-body');

    const sheet = doc.createElement('div');
    sheet.className = 'rd-page';
    applyStyle(sheet, propsToStyle({ 'font-family': p['font-family'], 'font-size': p['font-size'] }, { skipBox: true }));
    const w = len(p.width) || '21cm';
    const h = len(p.height) || '29.7cm';
    sheet.style.width = w;
    sheet.style.minHeight = h;
    sheet.style.setProperty('--rd-page-h', h);
    sheet.style.padding = [p['margin-top'], p['margin-right'], p['margin-bottom'], p['margin-left']].map((m) => len(m) || '1cm').join(' ');
    const bodyIdx = refs.indexOf('page-body');
    refs.forEach((id, i) => {
      if (id === 'page-body') {
        if (bodyEl) sheet.appendChild(pageBody(bodyEl, ctx));
      } else if (areas[id]) {
        const n = staticArea(areas[id], ctx);
        n.classList.add(i < bodyIdx ? 'rd-head' : 'rd-foot');
        sheet.appendChild(n);
      } else {
        warn('ref:' + id, `Seite verweist auf unbekannten Bereich "${id}".`);
      }
    });
    return sheet;
  }

  return {
    renderReport,
    registry,
    stats,
    get warnings() {
      return Array.from(warnings.values());
    }
  };
}

/** Kurzinfo zum Layout für die Oberfläche. */
export function describeLayout(layoutDoc) {
  const root = layoutDoc.documentElement;
  const p = readProps(root);
  const count = (tag) => layoutDoc.getElementsByTagName(tag).length;
  return {
    reportId: p['report-id'] || null,
    title: p['report-title'] || null,
    schema: p.schema || null,
    size: `${p.width || '?'} × ${p.height || '?'}`,
    pageTypes: kids(root, 'page').map((pg) => readProps(pg)['page-type']),
    counts: { tables: count('table'), textFields: count('text-field'), conditions: count('conditions'), images: count('external-graphic') }
  };
}
