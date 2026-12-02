// Ausrichtungslinien (Smart Guides) beim Ziehen im Designer: Einrasten an Kanten und Mitten
// anderer Elemente und des Bereichs, dazu gleiche Abstände. Reine Rechnung, ohne DOM.
// Alle Werte in derselben Einheit (CSS-px im Bereich).

const edges = (r) => [r.x, r.x + r.w / 2, r.x + r.w];
const edgesY = (r) => [r.y, r.y + r.h / 2, r.y + r.h];
const overlapY = (a, b) => a.y < b.y + b.h && b.y < a.y + a.h;
const overlapX = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w;

/** Kleinste Verschiebung, damit eine der eigenen Linien auf eine Ziel-Linie fällt. */
function bestEdge(own, targets, th) {
  let best = null;
  for (const m of own) for (const t of targets) {
    const d = t.pos - m;
    if (Math.abs(d) <= th && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, pos: t.pos };
  }
  return best;
}

/** Abstandsvorschläge in einer Achse (gleiche Lücken wie zwischen anderen, mittig zwischen zwei). */
function spacingCandidates(r, others, axis) {
  const P = axis === 'x' ? 'x' : 'y';
  const S = axis === 'x' ? 'w' : 'h';
  const row = others.filter((o) => (axis === 'x' ? overlapY(o, r) : overlapX(o, r))).sort((a, b) => a[P] - b[P]);
  const mid = r[P] + r[S] / 2;
  const before = row.filter((o) => o[P] + o[S] <= mid).pop();
  const after = row.find((o) => o[P] >= mid);
  const gaps = [];
  for (let i = 1; i < row.length; i++) {
    const g = row[i][P] - (row[i - 1][P] + row[i - 1][S]);
    if (g > 0.5) gaps.push({ g, a: row[i - 1], b: row[i] });
  }
  const out = [];
  if (before) for (const gp of gaps) out.push({ pos: before[P] + before[S] + gp.g, ref: before, side: 'before', pair: gp });
  if (after) for (const gp of gaps) out.push({ pos: after[P] - gp.g - r[S], ref: after, side: 'after', pair: gp });
  if (before && after) {
    const free = after[P] - (before[P] + before[S]) - r[S];
    if (free > 1) out.push({ pos: before[P] + before[S] + free / 2, ref: before, ref2: after, side: 'between' });
  }
  return out;
}

/**
 * @param r       vorgeschlagenes Rechteck {x,y,w,h} des gezogenen Elements
 * @param others  Rechtecke der anderen Elemente im Bereich
 * @param area    {w,h} des Bereichs
 * @param mode    'move' | 'resize' (bei resize rasten nur rechte/untere Kante)
 * @returns { dx, dy, guides: [{axis:'x'|'y', pos, from, to}], gaps: [{axis, from, to, at}] }
 */
export function snapRect(r, others, area, { th = 5, mode = 'move' } = {}) {
  const tx = [];
  const ty = [];
  for (const o of others) {
    for (const pos of edges(o)) tx.push({ pos, src: o });
    for (const pos of edgesY(o)) ty.push({ pos, src: o });
  }
  if (area) {
    for (const pos of [0, area.w / 2, area.w]) tx.push({ pos, src: null });
    for (const pos of [0, area.h / 2, area.h]) ty.push({ pos, src: null });
  }
  const ownX = mode === 'resize' ? [r.x + r.w] : edges(r);
  const ownY = mode === 'resize' ? [r.y + r.h] : edgesY(r);
  let ex = bestEdge(ownX, tx, th);
  let ey = bestEdge(ownY, ty, th);
  let sx = null;
  let sy = null;
  if (mode === 'move') {
    const cx = spacingCandidates(r, others, 'x').map((c) => ({ ...c, d: c.pos - r.x })).filter((c) => Math.abs(c.d) <= th).sort((a, b) => Math.abs(a.d) - Math.abs(b.d))[0];
    const cy = spacingCandidates(r, others, 'y').map((c) => ({ ...c, d: c.pos - r.y })).filter((c) => Math.abs(c.d) <= th).sort((a, b) => Math.abs(a.d) - Math.abs(b.d))[0];
    if (cx && (!ex || Math.abs(cx.d) < Math.abs(ex.d) - 0.01)) { sx = cx; ex = null; }
    if (cy && (!ey || Math.abs(cy.d) < Math.abs(ey.d) - 0.01)) { sy = cy; ey = null; }
  }
  const dx = ex ? ex.d : sx ? sx.d : 0;
  const dy = ey ? ey.d : sy ? sy.d : 0;
  const f = { x: r.x + (mode === 'resize' ? 0 : dx), y: r.y + (mode === 'resize' ? 0 : dy), w: r.w + (mode === 'resize' ? dx : 0), h: r.h + (mode === 'resize' ? dy : 0) };

  // Alle Linien, die nach dem Einrasten zusammenfallen
  const guides = [];
  const fx = mode === 'resize' ? [f.x + f.w] : edges(f);
  const fy = mode === 'resize' ? [f.y + f.h] : edgesY(f);
  const seen = new Set();
  for (const t of tx) if (fx.some((m) => Math.abs(m - t.pos) < 0.5)) {
    const from = t.src ? Math.min(f.y, t.src.y) : 0;
    const to = t.src ? Math.max(f.y + f.h, t.src.y + t.src.h) : area.h;
    const k = `x${Math.round(t.pos)}`;
    const g = guides.find((x) => x.k === k);
    if (g) { g.from = Math.min(g.from, from); g.to = Math.max(g.to, to); } else if (!seen.has(k)) { seen.add(k); guides.push({ k, axis: 'x', pos: t.pos, from, to }); }
  }
  for (const t of ty) if (fy.some((m) => Math.abs(m - t.pos) < 0.5)) {
    const from = t.src ? Math.min(f.x, t.src.x) : 0;
    const to = t.src ? Math.max(f.x + f.w, t.src.x + t.src.w) : area.w;
    const k = `y${Math.round(t.pos)}`;
    const g = guides.find((x) => x.k === k);
    if (g) { g.from = Math.min(g.from, from); g.to = Math.max(g.to, to); } else if (!seen.has(k)) { seen.add(k); guides.push({ k, axis: 'y', pos: t.pos, from, to }); }
  }

  // Abstandsmarken für gleiche Abstände
  const gaps = [];
  const mark = (axis, c) => {
    const P = axis === 'x' ? 'x' : 'y';
    const S = axis === 'x' ? 'w' : 'h';
    const Q = axis === 'x' ? 'y' : 'x';
    const T = axis === 'x' ? 'h' : 'w';
    const seg = (a, b) => {
      const lo = Math.max(a[Q], b[Q]);
      const hi = Math.min(a[Q] + a[T], b[Q] + b[T]);
      return { axis, from: a[P] + a[S], to: b[P], at: hi > lo ? (lo + hi) / 2 : (a[Q] + a[T] / 2 + b[Q] + b[T] / 2) / 2 };
    };
    if (c.side === 'before') gaps.push(seg(c.ref, f));
    if (c.side === 'after') gaps.push(seg(f, c.ref));
    if (c.side === 'between') { gaps.push(seg(c.ref, f)); gaps.push(seg(f, c.ref2)); }
    if (c.pair) gaps.push(seg(c.pair.a, c.pair.b));
  };
  if (sx) mark('x', sx);
  if (sy) mark('y', sy);
  return { dx, dy, guides: guides.map(({ k, ...g }) => g), gaps };
}
