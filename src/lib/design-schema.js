// JSON-Schema des Design-Formats rd-design/1 und eine kleine Prüfung dazu (ohne Fremdbibliothek).
// Das Schema ist die Schnittstelle für alles, was Designs erzeugt oder ändert: Editor, Import,
// später eine KI-Hilfe und der Flow-Renderer. Eigenes Schlüsselwort "format": "rd-expr" =
// Ausdruck nach expr.js (wird beim Prüfen geparst).
import { parse } from './expr.js';

const LEN = { type: 'string', pattern: '^-?\\d*\\.?\\d+(cm|mm|in|pt|px|pc|em|%)$' };
const EXPR = { type: 'string', format: 'rd-expr' };
const STYLE = {
  type: 'object',
  description: 'CSS-Eigenschaften in camelCase (fontSize, fontWeight, color, textAlign, borderTop, paddingLeft, …).',
  additionalProperties: { type: 'string' },
  propertyNames: { pattern: '^[a-z][a-zA-Z]*$' }
};
const BOX = {
  type: 'object',
  description: 'Position und Größe. In Kopf/Fuß und Rahmen absolut, im Fließbereich: left = Einzug.',
  properties: { left: LEN, top: LEN, width: LEN, height: LEN },
  additionalProperties: false
};
const common = {
  id: { type: 'string', pattern: '^[A-Za-z][\\w-]*$' },
  box: BOX,
  style: STYLE,
  visibleIf: { ...EXPR, description: 'Bedingung: nur sichtbar, wenn wahr.' },
  visibleRule: { $ref: '#/$defs/visibleRule' },
  xpathVisible: { type: 'string', description: 'Nicht umgesetzte XPath-Bedingung aus dem Import.' },
  note: { type: 'string' }
};

