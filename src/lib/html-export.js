// Export für den Novacura-Connector (Flow Connect, FileSystem.convertHtmlToPdf):
//   FileSystem.convertHtmlToPdf(name, html, { css, layout: { pageSize, pageOrientation }, margin: { … in pt } })
// Der Renderer dort kann nur HTML 4.01 + CSS 2 (vermutlich HtmlRenderer.PdfSharp, siehe
// research/Flow-Demo-und-HTML-to-PDF.md). Daher:
//   - Layout nur mit Tabellen: absolut positionierte Elemente (Kopf/Fuß, Rahmen) werden in
//     Zeilenbänder (je Band eine Tabelle mit Abstandszellen) umgebaut.
//   - Keine Flexbox, kein position/calc/box-sizing/@page; CSS getrennt (options.css), kein <style>.
//   - Bilder als data:-URL mit festen Maßen. Längen in pt.
//   - Kopf nur auf Seite 1, Fuß am Ende (MVP; echte Kopf-/Fußzeilen kann der Connector nicht).
import { createDesignRenderer } from './design-render.js';
import { verbatim } from './flow-elements.js';

const PT = { cm: 72 / 2.54, mm: 72 / 25.4, in: 72, pt: 1, pc: 12, px: 0.75 };
/** Länge → pt (Zahl) oder null. */
export function toPt(v) {
  const m = /^(-?\d*\.?\d+)\s*(cm|mm|in|pt|pc|px)?$/.exec(String(v ?? '').trim());
  return m ? Number(m[1]) * PT[m[2] || 'pt'] : null;
}
const pt = (n) => `${Math.round(n * 100) / 100}pt`;

export const CONNECT_CSS = [
  'body { margin: 0; padding: 0; color: #000000; background-color: #ffffff; }',
  'table { border-collapse: collapse; }',
  'td { padding: 0; vertical-align: top; }',
  'table.rd-table td { padding: 0 1pt; }',
  'table.rd-band { table-layout: fixed; }',
  'tr { page-break-inside: avoid; }',
  'div.rd-text { white-space: pre-line; }',
  'img { border: 0; }'
].join('\n');

