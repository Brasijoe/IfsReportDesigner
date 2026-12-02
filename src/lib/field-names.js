// Felder in Klartext: Datenpfade → lesbare Namen, Gruppen und Beispielwerte.
// Namen kommen bevorzugt aus den IFS-Beschriftungen (labels.ATTRIBUTE_DISPLAY_TEXTS, gleiche Struktur
// wie die Daten), sonst aus dem Elementnamen (ORDER_NO → „Order No“).
import { listPaths } from './data-json.js';

const SMALL = new Set(['and', 'or', 'of', 'to', 'in', 'on', 'for', 'by', 'no', 'id']);
export function humanize(key) {
  const words = String(key).replace(/^(C_|CF_)/, '').split(/[_\s]+/).filter(Boolean).map((w) => w.toLowerCase());
  return words.map((w, i) => (w === 'id' || w === 'no' ? (w === 'id' ? 'ID' : 'No') : i && SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1))).join(' ');
}
const clean = (t) => String(t).replace(/\s*:\s*$/, '').trim();

/** Beschriftungs-Blätter: key → [{ anc: [Vorfahren], text }] */
function labelLeaves(labels) {
  const m = new Map();
  const walk = (v, anc) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) walk(x, [...anc, k]);
    else if (typeof v === 'string' && v.trim() && anc.length) {
      const k = anc[anc.length - 1];
      if (!m.has(k)) m.set(k, []);
      m.get(k).push({ anc: anc.slice(0, -1), text: clean(v), path: ['labels', 'ATTRIBUTE_DISPLAY_TEXTS', ...anc].join('.') });
    }
  };
  walk(labels && labels.ATTRIBUTE_DISPLAY_TEXTS, []);
  return m;
}

/** Wie viele Datensegmente (in Reihenfolge) kommen in den Vorfahren der Beschriftung vor? -1 = passt nicht. */
function matchScore(segs, anc) {
  let j = 0;
  let hit = 0;
  for (const s of segs) {
    const k = anc.indexOf(s, j);
    if (k < 0) return -1;
    j = k + 1;
    hit++;
  }
  return hit * 10 - (anc.length - hit);
}

const SECTION = { data: 'Kopfdaten', labels: 'Beschriftungen', variables: 'Variablen', info: 'Info', params: 'Parameter' };

/**
 * @returns {{ fields: Array<{path, key, name, sample, list, section, group, groupName}>, get(key) }}
 *   key = Pfad ohne [] (data.LINES.QTY), group = Listenpfad mit [] (data.LINES[]) oder Abschnitt.
 */
export function buildFieldIndex(dataJson) {
  const leaves = labelLeaves(dataJson && dataJson.labels);
  const listNames = new Map();
  const itemNames = new Map();
  const fields = [];
  for (const p of listPaths(dataJson || {})) {
    const segs = p.path.split('.');
    const section = segs[0];
    const key = p.path.replace(/\[\]/g, '');
    const own = segs[segs.length - 1].replace(/\[\]$/, '');
    let name = null;
    let labelPath = null;
    if (section === 'data') {
      const parents = segs.slice(1, -1).map((s) => s.replace(/\[\]$/, ''));
      const cands = leaves.get(own) || [];
      let best = null;
      for (const c of cands) {
        const sc = matchScore(parents, c.anc);
        if (sc >= 0 && (!best || sc > best.sc)) best = { sc, text: c.text, path: c.path, anc: c.anc };
      }
      if (best) {
        name = best.text;
        labelPath = best.path;
        // Element-Name der Listeneinträge (LINES › LINE) als Zeilenname merken
        if (p.path.includes('[]')) itemNames.set(p.path.slice(0, p.path.lastIndexOf('[]') + 2), best.anc[best.anc.length - 1]);
      }
    }
    if (section === 'variables') name = own;
    if (!name) name = humanize(own);
    const at = p.path.lastIndexOf('[]');
    const group = at >= 0 ? p.path.slice(0, at + 2) : section;
    if (p.list) listNames.set(p.path + '[]', name);
    fields.push({ path: p.path, key, name, labelPath, sample: p.sample, list: !!p.list, section, group });
  }
  for (const f of fields) f.groupName = f.group.endsWith('[]') ? listNames.get(f.group) || humanize(f.group) : SECTION[f.group] || f.group;
  const byKey = new Map(fields.map((f) => [f.key, f]));
  return { fields, get: (k) => byKey.get(k) || null, listName: (g) => listNames.get(g), itemName: (g) => itemNames.get(g) || null };
}

/** Ausdruck (z. B. „QTY“ in einer Zeile, „LINE.QTY“ oder „data.X“) → absoluter Schlüssel ohne []. */
export function absKey(expr, scopes = []) {
  const x = String(expr || '').trim();
  if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(x)) return null;
  const head = x.split('.')[0];
  if (SECTION[head]) return x;
  for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].as === head) return scopes[i].path.replace(/\[\]/g, '') + x.slice(head.length);
  if (scopes.length) return scopes[scopes.length - 1].path.replace(/\[\]/g, '') + '.' + x;
  return null;
}

/** Format aus dem Beispielwert raten: Datum → Datum, Dezimalzahl → Zahl mit 2 Stellen. */
export function guessFormat(sample) {
  const v = String(sample ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?/.test(v)) return { type: 'datetime', dateFormat: 'short', timeFormat: /T(?!00:00:00)/.test(v) ? 'short' : 'none' };
  if (/^-?\d+\.\d+$/.test(v)) return { type: 'number', minFrac: '2', maxFrac: '2', groupSize: '3', negNumFormat: '-1.1' };
  return null;
}
export const isNumeric = (sample) => /^-?\d+(\.\d+)?$/.test(String(sample ?? '').trim());
