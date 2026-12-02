// Wert-Assistent: einfache Regeln statt Ausdrücke.
//   Regeln:        { kind: 'cases', cases: [{ match: 'all'|'any', when: [{ field, op, value }], then: Part }], else: Part }
//                  → genau ein Wert wird genutzt: der der ersten zutreffenden Regel, sonst „else“.
//   Zusammensetzen: { kind: 'join', parts: [Part], sep: ' ', skipEmpty: true }
//   Part = { t: 'field', v: 'data.X' } | { t: 'text', v: 'fester Text' }
// Daraus entsteht ein normaler Ausdruck (value); der Renderer und der HTML-Export brauchen nichts Neues.
import { quote } from './expr.js';

export const OPS = [
  { op: 'empty', label: 'ist leer', arg: false },
  { op: 'notEmpty', label: 'ist nicht leer', arg: false },
  { op: 'eq', label: 'ist gleich', arg: true },
  { op: 'ne', label: 'ist nicht gleich', arg: true },
  { op: 'gt', label: 'ist größer als', arg: true },
  { op: 'lt', label: 'ist kleiner als', arg: true },
  { op: 'contains', label: 'enthält', arg: true },
  { op: 'starts', label: 'beginnt mit', arg: true }
];
const NUM = /^-?\d+(\.\d+)?$/;
const lit = (v, numeric) => (numeric && NUM.test(String(v).trim()) ? String(v).trim() : quote(String(v ?? '')));

export function partToExpr(p) {
  if (!p) return "''";
  if (p.t === 'field') return (p.v || '').trim() || "''";
  return quote(String(p.v ?? ''));
}

export function condToExpr(c) {
  const f = (c.field || '').trim() || "''";
  switch (c.op) {
    case 'empty': return `empty(${f})`;
    case 'notEmpty': return `!empty(${f})`;
    case 'eq': return `${f} == ${lit(c.value, true)}`;
    case 'ne': return `${f} != ${lit(c.value, true)}`;
    case 'gt': return `${f} > ${lit(c.value, true)}`;
    case 'lt': return `${f} < ${lit(c.value, true)}`;
    case 'contains': return `contains(${f}, ${lit(c.value)})`;
    case 'starts': return `startsWith(${f}, ${lit(c.value)})`;
    default: throw new Error('Unbekannte Bedingung: ' + c.op);
  }
}

export function ruleToExpr(rule) {
  if (!rule) return "''";
  if (rule.kind === 'join') {
    const parts = (rule.parts || []).map(partToExpr);
    if (!parts.length) return "''";
    if (rule.skipEmpty === false) {
      const sep = rule.sep ? quote(rule.sep) : null;
      return parts.length === 1 ? parts[0] : `concat(${parts.flatMap((p, i) => (i && sep ? [sep, p] : [p])).join(', ')})`;
    }
    return `join(${quote(rule.sep ?? '')}, ${parts.join(', ')})`;
  }
  if (rule.kind === 'cases') {
    let out = partToExpr(rule.else);
    for (const c of [...(rule.cases || [])].reverse()) {
      const conds = (c.when || []).map(condToExpr);
      const cond = !conds.length ? 'true' : conds.length === 1 ? conds[0] : conds.map((x) => `(${x})`).join(c.match === 'any' ? ' || ' : ' && ');
      out = `if(${cond}, ${partToExpr(c.then)}, ${out})`;
    }
    return out;
  }
  throw new Error('Unbekannte Regelart: ' + rule.kind);
}

/** Kurztext für die Anzeige, z. B. „Wenn data.A ist leer → 'x', sonst data.B“. */
export function describeRule(rule) {
  const part = (p) => (!p ? '–' : p.t === 'field' ? p.v || '–' : `„${p.v ?? ''}“`);
  if (rule.kind === 'join') return (rule.parts || []).map(part).join(` + ${rule.sep ? `„${rule.sep}“ + ` : ''}`);
  const label = (op) => (OPS.find((o) => o.op === op) || {}).label || op;
  return (rule.cases || []).map((c) => `Wenn ${(c.when || []).map((w) => `${w.field} ${label(w.op)}${OPS.find((o) => o.op === w.op && o.arg) ? ' ' + w.value : ''}`).join(c.match === 'any' ? ' oder ' : ' und ')} → ${part(c.then)}`).concat(`sonst ${part(rule.else)}`).join('; ');
}

/** Sichtbarkeit: { match: 'all'|'any', when: [...] } → Bedingung. */
export function condsToExpr(vr) {
  const conds = ((vr && vr.when) || []).filter((w) => w.field).map(condToExpr);
  if (!conds.length) return '';
  return conds.length === 1 ? conds[0] : conds.map((x) => `(${x})`).join(vr.match === 'any' ? ' || ' : ' && ');
}
