// Renderer: Design-JSON (rd-design/1) + Daten-JSON → HTML. Gleiche CSS-Klassen wie der
// .rdl-Renderer (render.css), damit Vorschau und Abgleich identisch aussehen.
// Für den Editor trägt jedes Element data-rd-id = Element-ID; absolut positionierte Elemente
// zusätzlich data-rd-abs.
import { pickTranslation } from './translations.js';
import { formatNumber, formatDateTime } from './format.js';
import { createExpressionEngine, parse } from './expr.js';

const applyStyle = (node, s) => {
  if (s) for (const [k, v] of Object.entries(s)) if (v !== null && v !== undefined) node.style[k] = v;
};

function boxStyle(box, mode) {
  const b = box || {};
  const s = {};
  if (mode === 'abs') {
    s.position = 'absolute';
    s.left = b.left || '0';
    s.top = b.top || '0';
  } else if (b.left && parseFloat(b.left) !== 0) s.marginLeft = b.left;
  if (b.width) s.width = b.width;
  if (b.height) s.height = b.height;
  return s;
}

/** Formatiert einen Rohwert nach element.format. */
export function applyFormat(raw, fmt, locale) {
  if (!fmt) return raw;
  if (fmt.type === 'datetime') return formatDateTime(raw, fmt, locale);
  if (fmt.type === 'number') return formatNumber(raw, fmt, locale);
  return raw;
}

