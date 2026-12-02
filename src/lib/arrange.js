// Neue Elemente in absolut positionierten Bereichen (Kopf/Fuß, Rahmen) einfügen.
// Mit "auto" rücken die übrigen Elemente nach: unten/oben eingefügt → betroffene Elemente
// darunter wandern nach unten; links/rechts → Elemente in derselben Zeile wandern nach rechts.
// Reine Rechnung auf dem Design-JSON (Längen in cm), ohne DOM.

const PER_CM = { cm: 1, mm: 0.1, in: 2.54, pt: 2.54 / 72, pc: 2.54 / 6, px: 1 / 37.7953 };
export function toCm(v, fallback = 0) {
  const m = /^(-?\d*\.?\d+)\s*(cm|mm|in|pt|pc|px)?$/.exec(String(v ?? '').trim());
  return m ? Number(m[1]) * PER_CM[m[2] || 'pt'] : fallback;
}
export const cm = (n) => `${Math.round(n * 100) / 100}cm`;

const rectOf = (e, def = { w: 5, h: 0.5 }) => {
  const b = e.box || {};
  return { x: toCm(b.left), y: toCm(b.top), w: toCm(b.width, def.w), h: e.type === 'line' ? 0.05 : toCm(b.height, def.h) };
};
const overlap = (a1, a2, b1, b2) => a1 < b2 - 0.001 && b1 < a2 - 0.001;

/**
 * Fügt newEl in list ein. side: 'top' | 'bottom' | 'left' | 'right' relativ zu target (Element der Liste),
 * oder 'free' mit at = { x, y } (cm). Liefert die Liste der verschobenen Element-IDs.
 */
export function insertAbs(list, newEl, { target = null, side = 'free', at = null, gap = 0.1, auto = true, size = { w: 5, h: 0.5 } } = {}) {
  const w = toCm(newEl.box && newEl.box.width, size.w);
  const h = newEl.type === 'line' ? 0.05 : toCm(newEl.box && newEl.box.height, size.h);
  let x;
  let y;
  const moved = [];
  const shiftDown = (fromY, x1, x2, by) => {
    for (const e of list) {
      if (e === newEl) continue;
      const r = rectOf(e);
      if (r.y >= fromY - 0.001 && overlap(r.x, r.x + r.w, x1, x2)) {
        e.box = { ...(e.box || {}), top: cm(r.y + by) };
        moved.push(e.id);
      }
    }
  };
  const shiftRight = (fromX, y1, y2, by) => {
    for (const e of list) {
      if (e === newEl) continue;
      const r = rectOf(e);
      if (r.x >= fromX - 0.001 && overlap(r.y, r.y + r.h, y1, y2)) {
        e.box = { ...(e.box || {}), left: cm(r.x + by) };
        moved.push(e.id);
      }
    }
  };
  if (target && side !== 'free') {
    const t = rectOf(target);
    if (side === 'bottom') {
      x = t.x;
      y = t.y + t.h + gap;
      if (auto) shiftDown(y, x, x + w, h + gap);
    } else if (side === 'top') {
      x = t.x;
      if (auto) {
        y = t.y;
        shiftDown(y, x, x + Math.max(w, t.w), h + gap);
      } else y = Math.max(0, t.y - h - gap);
    } else if (side === 'right') {
      x = t.x + t.w + gap;
      y = t.y;
      if (auto) shiftRight(x, y, y + Math.max(h, t.h), w + gap);
    } else {
      y = t.y;
      if (auto) {
        x = t.x;
        shiftRight(x, y, y + Math.max(h, t.h), w + gap);
      } else x = Math.max(0, t.x - w - gap);
    }
  } else {
    x = Math.max(0, (at && at.x) || 0);
    y = Math.max(0, (at && at.y) || 0);
    if (auto) {
      // Überlappt das neue Element etwas? Dann rücken die Elemente ab dieser Höhe nach unten.
      // Abgelegt auf andere Elemente: das neue nimmt deren Platz ein, sie rücken nach unten.
      const hits = list.filter((e) => e !== newEl).map(rectOf).filter((r) => overlap(r.x, r.x + r.w, x, x + w) && overlap(r.y, r.y + r.h, y, y + h));
      if (hits.length) {
        y = Math.min(y, ...hits.map((r) => r.y));
        shiftDown(y, x, x + w, h + gap);
      }
    }
  }
  newEl.box = { ...(newEl.box || {}), left: cm(x), top: cm(y) };
  if (newEl.type !== 'line') newEl.box.height = newEl.box.height || cm(h);
  newEl.box.width = newEl.box.width || cm(w);
  const i = target ? list.indexOf(target) + 1 : list.length;
  list.splice(i, 0, newEl);
  return { moved: [...new Set(moved)], bottom: Math.max(...list.map((e) => { const r = rectOf(e); return r.y + r.h; })) };
}