// CSS-2-Eigenschaften, die im Export bleiben dürfen (live geprüft 2026-12-03: text-transform,
// letter-spacing, float, position und gestrichelte/gepunktete/doppelte Rahmen wirken im Connector nicht)
const ALLOWED = new Set([
  'font-family', 'font-size', 'font-weight', 'font-style', 'color', 'background-color', 'text-align', 'vertical-align',
  'white-space', 'text-decoration', 'width', 'height', 'margin-left', 'margin-top', 'margin-right', 'margin-bottom',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'overflow', 'line-height', 'table-layout'
]);
const LENGTH_PROPS = new Set(['font-size', 'width', 'height', 'margin-left', 'margin-top', 'margin-right', 'margin-bottom', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left']);

/** Inline-Style auf CSS 2 reduzieren; Längen in pt. */
function sanitizeStyle(node, extra = {}, stats = null) {
  const out = [];
  const st = node.style;
  if (stats && /uppercase|lowercase|capitalize/.test(st.getPropertyValue('text-transform'))) stats.transform++;
  for (let i = 0; i < st.length; i++) {
    const k = st[i];
    const borderPart = /^border-(top|right|bottom|left)-(width|style|color)$/.exec(k);
    if ((!ALLOWED.has(k) && !borderPart) || k in extra) continue;
    let v = st.getPropertyValue(k);
    if (/calc\(|var\(/.test(v)) continue;
    if (k === 'overflow' && v !== 'hidden') continue;
    if (borderPart && borderPart[2] === 'style' && /dashed|dotted|double/.test(v)) {
      v = 'solid';
      if (stats && !stats.nodes.has(node)) {
        stats.nodes.add(node);
        stats.border++;
      }
    }
    if (LENGTH_PROPS.has(k) || (borderPart && borderPart[2] === 'width')) {
      const p = toPt(v);
      if (p === null) continue;
      v = pt(p);
    }
    out.push(`${k}: ${v}`);
  }
  for (const [k, v] of Object.entries(extra)) if (v !== null && v !== undefined) out.push(`${k}: ${v}`);
  // Kurzformen (border, padding) zerlegt der Browser; zusammenfassen ist nicht nötig.
  if (out.length) node.setAttribute('style', out.join('; '));
  else node.removeAttribute('style');
}

function cleanAttrs(root) {
  for (const n of [root, ...root.querySelectorAll('*')]) {
    for (const a of Array.from(n.attributes)) if (a.name.startsWith('data-')) n.removeAttribute(a.name);
  }
}

/**
 * Baut die Kinder eines absolut positionierten Bereichs in Bänder aus Tabellen um.
 * holder: DOM-Knoten, width: verfügbare Breite in pt.
 */
function bandify(doc, holder, width, height) {
  const kids = Array.from(holder.children).map((n) => {
    const left = toPt(n.style.left) || 0;
    const top = toPt(n.style.top) || 0;
    let w = toPt(n.style.width);
    let h = toPt(n.style.height);
    if (n.classList.contains('rd-table-wrap')) {
      const t = n.querySelector('table');
      w = (t && toPt(t.style.width)) || w;
    }
    if (n.classList.contains('rd-line')) h = h || 1;
    return { n, left, top, w: w ?? Math.max(10, width - left), h: h ?? 12 };
  }).sort((a, b) => a.top - b.top || a.left - b.left);

  // Bänder: Elemente, die sich vertikal überlappen, liegen im selben Band.
  const bands = [];
  for (const k of kids) {
    let band = bands.find((b) => k.top < b.bottom - 0.5 && k.top + k.h > b.top + 0.5 && !b.items.some((x) => k.left < x.left + x.w - 0.5 && k.left + k.w > x.left + 0.5));
    if (!band) {
      band = { top: k.top, bottom: k.top + k.h, items: [] };
      bands.push(band);
    }
    band.items.push(k);
    band.top = Math.min(band.top, k.top);
    band.bottom = Math.max(band.bottom, k.top + k.h);
  }
  bands.sort((a, b) => a.top - b.top);
  const out = doc.createElement('div');
  let y = 0;
  for (const b of bands) {
    const t = doc.createElement('table');
    t.className = 'rd-band';
    t.setAttribute('cellpadding', '0');
    t.setAttribute('cellspacing', '0');
    const gap = Math.max(0, b.top - y);
    const tr = doc.createElement('tr');
    let x = 0;
    let total = 0;
    b.items.sort((p, q) => p.left - q.left);
    for (const it of b.items) {
      const space = it.left - x;
      if (space > 0.5) {
        const sp = doc.createElement('td');
        sp.setAttribute('style', `width: ${pt(space)}`);
        tr.appendChild(sp);
        total += space;
      }
      const w = Math.max(1, Math.min(it.w, width - Math.max(it.left, x)));
      const td = doc.createElement('td');
      const offset = Math.max(0, it.top - b.top);
      td.setAttribute('style', [`width: ${pt(w)}`, offset > 0.5 ? `padding-top: ${pt(offset)}` : null].filter(Boolean).join('; '));
      for (const p of ['left', 'top', 'position', 'transform']) it.n.style.removeProperty(p);
      if (!it.n.classList.contains('rd-table-wrap')) it.n.style.removeProperty('width');
      if (it.n.classList.contains('rd-text')) it.n.style.removeProperty('height');
      td.appendChild(it.n);
      tr.appendChild(td);
      x = Math.max(x, it.left) + w;
      total += w;
    }
    t.appendChild(tr);
    t.setAttribute('style', [`width: ${pt(Math.min(width, Math.max(total, 1)))}`, gap > 0.5 ? `margin-top: ${pt(gap)}` : null].filter(Boolean).join('; '));
    out.appendChild(t);
    y = Math.max(y, b.bottom);
  }
  if (height && height > y + 0.5) {
    const pad = doc.createElement('div');
    pad.setAttribute('style', `height: ${pt(height - y)}`);
    out.appendChild(pad);
  }
  return out;
}

const PAGE_SIZES = { A3: [29.7, 42], A4: [21, 29.7], A5: [14.8, 21], B4: [25, 35.3], B5: [17.6, 25] };

/** Seitenformat + Ränder als Optionen für convertHtmlToPdf. */
export function connectOptions(design) {
  const p = design.page || {};
  const w = (toPt(p.width) || toPt('21cm')) / PT.cm;
  const h = (toPt(p.height) || toPt('29.7cm')) / PT.cm;
  const near = (a, b) => Math.abs(a - b) < 0.15;
  let layout = null;
  for (const [name, [a, b]] of Object.entries(PAGE_SIZES)) {
    if (near(w, a) && near(h, b)) layout = { pageSize: name, pageOrientation: 'portrait' };
    else if (near(w, b) && near(h, a)) layout = { pageSize: name, pageOrientation: 'landscape' };
  }
  if (!layout) layout = { pageSize: 'Manual', pageWidth: Math.round(w * PT.cm), pageHeight: Math.round(h * PT.cm), pageOrientation: 'portrait' };
  const m = p.margin || {};
  const mp = (v) => Math.round(toPt(v || '1cm'));
  return { layout, margin: { marginTop: mp(m.top), marginBottom: mp(m.bottom), marginLeft: mp(m.left), marginRight: mp(m.right) } };
}

/** Prüft HTML und CSS gegen das Connect-Profil (CSS 2). Liefert Hinweise. */
export function lintConnect(html, css) {
  const rules = [
    [/display\s*:\s*(flex|grid|inline-flex)/i, 'Flexbox/Grid'], [/position\s*:\s*(absolute|relative|fixed)/i, 'position'],
    [/calc\(/i, 'calc()'], [/var\(/i, 'var()'], [/box-sizing/i, 'box-sizing'], [/(^|[^-])transform\s*:/i, 'transform'],
    [/opacity/i, 'opacity'], [/border-radius/i, 'border-radius'], [/letter-spacing/i, 'letter-spacing'],
    [/float\s*:\s*(left|right)/i, 'float'], [/text-transform/i, 'text-transform'], [/border[a-z-]*\s*:[^;"]*\b(dashed|dotted|double)\b/i, 'Rahmen gestrichelt/gepunktet/doppelt'],
    [/page-break-(before|after)/i, 'page-break-before/after (wirkt nicht, <pagebreak /> nutzen)'], [/[\u2713\u2714\u2717\u2718]/, 'Zeichen ✓/✗ (fehlt in den Schriften)'],
    [/@font-face|@page|@media/i, '@-Regeln'], [/:(nth-child|first-child|last-child|not)\(|::?(before|after)/i, 'CSS3-Selektoren'],
    [/<style/i, '<style> im HTML (CSS gehört in options.css)'], [/<script/i, 'Skript'], [/<svg/i, 'SVG'],
    [/src="(?!data:)[^"]+"/i, 'externe Bildquelle']
  ];
  const found = [];
  for (const [re, what] of rules) {
    const n = (html.match(new RegExp(re.source, 'gi')) || []).length + (css.match(new RegExp(re.source, 'gi')) || []).length;
    if (n) found.push(`${what} (${n}×)`);
  }
  return found;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Design + Daten → { html, css, options, warnings, lint }.
 * images: Map Bildname (klein) → data:-URL.
 */
export function exportConnect(design, data, { locale = 'en-US', lang = null, pageType = 'first', images = new Map(), title, doc = document, template = false } = {}) {
  // template: Vorlage für den Flow-Generator (flow-template.js). Alle Elemente werden gezeigt und
  // behalten ihre Markierungen (data-rd-id, data-rd-cell, rd-repeat, Bildkandidaten).
  const r = createDesignRenderer({ locale, lang: template ? null : lang, conditions: template ? 'show' : 'apply', inspect: template, doc });
  const sheet = r.render(design, data, { pageType });
  const p = design.page || {};
  const m = p.margin || {};
  const contentW = (toPt(p.width) || toPt('21cm')) - (toPt(m.left || '1cm') + toPt(m.right || '1cm'));
  const warnings = r.warnings.map((w) => w.msg);
  let missing = 0;

  // Bilder: data:-URL oder leer
  for (const node of sheet.querySelectorAll('.rd-graphic')) {
    const names = JSON.parse(node.dataset.imgCandidates || '[]');
    const hit = names.map((n) => n.toLowerCase()).find((n) => images.has(n));
    const w = toPt(node.style.width);
    const h = toPt(node.style.height);
    node.textContent = '';
    for (const k of ['min-height', 'max-height', 'max-width']) node.style.removeProperty(k);
    if (template) continue;
    if (hit) {
      const img = doc.createElement('img');
      img.setAttribute('src', images.get(hit));
      img.setAttribute('alt', '');
      if (w) img.setAttribute('width', String(Math.round(w / PT.px)));
      if (h) img.setAttribute('height', String(Math.round(h / PT.px)));
      node.appendChild(img);
    } else missing++;
  }
  if (missing && !template) warnings.push(`${missing} Bild(er) ohne Datei: im Export leer.`);

  // Absolut positionierte Bereiche in Bänder umbauen (innerste Rahmen zuerst)
  const holders = [...sheet.querySelectorAll('.rd-container')].reverse();
  for (const h of holders) {
    const w = toPt(h.style.width) || contentW;
    const band = bandify(doc, h, w, toPt(h.style.height));
    h.innerHTML = '';
    h.append(...band.childNodes);
  }
  for (const a of sheet.querySelectorAll('.rd-static')) {
    const band = bandify(doc, a, contentW, toPt(a.style.height));
    a.innerHTML = '';
    a.append(...band.childNodes);
  }

  // Tabellen: Breite aus den Spalten (statt calc), Spalten als <col width>
  for (const t of sheet.querySelectorAll('table.rd-table')) {
    t.setAttribute('cellpadding', '0');
    t.setAttribute('cellspacing', '0');
    const cols = [...t.querySelectorAll(':scope > colgroup > col')].map((c) => toPt(c.style.width));
    if (cols.length && cols.every((x) => x !== null)) t.style.width = pt(cols.reduce((a, b) => a + b, 0));
    else t.style.removeProperty('width');
    for (const c of t.querySelectorAll(':scope > colgroup > col')) {
      const w = toPt(c.style.width);
      c.removeAttribute('style');
      if (w !== null) c.setAttribute('width', String(Math.round(w / PT.px)));
    }
  }

  // Seitenumbrüche aus Tabellenzeilen: Zeile behalten, Umbruch danach als eigenes div
  for (const tr of sheet.querySelectorAll('tr.rd-break')) tr.classList.remove('rd-break');

  // Alle Inline-Styles auf CSS 2 reduzieren; Elemente vereinfachen
  const stats = { border: 0, transform: 0, nodes: new Set() };
  for (const n of sheet.querySelectorAll('*')) {
    if (n.tagName === 'TD' || n.tagName === 'TABLE' || n.tagName === 'DIV' || n.tagName === 'SPAN' || n.tagName === 'TR' || n.tagName === 'IMG') sanitizeStyle(n, {}, stats);
    if (n.classList.contains('rd-text') && n.tagName === 'SPAN') {
      const d = doc.createElement('div');
      for (const a of Array.from(n.attributes)) d.setAttribute(a.name, a.value);
      d.textContent = n.textContent;
      n.replaceWith(d);
    }
  }
  if (stats.border) warnings.push(`${stats.border} Element(e) mit gestricheltem/gepunktetem/doppeltem Rahmen: im PDF durchgezogen.`);
  if (stats.transform) warnings.push(`${stats.transform}× Groß-/Kleinschreibung per Stil (text-transform): wirkt im PDF nicht, Text so schreiben wie er erscheinen soll.`);
  // Leere Klassen der Vorschau entfernen
  for (const n of sheet.querySelectorAll('[class]')) {
    const keep = n.className.split(/\s+/).filter((c) => ['rd-text', 'rd-table', 'rd-band', 'rd-break', ...(template ? ['rd-repeat', 'rd-graphic'] : [])].includes(c));
    if (keep.length) n.className = keep.join(' ');
    else n.removeAttribute('class');
  }
  if (!template) cleanAttrs(sheet);

  // Seite: Kopf, Fließbereich, Fuß nacheinander (Ränder kommen aus den Connector-Optionen)
  const body = doc.createElement('div');
  const font = [p.fontFamily ? `font-family: ${p.fontFamily}, Arial, sans-serif` : null, toPt(p.fontSize) ? `font-size: ${pt(toPt(p.fontSize))}` : null].filter(Boolean).join('; ');
  if (font) body.setAttribute('style', font);
  body.append(...sheet.childNodes);
  for (const d of body.children) d.removeAttribute('style');

  const html = `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">
<html>
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<title>${esc(title || (design.report && design.report.id) || 'Report')}</title>
</head>
<body>
${body.outerHTML.replace(/<(table|\/table|tr|\/tr|div)\b/g, '\n<$1').replace(/^\n/, '')}
</body>
</html>
`;
  const css = CONNECT_CSS;
  const options = connectOptions(design);
  if (template) return { bodyNode: body, html, css, options, warnings, registry: r.registry };
  return { html, css, options, warnings, lint: lintConnect(html, css) };
}

/** HTML mit eingebettetem CSS – nur für Vorschau/Datei, nicht für den Connector. */
export const withInlineCss = (html, css) => html.replace('</head>', `<style type="text/css">\n${css}\n</style>\n</head>`);

/** FlowScript-Aufruf für den Script-Step (Connector File System). CSS als Text mit chr() für { } ". */
export function flowScriptCall({ css, options }, { fileName = 'report.pdf', htmlVar = 'html' } = {}) {
  const l = options.layout;
  const layout = l.pageSize === 'Manual'
    ? `{ pageSize: "Manual", pageWidth: ${l.pageWidth}, pageHeight: ${l.pageHeight}, pageOrientation: "${l.pageOrientation}" }`
    : `{ pageSize: "${l.pageSize}", pageOrientation: "${l.pageOrientation}" }`;
  const m = options.margin;
  return `open FileSystem;

// CSS getrennt (options.css); { } und " per chr(), weil Flow sie in Strings als Ausdruck liest
let css = ${verbatim(css)};
let result = FileSystem.convertHtmlToPdf("${fileName}", ${htmlVar}, {
    css: css,
    layout: ${layout},
    margin: { marginTop: ${m.marginTop}, marginBottom: ${m.marginBottom}, marginLeft: ${m.marginLeft}, marginRight: ${m.marginRight} }
});
return result;`;
}

/** Blob → data:-URL (für Bilder im Export). */
export const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(fr.result);
  fr.onerror = () => reject(fr.error);
  fr.readAsDataURL(blob);
});