export function createDesignRenderer({ locale = 'en-US', lang = null, conditions = 'apply', inspect = true, markLabels = false, doc = document } = {}) {
  const engine = createExpressionEngine();
  const warnings = new Map();
  const registry = new Map();
  const stats = { textFields: 0, tables: 0, repeatedRows: 0, hidden: 0, images: 0 };
  const warn = (key, msg) => {
    const w = warnings.get(key);
    if (w) w.count++;
    else warnings.set(key, { msg, count: 1 });
  };

  function value(expr, ctx, what = 'Ausdruck') {
    if (expr === null || expr === undefined || expr === '') return '';
    try {
      return engine.string(expr, ctx);
    } catch (e) {
      warn('ex:' + expr, `${what} nicht auswertbar: ${expr} (${e.message})`);
      return '';
    }
  }

  function list(expr, ctx) {
    try {
      return engine.list(expr, ctx);
    } catch (e) {
      warn('ex:' + expr, `Wiederholung nicht auswertbar: ${expr} (${e.message})`);
      return [];
    }
  }

  /** { visible, expr } – nicht auswertbare Bedingungen gelten als sichtbar. */
  function visibility(obj, ctx) {
    if (obj.xpathVisible) {
      warn('xv:' + obj.xpathVisible, `Bedingung nicht umgesetzt (als sichtbar behandelt): ${obj.xpathVisible}`);
      return { visible: true, expr: obj.xpathVisible };
    }
    const e = obj.visibleIf;
    if (!e) return { visible: true };
    let ok = true;
    try {
      ok = engine.boolean(e, ctx);
    } catch (err) {
      warn('cond:' + e, `Bedingung nicht auswertbar (als sichtbar behandelt): ${e}`);
    }
    if (!ok) stats.hidden++;
    return { visible: ok, expr: e };
  }

  function register(node, el, info, ctx) {
    if (!inspect || !el.id) return;
    node.dataset.rdId = el.id;
    const r = registry.get(el.id);
    if (r) r.count++;
    else registry.set(el.id, { el, count: 1, scopes: ctx.scopes || [], ...info });
  }

  function guard(el, ctx, build) {
    const vis = visibility(el, ctx);
    if (!vis.visible && conditions === 'apply') return null;
    const node = build();
    if (node && !vis.visible) node.classList.add('rd-hidden');
    if (node && vis.expr) node.dataset.rdCond = vis.visible ? 'true' : 'false';
    return node;
  }

  function text(el, ctx, mode) {
    stats.textFields++;
    return guard(el, ctx, () => {
      const node = doc.createElement(mode === 'abs' ? 'div' : 'span');
      node.className = 'rd-text';
      applyStyle(node, el.style);
      if (mode === 'abs') applyStyle(node, boxStyle(el.box, 'abs'));
      else node.style.display = 'block';
      if (el.xpath) warn('xp:' + el.xpath, `Wert nicht umgesetzt: ${el.xpath}`);
      const tr = pickTranslation(el.translations, lang);
      const raw = tr !== null ? tr : value(el.value, ctx, 'Wert');
      const shown = applyFormat(raw, el.format, locale);
      node.textContent = shown;
      if (!shown) node.classList.add('rd-empty');
      if (markLabels && /(^|[^\w.])labels\./.test(el.value || '')) {
        node.classList.add('rd-ph');
        node.title = 'Platzhalter: echte Beschriftung fehlt (Beschriftungen holen)';
      }
      register(node, el, { value: shown, raw }, ctx);
      return node;
    });
  }

  function image(el, ctx, mode) {
    stats.images++;
    return guard(el, ctx, () => {
      const node = doc.createElement('div');
      node.className = 'rd-graphic';
      applyStyle(node, el.style);
      applyStyle(node, boxStyle(el.box, mode));
      if (!(el.box && el.box.height)) node.style.minHeight = '1cm';
      if (mode !== 'abs') {
        node.style.maxWidth = '100%';
        node.style.maxHeight = el.fromDatabase ? '1.5cm' : '4cm';
      }
      const base = (v) => String(v || '').split(/[\\/]/).pop().trim();
      const found = (el.sources || []).map((s) => value(s, ctx, 'Bildquelle'));
      const candidates = [...new Set([...found, el.file].map(base).filter(Boolean))];
      node.dataset.imgCandidates = JSON.stringify(candidates);
      if (el.fromDatabase) node.dataset.imgDb = 'true';
      node.textContent = '🖼 ' + (el.fromDatabase ? 'Bild aus Datenbank' : candidates[0] || 'Bild');
      register(node, el, { value: candidates.join(' → ') }, ctx);
      return node;
    });
  }

  function line(el, ctx, mode) {
    return guard(el, ctx, () => {
      const node = doc.createElement('div');
      node.className = 'rd-line';
      applyStyle(node, el.style);
      applyStyle(node, boxStyle(el.box, mode));
      if (!node.style.borderTop) node.style.borderTop = '0.5pt solid currentColor';
      node.style.height = '0';
      register(node, el, {}, ctx);
      return node;
    });
  }

  function box(el, ctx, mode) {
    return guard(el, ctx, () => {
      const node = doc.createElement('div');
      node.className = 'rd-container';
      applyStyle(node, el.style);
      applyStyle(node, boxStyle(el.box, mode));
      if (mode !== 'abs') node.style.position = 'relative';
      node.dataset.rdHolder = el.id;
      for (const c of el.elements || []) {
        const x = renderEl(c, ctx, 'abs');
        if (x) node.appendChild(x);
      }
      register(node, el, {}, ctx);
      return node;
    });
  }

  function cell(c, ctx, key) {
    const td = doc.createElement('td');
    if (inspect && key) td.dataset.rdCell = key;
    if (c.span > 1) td.colSpan = c.span;
    td.className = 'rd-cell';
    applyStyle(td, c.style);
    const vis = visibility(c, ctx);
    if (!vis.visible && conditions === 'apply') return td;
    if (!vis.visible) td.classList.add('rd-hidden');
    let content = 0;
    for (const e of c.elements || []) {
      const x = renderEl(e, ctx, 'flow');
      if (x) {
        td.appendChild(x);
        content++;
      }
    }
    if (!content && (c.value || c.xpath)) {
      if (c.xpath) warn('xp:' + c.xpath, `Zellwert nicht umgesetzt: ${c.xpath}`);
      td.textContent = applyFormat(value(c.value, ctx, 'Zellwert'), c.format, locale);
    }
    return td;
  }

  function row(r, ctx, repeated, key) {
    const vis = visibility(r, ctx);
    if (!vis.visible && conditions === 'apply') return null;
    const tr = doc.createElement('tr');
    tr.className = 'rd-row' + (repeated ? ' rd-repeat' : '');
    if (!vis.visible) tr.classList.add('rd-hidden');
    if (vis.expr) tr.dataset.rdCond = vis.visible ? 'true' : 'false';
    applyStyle(tr, r.style);
    if (r.height) tr.style.height = r.height;
    if (r.pageBreak) tr.classList.add('rd-break');
    (r.cells || []).forEach((c, i) => tr.appendChild(cell(c, ctx, key ? `${key}:${i}` : null)));
    return tr;
  }

  const rowsInto = (target, rows, ctx, repeated, key) => {
    (rows || []).forEach((r, i) => {
      const tr = row(r, ctx, repeated, key ? `${key}:${i}` : null);
      if (tr) target.appendChild(tr);
    });
  };

  /** Absoluter Listenpfad einer Wiederholung (für Feldauswahl im Editor), z. B. data.ORDER_LINES[]. */
  function listPathOf(source, ctx) {
    try {
      const ast = parse(source);
      if (ast.k !== 'path' || ast.base) return null;
      const names = ast.steps.filter((s) => s.name !== undefined).map((s) => s.name);
      const head = names[0];
      const scopes = ctx.scopes || [];
      const top = scopes[scopes.length - 1];
      let prefix = '';
      if (ctx.item && typeof ctx.item === 'object' && head in ctx.item && top) prefix = top.path + '.';
      else if (ctx.aliases && head in ctx.aliases) {
        const sc = [...scopes].reverse().find((s) => s.as === head);
        if (sc) return [sc.path, ...names.slice(1)].join('.') + '[]';
      }
      return prefix + names.join('.') + '[]';
    } catch {
      return null;
    }
  }

  function table(el, ctx, mode) {
    stats.tables++;
    return guard(el, ctx, () => {
      const wrap = doc.createElement('div');
      wrap.className = 'rd-table-wrap';
      const t = doc.createElement('table');
      t.className = 'rd-table';
      applyStyle(wrap, boxStyle({ left: el.box && el.box.left, top: el.box && el.box.top }, mode));
      applyStyle(t, el.style);
      const cols = el.columns || [];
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
      const rep = el.repeat;
      let items = [null];
      let rowCtx = () => ctx;
      let scopeOf = null;
      if (rep) {
        if (rep.xpath) warn('xp:' + rep.xpath, `Wiederholung nicht umgesetzt: ${rep.xpath}`);
        items = rep.source ? list(rep.source, ctx) : [];
        const path = rep.source ? listPathOf(rep.source, ctx) : null;
        scopeOf = { as: rep.as, path: path || rep.as };
        const scopes = [...(ctx.scopes || []), scopeOf];
        rowCtx = (item) => ({ ...ctx, item, aliases: { ...(ctx.aliases || {}), [rep.as]: item }, scopes });
      }
      const empty = rep && items.length === 0;
      if (empty && !el.showWhenEmpty) {
        const ph = doc.createElement('div');
        ph.className = 'rd-empty-table';
        ph.textContent = `Leere Liste: ${rep.as}`;
        register(ph, el, { value: '0 Zeilen', note: 'Tabelle ohne Daten wird in IFS nicht gedruckt.' }, ctx);
        return inspect ? ph : null;
      }
      if (el.header) {
        const vh = visibility(el.header, ctx);
        if (vh.visible || conditions !== 'apply') {
          const th = doc.createElement('thead');
          if (!vh.visible) th.classList.add('rd-hidden');
          rowsInto(th, el.header.rows, ctx, false, `${el.id}:header`);
          t.appendChild(th);
        }
      }
      const tb = doc.createElement('tbody');
      for (const item of items) {
        if (rep) stats.repeatedRows++;
        rowsInto(tb, el.rows, rowCtx(item), !!rep, `${el.id}:rows`);
      }
      t.appendChild(tb);
      if (el.footer && (!empty || el.showFooterWhenEmpty)) {
        const tf = doc.createElement('tfoot');
        rowsInto(tf, el.footer.rows, rep && items.length ? rowCtx(items[items.length - 1]) : rowCtx(null), false, `${el.id}:footer`);
        t.appendChild(tf);
      }
      wrap.appendChild(t);
      register(wrap, el, { value: rep ? `${items.length} Zeile(n)` : null, repeatScope: rep ? scopeOf : null }, ctx);
      return wrap;
    });
  }

  function unknown(el) {
    warn('el:' + el.tag, `Element <${el.tag}> wird noch nicht dargestellt.`);
    const ph = doc.createElement('div');
    ph.className = 'rd-unknown';
    ph.textContent = `<${el.tag}>`;
    return inspect ? ph : null;
  }

  function renderEl(el, ctx, mode) {
    let node;
    switch (el.type) {
      case 'text': node = text(el, ctx, mode); break;
      case 'table': node = table(el, ctx, mode); break;
      case 'box': node = box(el, ctx, mode); break;
      case 'image': node = image(el, ctx, mode); break;
      case 'line': node = line(el, ctx, mode); break;
      default: return unknown(el);
    }
    if (node && mode === 'abs' && inspect) node.dataset.rdAbs = '1';
    return node;
  }

  /** Eine Seite. pageType "first" | "repeating" (sonst die erste vorhandene). */
  function render(design, data, { pageType = 'first', page = 1, pages = 1 } = {}) {
    if (!design || !design.page) throw new Error('Kein gültiges Design.');
    const ctx = { root: data || {}, item: null, aliases: {}, scopes: [], page, pages };
    const p = design.page;
    const types = design.pages || {};
    const refs = types[pageType] || Object.values(types)[0] || [...Object.keys(design.areas || {}), 'page-body'];
    const sheet = doc.createElement('div');
    sheet.className = 'rd-page';
    if (p.fontFamily) sheet.style.fontFamily = `${p.fontFamily}, Arial, sans-serif`;
    if (p.fontSize) sheet.style.fontSize = p.fontSize;
    sheet.style.width = p.width || '21cm';
    sheet.style.minHeight = p.height || '29.7cm';
    sheet.style.setProperty('--rd-page-h', p.height || '29.7cm');
    const m = p.margin || {};
    sheet.style.padding = [m.top, m.right, m.bottom, m.left].map((x) => x || '1cm').join(' ');
    const bodyIdx = refs.indexOf('page-body');
    refs.forEach((id, i) => {
      if (id === 'page-body') {
        const node = doc.createElement('div');
        node.className = 'rd-body';
        node.dataset.rdHolder = 'body';
        for (const e of (design.body && design.body.elements) || []) {
          const x = renderEl(e, ctx, 'flow');
          if (x) node.appendChild(x);
        }
        sheet.appendChild(node);
        return;
      }
      const a = design.areas && design.areas[id];
      if (!a) {
        warn('ref:' + id, `Seite verweist auf unbekannten Bereich "${id}".`);
        return;
      }
      const node = doc.createElement('div');
      node.className = 'rd-static ' + (i < bodyIdx ? 'rd-head' : 'rd-foot');
      node.dataset.area = id;
      node.dataset.rdHolder = 'area:' + id;
      node.style.position = 'relative';
      if (a.height) node.style.height = a.height;
      for (const e of a.elements || []) {
        const x = renderEl(e, ctx, 'abs');
        if (x) node.appendChild(x);
      }
      sheet.appendChild(node);
    });
    return sheet;
  }

  return {
    render,
    registry,
    stats,
    engine,
    get warnings() {
      return Array.from(warnings.values());
    }
  };
}