export const DESIGN_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/Brasijoe/IfsReportDesigner/schema/rd-design-1.json',
  title: 'IFS Report Designer – Design (rd-design/1)',
  type: 'object',
  required: ['format', 'report', 'page', 'pages', 'areas', 'body'],
  additionalProperties: false,
  properties: {
    format: { const: 'rd-design/1' },
    report: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, title: { type: 'string' } }, additionalProperties: false },
    source: { type: 'object', description: 'Herkunft (Layout, Schema, Importzeitpunkt).', additionalProperties: { type: 'string' } },
    extraFields: {
      type: 'array',
      description: 'Zusatzfelder, die das IFS-XML nicht liefert: Name, Ebene (data oder Liste mit []), Schlüssel der Ebene, Platzhalter bis zur Zuordnung in Flow.',
      items: {
        type: 'object', required: ['name', 'level'], additionalProperties: false,
        properties: {
          name: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]*$' },
          level: { type: 'string' },
          keys: { type: 'array', items: { type: 'string' } },
          placeholder: { type: 'string' },
          note: { type: 'string' }
        }
      }
    },
    page: {
      type: 'object',
      required: ['width', 'height'],
      additionalProperties: false,
      properties: {
        width: LEN, height: LEN,
        margin: { type: 'object', properties: { top: LEN, right: LEN, bottom: LEN, left: LEN }, additionalProperties: false },
        fontFamily: { type: 'string' }, fontSize: LEN
      }
    },
    pages: {
      type: 'object',
      description: 'Seitentypen (first, repeating, …) mit der Reihenfolge ihrer Bereiche; "page-body" = Fließbereich.',
      additionalProperties: { type: 'array', items: { type: 'string' } }
    },
    areas: {
      type: 'object',
      description: 'Kopf-/Fußbereiche mit absolut positionierten Elementen.',
      additionalProperties: {
        type: 'object',
        properties: { height: LEN, elements: { $ref: '#/$defs/elements' } },
        required: ['elements'],
        additionalProperties: false
      }
    },
    body: { type: 'object', properties: { elements: { $ref: '#/$defs/elements' } }, required: ['elements'], additionalProperties: false }
  },
  $defs: {
    elements: { type: 'array', items: { $ref: '#/$defs/element' } },
    element: {
      oneOf: [
        { $ref: '#/$defs/text' }, { $ref: '#/$defs/image' }, { $ref: '#/$defs/line' },
        { $ref: '#/$defs/box' }, { $ref: '#/$defs/table' }, { $ref: '#/$defs/unknown' }
      ],
      discriminator: 'type'
    },
    format: {
      oneOf: [
        {
          type: 'object', required: ['type'], additionalProperties: false,
          properties: {
            type: { const: 'number' }, groupSize: { type: 'string' }, minInt: { type: 'string' }, minFrac: { type: 'string' }, maxFrac: { type: 'string' },
            negNumFormat: { type: 'string' }, negSign: { type: 'string' }, groupSymbol: { type: 'string' }, decimalSymbol: { type: 'string' }, currency: { type: 'boolean' }
          }
        },
        {
          type: 'object', required: ['type'], additionalProperties: false,
          properties: { type: { const: 'datetime' }, dateFormat: { type: 'string' }, timeFormat: { type: 'string' } }
        }
      ],
      discriminator: 'type'
    },
    text: {
      type: 'object', required: ['id', 'type', 'value'], additionalProperties: false,
      properties: {
        ...common, type: { const: 'text' },
        value: { anyOf: [EXPR, { type: 'null' }], description: "Ausdruck; fester Text als Literal: 'Text'." },
        xpath: { type: 'string', description: 'Nicht umgesetzter XPath-Wert aus dem Import.' },
        format: { $ref: '#/$defs/format' },
        rule: { $ref: '#/$defs/rule' },
        translations: { type: 'object', description: 'Eigene Übersetzungen des festen Texts je IFS-Sprachcode, z. B. { "de": "Lieferhinweis" }.', additionalProperties: { type: 'string' } }
      }
    },
    cond: { type: 'object', required: ['field', 'op'], additionalProperties: false, properties: { field: { type: 'string' }, op: { enum: ['empty', 'notEmpty', 'eq', 'ne', 'gt', 'lt', 'contains', 'starts'] }, value: { type: 'string' } } },
    visibleRule: {
      type: 'object', additionalProperties: false, description: 'Einfache Sichtbarkeitsbedingung; visibleIf wird daraus erzeugt.',
      properties: { match: { enum: ['all', 'any'] }, when: { type: 'array', items: { $ref: '#/$defs/cond' } } }
    },
    part: {
      type: 'object', required: ['t'], additionalProperties: false,
      properties: { t: { enum: ['field', 'text'] }, v: { type: 'string' } }
    },
    rule: {
      type: 'object', required: ['kind'], additionalProperties: false,
      description: 'Wert-Assistent: Regeln (erste zutreffende gewinnt) oder Zusammensetzen. value wird daraus erzeugt.',
      properties: {
        kind: { enum: ['cases', 'join'] },
        cases: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              match: { enum: ['all', 'any'] },
              when: { type: 'array', items: { $ref: '#/$defs/cond' } },
              then: { $ref: '#/$defs/part' }
            }
          }
        },
        else: { $ref: '#/$defs/part' },
        parts: { type: 'array', items: { $ref: '#/$defs/part' } },
        sep: { type: 'string' },
        skipEmpty: { type: 'boolean' }
      }
    },
    image: {
      type: 'object', required: ['id', 'type'], additionalProperties: false,
      properties: {
        ...common, type: { const: 'image' },
        sources: { type: 'array', items: EXPR, description: 'Ausdrücke für den Bildnamen, der erste gefundene zählt.' },
        file: { type: 'string', description: 'Fester Bildname (IFS Report Logos/Images).' },
        fromDatabase: { type: 'boolean' }, bind: { type: 'string' }
      }
    },
    line: { type: 'object', required: ['id', 'type'], additionalProperties: false, properties: { ...common, type: { const: 'line' } } },
    box: {
      type: 'object', required: ['id', 'type', 'elements'], additionalProperties: false,
      properties: { ...common, type: { const: 'box' }, elements: { $ref: '#/$defs/elements' } }
    },
    unknown: { type: 'object', required: ['id', 'type', 'tag'], additionalProperties: false, properties: { id: common.id, type: { const: 'unknown' }, tag: { type: 'string' } } },
    cell: {
      type: 'object', additionalProperties: false,
      properties: {
        span: { type: 'integer', minimum: 1 }, style: STYLE, visibleIf: EXPR, xpathVisible: { type: 'string' },
        elements: { $ref: '#/$defs/elements' }, value: EXPR, xpath: { type: 'string' }, format: { $ref: '#/$defs/format' }
      }
    },
    row: {
      type: 'object', required: ['cells'], additionalProperties: false,
      properties: {
        height: LEN, style: STYLE, visibleIf: EXPR, xpathVisible: { type: 'string' }, pageBreak: { type: 'boolean' },
        cells: { type: 'array', items: { $ref: '#/$defs/cell' } }
      }
    },
    rows: { type: 'array', items: { $ref: '#/$defs/row' } },
    table: {
      type: 'object', required: ['id', 'type', 'rows'], additionalProperties: false,
      properties: {
        ...common, type: { const: 'table' },
        columns: { type: 'array', items: { anyOf: [LEN, { type: 'null' }] } },
        repeat: {
          type: 'object', required: ['as'], additionalProperties: false,
          description: 'Wiederholt die Zeilen für jedes Element der Liste; die Zeile heißt im Ausdruck wie "as".',
          properties: { source: { anyOf: [EXPR, { type: 'null' }] }, as: { type: 'string', pattern: '^[A-Za-z_]\\w*$' }, xpath: { type: 'string' } }
        },
        header: { type: 'object', required: ['rows'], additionalProperties: false, properties: { rows: { $ref: '#/$defs/rows' }, visibleIf: EXPR, xpathVisible: { type: 'string' } } },
        rows: { $ref: '#/$defs/rows' },
        footer: { type: 'object', required: ['rows'], additionalProperties: false, properties: { rows: { $ref: '#/$defs/rows' } } },
        showWhenEmpty: { type: 'boolean' }, showFooterWhenEmpty: { type: 'boolean' }
      }
    }
  }
};

