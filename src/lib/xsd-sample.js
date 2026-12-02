// Beispieldaten aus dem Report-Schema (.xsd): damit ein Layout auch ohne echte Daten (oder mit
// leeren Listen, z. B. Auftrag ohne Positionen) mit Wiederholzeilen in der Vorschau erscheint.
import { childrenNamed, firstChild } from './xml-utils.js';

const XS = 'http://www.w3.org/2001/XMLSchema';
const xsKids = (el, name) => Array.from(el.children).filter((c) => c.namespaceURI === XS && (!name || c.localName === name));
const isMany = (v) => v === 'unbounded' || Number(v) > 1;

/** "ORDER_NO" → "Order No" */
export function humanize(name) {
  return String(name)
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

/** Liest das .xsd in einen Baum {name, type, maxLength, repeat, children[]}. */
export function parseXsd(xsdText) {
  const doc = new DOMParser().parseFromString(xsdText, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Schema (.xsd) ist nicht lesbar.');
  const schema = doc.documentElement;
  const targetNamespace = schema.getAttribute('targetNamespace') || null;
  const globals = {};
  const types = {};
  for (const e of xsKids(schema, 'element')) globals[e.getAttribute('name')] = e;
  for (const t of xsKids(schema, 'complexType')) types[t.getAttribute('name')] = t;
  for (const t of xsKids(schema, 'simpleType')) types[t.getAttribute('name')] = t;
  const local = (qn) => String(qn || '').split(':').pop();

  function simpleInfo(st) {
    const r = st && xsKids(st, 'restriction')[0];
    if (!r) return {};
    const ml = xsKids(r, 'maxLength')[0];
    const en = xsKids(r, 'enumeration').map((x) => x.getAttribute('value'));
    return { type: local(r.getAttribute('base')), maxLength: ml ? Number(ml.getAttribute('value')) : null, enumeration: en.length ? en : null };
  }

  function compositor(c, depth, inheritedRepeat) {
    const repeat = inheritedRepeat || (c.localName !== 'choice' && isMany(c.getAttribute('maxOccurs')));
    const out = [];
    for (const k of xsKids(c)) {
      if (k.localName === 'element') out.push(element(k, depth + 1, repeat));
      else if (['sequence', 'all', 'choice'].includes(k.localName)) out.push(...compositor(k, depth, repeat));
    }
    return out;
  }

  function complex(ct, depth) {
    const out = [];
    for (const c of xsKids(ct)) {
      if (['sequence', 'all', 'choice'].includes(c.localName)) out.push(...compositor(c, depth, false));
      else if (c.localName === 'complexContent' || c.localName === 'simpleContent') {
        const ext = xsKids(c)[0];
        if (ext) {
          const base = types[local(ext.getAttribute('base'))];
          if (base && base.localName === 'complexType') out.push(...complex(base, depth));
          for (const cc of xsKids(ext)) if (['sequence', 'all', 'choice'].includes(cc.localName)) out.push(...compositor(cc, depth, false));
        }
      }
    }
    return out;
  }

  function element(el, depth, repeatFromParent) {
    if (depth > 40) return { name: el.getAttribute('name') || '?', children: [] };
    if (el.getAttribute('ref')) {
      const g = globals[local(el.getAttribute('ref'))];
      const n = g ? element(g, depth, false) : { name: local(el.getAttribute('ref')), children: [] };
      return { ...n, repeat: repeatFromParent || isMany(el.getAttribute('maxOccurs')) };
    }
    const node = { name: el.getAttribute('name'), repeat: repeatFromParent || isMany(el.getAttribute('maxOccurs')), children: [], type: 'string', maxLength: null };
    const typeAttr = el.getAttribute('type');
    const inlineCt = xsKids(el, 'complexType')[0];
    const inlineSt = xsKids(el, 'simpleType')[0];
    if (inlineCt) node.children = complex(inlineCt, depth);
    else if (inlineSt) Object.assign(node, simpleInfo(inlineSt));
    else if (typeAttr) {
      const named = types[local(typeAttr)];
      if (named && named.localName === 'complexType') node.children = complex(named, depth);
      else if (named) Object.assign(node, simpleInfo(named));
      else node.type = local(typeAttr);
    }
    return node;
  }

  const rootEl = Object.values(globals).find((e) => /_REQUEST$/.test(e.getAttribute('name'))) || Object.values(globals)[0];
  if (!rootEl) throw new Error('Schema ohne Wurzel-Element.');
  return { targetNamespace, root: element(rootEl, 0, false) };
}

function sampleValue(node, idx, inTranslations) {
  if (inTranslations) return humanize(node.name);
  if (node.enumeration && node.enumeration.length) return node.enumeration[(idx - 1) % node.enumeration.length];
  switch (node.type) {
    case 'float': case 'double': case 'decimal':
      return String(Math.round((idx * 1234.5 + node.name.length * 3.25) * 100) / 100);
    case 'int': case 'integer': case 'long': case 'short':
      return String(idx);
    case 'dateTime':
      return `2026-0${1 + (idx % 9)}-1${idx % 10}T10:30:00`;
    case 'date':
      return `2026-0${1 + (idx % 9)}-1${idx % 10}`;
    case 'time':
      return '10:30:00';
    case 'boolean':
      return 'true';
    default: {
      const base = `${humanize(node.name)} ${idx}`;
      return node.maxLength && base.length > node.maxLength ? base.slice(0, node.maxLength) : base;
    }
  }
}

function build(doc, ns, node, rows, idx, inTranslations) {
  const el = doc.createElementNS(ns, node.name);
  const tr = inTranslations || /_TRANSLATIONS$/.test(node.name) || node.name === 'STANDARD_TRANSLATIONS';
  if (!node.children || !node.children.length) {
    el.textContent = sampleValue(node, idx, tr);
    return el;
  }
  for (const c of node.children) {
    const n = c.repeat && !tr ? rows : 1;
    // Innerhalb einer Wiederholzeile reicht je eine verschachtelte Zeile.
    for (let i = 1; i <= n; i++) el.appendChild(build(doc, ns, c, c.repeat ? 1 : rows, c.repeat ? i : idx, tr));
  }
  return el;
}

/** Reines Beispiel-Dokument nach Schema. */
export function generateSample(model, { rows = 3 } = {}) {
  const ns = model.targetNamespace;
  const doc = document.implementation.createDocument(ns, model.root.name, null);
  const tmp = build(doc, ns, model.root, rows, 1, false);
  for (const c of Array.from(tmp.childNodes)) doc.documentElement.appendChild(c);
  return doc;
}

/** Echte Daten ergänzen: fehlende Übersetzungs-Sektion und leere Listen mit Beispielzeilen füllen.
 *  Gibt zurück, was ergänzt wurde (für den Hinweis in der Oberfläche). */
export function enrichWithSample(doc, model, { rows = 3, fillLists = true, addTranslations = true } = {}) {
  const ns = doc.documentElement.namespaceURI;
  const added = { translations: false, lists: [] };
  const root = doc.documentElement;
  if (root.localName !== model.root.name) return added;

  if (addTranslations) {
    for (const c of model.root.children) {
      if (!/_TRANSLATIONS$|^PROCESSING_INFO$/.test(c.name)) continue;
      if (!firstChild(root, c.name)) {
        root.appendChild(build(doc, ns, c, rows, 1, /_TRANSLATIONS$/.test(c.name)));
        if (/_TRANSLATIONS$/.test(c.name)) added.translations = true;
      }
    }
  }

  function walk(el, node, path) {
    for (const c of node.children || []) {
      const existing = childrenNamed(el, c.name);
      if (c.repeat && fillLists && existing.length === 0 && c.children && c.children.length) {
        for (let i = 1; i <= rows; i++) el.appendChild(build(doc, ns, c, 1, i, false));
        added.lists.push(`${path}/${c.name}`);
        continue;
      }
      for (const x of existing) if (c.children && c.children.length) walk(x, c, `${path}/${c.name}`);
    }
  }
  const dataNode = model.root.children.find((c) => !/_TRANSLATIONS$|^PROCESSING_INFO$|_ARCHIVE_VARIABLES$|_PARAMETERS$/.test(c.name));
  const dataEl = dataNode && firstChild(root, dataNode.name);
  if (dataEl) walk(dataEl, dataNode, dataNode.name);
  return added;
}
