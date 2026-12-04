// Zusatzfelder: Daten, die das IFS-Report-XML nicht liefert. Generisch für jeden Report.
//
// Im Design (design.extraFields) steht je Feld:
//   { name: 'X_NOTE', level: 'data.ORDER_LINES[]', keys: ['ORDER_NO','LINE_NO'], placeholder: '…' }
// level: 'data' (Kopf) oder der Pfad einer Liste mit [] (jede Zeile), wie in der Feldliste.
// keys: Felder derselben Ebene, die eine Zeile eindeutig machen (für die Zuordnung in Flow).
// Im Designer bekommt jede Zeile der Ebene den Platzhalter; gebunden wird wie an jedes andere Feld.
// In Flow liefert RdReports.extraKeys(...) je Zeile { field, key, value } (key = "ORDER_NO=1;LINE_NO=2"),
// die Werte werden im Laufzeit-Flow zugeordnet und an RdReports.renderWith(..., extra) übergeben.

export const EXTRA_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

const clone = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

/** Ebenen, an die ein Zusatzfeld kann: Kopf (data) und alle Listen darunter, mit ihren Wertfeldern. */
export function levelsOf(shape) {
  const out = [];
  const data = shape && shape.children && shape.children.data;
  if (!data) return out;
  const fieldsOf = (s) => (s && s.kind === 'object' ? Object.entries(s.children || {}).filter(([, c]) => c.kind === 'value' && !c.extra).map(([k]) => k) : []);
  const walk = (s, path) => {
    if (!s) return;
    if (s.kind === 'list') {
      const p = path + '[]';
      out.push({ path: p, fields: fieldsOf(s.item) });
      walk(s.item, p);
      return;
    }
    if (s.kind === 'object') for (const [k, c] of Object.entries(s.children || {})) if (c.kind === 'list' || c.kind === 'object') walk(c, `${path}.${k}`);
  };
  out.push({ path: 'data', fields: fieldsOf(data) });
  for (const [k, c] of Object.entries(data.children || {})) if (c.kind === 'list' || c.kind === 'object') walk(c, `data.${k}`);
  return out;
}

/** Schlüssel-Vorschlag: Felder, die nach Nummer/ID aussehen (…_NO, …_ID, …NO). Generisch, ohne Report-Wissen. */
export function suggestKeys(fields) {
  const keys = fields.filter((f) => /(_NO|_ID|NO|_SEQ|_KEY)$/i.test(f));
  return keys.slice(0, 4);
}

/** Objekt-Form an einem Ebenen-Pfad ('data', 'data.ORDER_LINES[]', 'data.A.B[]'). */
function shapeAt(shape, level) {
  let s = shape && shape.children && shape.children.data;
  const parts = String(level || 'data').replace(/^data\.?/, '').split('.').filter(Boolean);
  for (const raw of parts) {
    const name = raw.replace(/\[\]$/, '');
    if (!s || s.kind !== 'object') return null;
    s = s.children[name];
    if (raw.endsWith('[]')) s = s && s.kind === 'list' ? s.item : null;
  }
  return s && s.kind === 'object' ? s : null;
}

/** Form mit den Zusatzfeldern (für Feldliste, Ausdrücke und Flow-Vorlage). */
export function shapeWithExtras(shape, extras) {
  if (!shape || !extras || !extras.length) return shape;
  const out = clone(shape);
  for (const x of extras) {
    const s = shapeAt(out, x.level);
    if (s && !(x.name in s.children)) s.children[x.name] = { kind: 'value', extra: { name: x.name, keys: x.keys || [], placeholder: x.placeholder ?? '' } };
  }
  return out;
}

/** Schlüsseltext einer Zeile: "ORDER_NO=1;LINE_NO=2" (gleich in Flow). */
export function keyOf(rec, keys) {
  return (keys || []).map((k) => `${k}=${rec && rec[k] != null ? rec[k] : ''}`).join(';');
}

/** Zeilen (Objekte) an einer Ebene im Daten-JSON. */
export function recordsAt(json, level) {
  let cur = [json && json.data].filter((x) => x && typeof x === 'object');
  const parts = String(level || 'data').replace(/^data\.?/, '').split('.').filter(Boolean);
  for (const raw of parts) {
    const name = raw.replace(/\[\]$/, '');
    cur = cur.flatMap((o) => {
      const v = o[name];
      if (Array.isArray(v)) return v;
      return v && typeof v === 'object' ? [v] : [];
    }).filter((x) => x && typeof x === 'object');
  }
  return cur;
}

/**
 * Daten-JSON mit Zusatzfeldern: jede Zeile der Ebene bekommt den zugeordneten Wert
 * (values: [{ field, key, value }]) oder den Platzhalter. Ändert eine Kopie.
 */
export function jsonWithExtras(json, extras, values = []) {
  if (!json || !extras || !extras.length) return json;
  const out = clone(json);
  for (const x of extras) {
    for (const rec of recordsAt(out, x.level)) {
      if (rec[x.name] !== undefined && rec[x.name] !== null) continue; // liefert IFS das Feld inzwischen, gilt IFS
      const key = keyOf(rec, x.keys);
      const hit = values.find((v) => v.field === x.name && v.key === key);
      rec[x.name] = hit ? hit.value : (x.placeholder ?? '');
    }
  }
  return out;
}

/** Prüft ein Zusatzfeld; liefert Fehlertext oder null. */
export function checkExtra(x, { shape, others = [] } = {}) {
  if (!x.name || !EXTRA_NAME_RE.test(x.name)) return 'Name: nur Buchstaben, Ziffern und _ (am Anfang ein Buchstabe).';
  if (others.some((o) => o.name === x.name && o.level === x.level)) return `Das Zusatzfeld ${x.name} gibt es auf dieser Ebene schon.`;
  const s = shape ? shapeAt(shape, x.level) : null;
  if (shape && !s) return 'Ebene nicht gefunden.';
  if (s && s.children[x.name] && !s.children[x.name].extra) return `${x.name} liefert IFS auf dieser Ebene schon.`;
  if (x.level !== 'data' && !(x.keys || []).length) return 'Für eine Liste mindestens ein Schlüsselfeld wählen.';
  return null;
}

/** Ebenen aus dem Daten-JSON, falls kein Schema da ist (gleiche Form wie levelsOf). */
export function levelsOfJson(json) {
  const out = [];
  const fieldsOf = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o).filter(([, v]) => v === null || typeof v !== 'object').map(([k]) => k) : []);
  const walk = (v, path) => {
    if (Array.isArray(v)) {
      const p = path + '[]';
      out.push({ path: p, fields: fieldsOf(v[0]) });
      if (v[0] && typeof v[0] === 'object') for (const [k, c] of Object.entries(v[0])) if (c && typeof c === 'object') walk(c, `${p}.${k}`);
    } else if (v && typeof v === 'object') for (const [k, c] of Object.entries(v)) if (c && typeof c === 'object') walk(c, `${path}.${k}`);
  };
  if (!json || !json.data) return out;
  out.push({ path: 'data', fields: fieldsOf(json.data) });
  for (const [k, c] of Object.entries(json.data)) if (c && typeof c === 'object') walk(c, `data.${k}`);
  return out;
}

/** Lesbarer Name einer Ebene. */
export const levelLabel = (p) => (p === 'data' ? 'Kopf (data)' : `${p.replace(/^data\./, '').replace(/\[\]/g, '')} (Liste, je Zeile)`);