// ---------- Prüfung ----------
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const typeOk = (v, t) => (t === 'number' ? typeof v === 'number' : t === 'integer' ? Number.isInteger(v) : typeOf(v) === t);

function resolve(root, ref) {
  return ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], root);
}

/** Liefert [{ path, message }]; leer = gültig. */
export function validateDesign(design, schema = DESIGN_SCHEMA, { max = 50 } = {}) {
  const errors = [];
  const ids = new Set();
  function check(v, s, path, out) {
    if (s.$ref) return check(v, resolve(schema, s.$ref), path, out);
    if (s.oneOf || s.anyOf) {
      const alts = s.oneOf || s.anyOf;
      // Mit Diskriminator gezielt die passende Variante prüfen (bessere Meldungen)
      if (s.discriminator && v && typeof v === 'object') {
        const want = v[s.discriminator];
        const hit = alts.map((a) => (a.$ref ? resolve(schema, a.$ref) : a)).find((a) => a.properties && a.properties[s.discriminator] && a.properties[s.discriminator].const === want);
        if (!hit) return out.push({ path, message: `Unbekannter ${s.discriminator} "${want}"` });
        return check(v, hit, path, out);
      }
      let okCount = 0;
      let first = null;
      for (const a of alts) {
        const e = [];
        check(v, a, path, e);
        if (!e.length) okCount++;
        else if (!first) first = e;
      }
      if (okCount === 0) out.push(...(first || [{ path, message: 'passt zu keiner Variante' }]));
      return;
    }
    if (s.const !== undefined && v !== s.const) return out.push({ path, message: `erwartet ${JSON.stringify(s.const)}` });
    if (s.enum && !s.enum.includes(v)) return out.push({ path, message: `erlaubt: ${s.enum.join(', ')}` });
    if (s.type && !typeOk(v, s.type)) return out.push({ path, message: `erwartet ${s.type}, ist ${typeOf(v)}` });
    if (typeof v === 'string') {
      if (s.pattern && !new RegExp(s.pattern).test(v)) out.push({ path, message: `Format ungültig: "${v}"` });
      if (s.format === 'rd-expr') {
        try { parse(v); } catch (e) { out.push({ path, message: `Ausdruck ungültig: ${e.message}` }); }
      }
    }
    if (typeof v === 'number' && s.minimum !== undefined && v < s.minimum) out.push({ path, message: `mindestens ${s.minimum}` });
    if (Array.isArray(v) && s.items) v.forEach((x, i) => check(x, s.items, `${path}[${i}]`, out));
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const r of s.required || []) if (!(r in v)) out.push({ path, message: `fehlt: ${r}` });
      for (const [k, x] of Object.entries(v)) {
        const p = path ? `${path}.${k}` : k;
        if (s.properties && k in s.properties) check(x, s.properties[k], p, out);
        else if (s.additionalProperties === false) { if (s.properties) out.push({ path: p, message: 'unbekannte Eigenschaft' }); }
        else if (s.additionalProperties && typeof s.additionalProperties === 'object') check(x, s.additionalProperties, p, out);
        if (s.propertyNames && s.propertyNames.pattern && !new RegExp(s.propertyNames.pattern).test(k)) out.push({ path: p, message: 'ungültiger Name' });
      }
      if (typeof v.id === 'string' && typeof v.type === 'string') {
        if (ids.has(v.id)) out.push({ path, message: `ID doppelt: ${v.id}` });
        ids.add(v.id);
      }
    }
  }
  check(design, schema, '', errors);
  return errors.slice(0, max);
}
