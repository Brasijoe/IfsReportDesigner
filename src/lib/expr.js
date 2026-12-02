// Ausdrücke im Design-JSON: Datenbindungen und Bedingungen auf dem Daten-JSON.
// Bewusst klein und ohne eval(), damit dieselbe Logik in Flow (FlowScript) oder einer KI-Hilfe
// nachgebaut werden kann.
//
//   Pfade      data.ORDER_NO   labels.REPORT_TEXTS.TITLE   variables.rhSysLogo
//              data.ORDER_LINES[0].LINE_NO   data.LIST[NAME == 'x'].VALUE
//              In einer Wiederholung gelten Felder der aktuellen Zeile direkt (LINE_NO), äußere
//              Zeilen über ihren Namen (ORDER_LINE.LINE_NO), alles andere über data/labels/…
//              $this = aktuelle Zeile, $root = ganzes Daten-JSON
//   Literale   'Text'  "Text"  12  1.5  true  false  null
//   Operatoren == != < <= > >=  && || !  (auch and/or/not)  + - * / %
//   Funktionen len count concat upper lower trim substring contains startsWith number string
//              sum item(liste, n) split coalesce if empty not pageNumber totalPages
//
// Pfade über Listen liefern Listen (wie XPath-Knotenmengen): count(data.ORDER_LINES.LINE_NO).
// Eine Liste als Text = ihr erstes Element; Vergleich mit Liste = "irgendein Element passt".

const TOKEN = /\s*(?:(\d+(?:\.\d+)?)|('(?:[^']|'')*'|"(?:[^"\\]|\\.)*")|(==|!=|<=|>=|&&|\|\||[()[\],.!<>+\-*/%])|([A-Za-z_$][\w$]*))/y;

function tokenize(src) {
  const out = [];
  TOKEN.lastIndex = 0;
  let pos = 0;
  while (pos < src.length) {
    if (/^\s*$/.test(src.slice(pos))) break;
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(src);
    if (!m) throw new Error(`Unerwartetes Zeichen bei Position ${pos + 1}: "${src.slice(pos, pos + 10)}"`);
    pos = TOKEN.lastIndex;
    if (m[1] !== undefined) out.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) {
      const q = m[2][0];
      const body = m[2].slice(1, -1);
      out.push({ t: 'str', v: q === "'" ? body.replace(/''/g, "'") : body.replace(/\\(.)/g, '$1') });
    } else if (m[3] !== undefined) out.push({ t: 'op', v: m[3] });
    else out.push({ t: 'id', v: m[4] });
  }
  out.push({ t: 'eof' });
  return out;
}

export function parse(src) {
  const toks = tokenize(String(src));
  let i = 0;
  const peek = () => toks[i];
  const isOp = (v) => toks[i].t === 'op' && toks[i].v === v;
  const isWord = (v) => toks[i].t === 'id' && toks[i].v === v;
  const expect = (v) => {
    if (!isOp(v)) throw new Error(`"${v}" erwartet`);
    i++;
  };

  function or() {
    let l = and();
    while (isOp('||') || isWord('or')) { i++; l = { k: 'or', l, r: and() }; }
    return l;
  }
  function and() {
    let l = cmp();
    while (isOp('&&') || isWord('and')) { i++; l = { k: 'and', l, r: cmp() }; }
    return l;
  }
  function cmp() {
    const l = add();
    const t = peek();
    if (t.t === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(t.v)) {
      i++;
      return { k: 'cmp', op: t.v, l, r: add() };
    }
    return l;
  }
  function add() {
    let l = mul();
    while (isOp('+') || isOp('-')) { const op = toks[i++].v; l = { k: 'arith', op, l, r: mul() }; }
    return l;
  }
  function mul() {
    let l = unary();
    while (isOp('*') || isOp('/') || isOp('%')) { const op = toks[i++].v; l = { k: 'arith', op, l, r: unary() }; }
    return l;
  }
  function unary() {
    if (isOp('!') || isWord('not') && toks[i + 1].t === 'op' && toks[i + 1].v !== '(') { i++; return { k: 'not', e: unary() }; }
    if (isOp('-')) { i++; return { k: 'neg', e: unary() }; }
    return postfix(primary());
  }
  function primary() {
    const t = peek();
    if (t.t === 'num') { i++; return { k: 'lit', v: t.v }; }
    if (t.t === 'str') { i++; return { k: 'lit', v: t.v }; }
    if (isOp('(')) { i++; const e = or(); expect(')'); return e; }
    if (t.t === 'id') {
      i++;
      if (t.v === 'true' || t.v === 'false') return { k: 'lit', v: t.v === 'true' };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (isOp('(')) {
        i++;
        const args = [];
        if (!isOp(')')) {
          args.push(or());
          while (isOp(',')) { i++; args.push(or()); }
        }
        expect(')');
        return { k: 'call', name: t.v, args };
      }
      return { k: 'path', steps: [{ name: t.v }] };
    }
    throw new Error(t.t === 'eof' ? 'Ausdruck endet unerwartet' : `Unerwartet: ${t.v}`);
  }
  function postfix(node) {
    for (;;) {
      if (isOp('.')) {
        i++;
        const t = peek();
        if (t.t !== 'id') throw new Error('Feldname nach "." erwartet');
        i++;
        node = node.k === 'path' ? { ...node, steps: [...node.steps, { name: t.v }] } : { k: 'path', base: node, steps: [{ name: t.v }] };
      } else if (isOp('[')) {
        i++;
        const e = or();
        expect(']');
        node = node.k === 'path' ? { ...node, steps: [...node.steps, { filter: e }] } : { k: 'path', base: node, steps: [{ filter: e }] };
      } else return node;
    }
  }
  const ast = or();
  if (peek().t !== 'eof') throw new Error(`Unerwartet: ${peek().v}`);
  return ast;
}

// ---------- Auswertung ----------
export const toStr = (v) => {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.length ? toStr(v[0]) : '';
  if (typeof v === 'object') return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e10) / 1e10);
  return String(v);
};
export const toBool = (v) => {
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'string') return v.length > 0;
  if (typeof v === 'number') return v !== 0 && !isNaN(v);
  return !!v;
};
const toNum = (v) => {
  const s = Array.isArray(v) ? toStr(v) : v;
  if (typeof s === 'number') return s;
  if (s === null || s === undefined || s === '') return NaN;
  return Number(s);
};
const flat = (v) => (Array.isArray(v) ? v.flatMap((x) => (Array.isArray(x) ? flat(x) : [x])) : [v]);

function step(value, st, ctx) {
  const many = Array.isArray(value);
  const items = many ? value : [value];
  if (st.name !== undefined) {
    const out = [];
    for (const it of items) {
      if (it && typeof it === 'object' && !Array.isArray(it) && st.name in it) {
        const x = it[st.name];
        if (Array.isArray(x)) out.push(...x);
        else out.push(x);
      }
    }
    if (!many && out.length <= 1 && !(items[0] && Array.isArray(items[0][st.name]))) return out.length ? out[0] : null;
    return out;
  }
  // [ausdruck]: Zahl = Index (ab 0), sonst Filter mit dem Element als Zeile
  const list = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
  const probe = st.filter.k === 'lit' && typeof st.filter.v === 'number' ? st.filter.v : null;
  if (probe !== null) return list[probe] === undefined ? null : list[probe];
  return list.filter((item) => toBool(evaluate(st.filter, { ...ctx, item })));
}

// Auflösung des ersten Namens: aktuelle Zeile → benannte Zeilen (Wiederholungen) → Wurzel.
// ctx = { root, item, aliases, page, pages }
function resolveHead(name, ctx) {
  if (name === '$this') return { found: true, v: ctx.item === undefined ? null : ctx.item };
  if (name === '$root') return { found: true, v: ctx.root };
  const it = ctx.item;
  if (it && typeof it === 'object' && !Array.isArray(it) && name in it) return { found: true, v: it[name] };
  if (ctx.aliases && name in ctx.aliases) return { found: true, v: ctx.aliases[name] };
  if (ctx.root && typeof ctx.root === 'object' && name in ctx.root) return { found: true, v: ctx.root[name] };
  return { found: false, v: null };
}

const FN = {
  len: (s) => toStr(s).length,
  count: (v) => (v === null || v === undefined ? 0 : Array.isArray(v) ? v.length : 1),
  concat: (...a) => a.map(toStr).join(''),
  upper: (s) => toStr(s).toUpperCase(),
  lower: (s) => toStr(s).toLowerCase(),
  trim: (s) => toStr(s).trim(),
  substring: (s, start, n) => {
    const str = toStr(s);
    const b = Math.max(0, Math.round(toNum(start)) - 1);
    return n === undefined ? str.slice(b) : str.slice(b, b + Math.round(toNum(n)));
  },
  contains: (s, t) => toStr(s).includes(toStr(t)),
  startsWith: (s, t) => toStr(s).startsWith(toStr(t)),
  number: (v) => toNum(v),
  string: (v) => toStr(v),
  sum: (v) => flat(v).reduce((a, x) => a + (toNum(x) || 0), 0),
  item: (list, n) => toStr(list).split(',')[Math.round(toNum(n))] ?? '',
  split: (s, sep) => toStr(s).split(toStr(sep || ',')),
  join: (sep, ...a) => a.flatMap((x) => (Array.isArray(x) ? x : [x])).map(toStr).filter((x) => x.trim() !== '').join(toStr(sep)),
  coalesce: (...a) => a.find((x) => toStr(x) !== '') ?? null,
  empty: (v) => !toBool(v) || (typeof v === 'string' && v.trim() === ''),
  not: (v) => !toBool(v),
  pageNumber: (_, ctx) => ctx.page || 1,
  totalPages: (_, ctx) => ctx.pages || 1
};
export const FUNCTIONS = Object.keys(FN).concat(['if']);

export function evaluate(ast, ctx) {
  switch (ast.k) {
    case 'lit': return ast.v;
    case 'path': {
      let [first, ...rest] = ast.steps;
      let v;
      if (ast.base) {
        v = evaluate(ast.base, ctx);
        rest = ast.steps;
      } else {
        const h = resolveHead(first.name, ctx);
        if (!h.found) return null;
        v = h.v;
      }
      for (const st of rest) {
        v = step(v, st, ctx);
        if (v === null || v === undefined) return null;
      }
      return v;
    }
    case 'call': {
      if (ast.name === 'if') return toBool(evaluate(ast.args[0], ctx)) ? evaluate(ast.args[1], ctx) : ast.args[2] ? evaluate(ast.args[2], ctx) : null;
      const fn = FN[ast.name];
      if (!fn) throw new Error(`Unbekannte Funktion ${ast.name}()`);
      const args = ast.args.map((a) => evaluate(a, ctx));
      if (ast.name === 'pageNumber' || ast.name === 'totalPages') return fn(null, ctx);
      return fn(...args);
    }
    case 'not': return !toBool(evaluate(ast.e, ctx));
    case 'neg': return -toNum(evaluate(ast.e, ctx));
    case 'and': return toBool(evaluate(ast.l, ctx)) && toBool(evaluate(ast.r, ctx));
    case 'or': return toBool(evaluate(ast.l, ctx)) || toBool(evaluate(ast.r, ctx));
    case 'arith': {
      const a = toNum(evaluate(ast.l, ctx));
      const b = toNum(evaluate(ast.r, ctx));
      return { '+': a + b, '-': a - b, '*': a * b, '/': a / b, '%': a % b }[ast.op];
    }
    case 'cmp': {
      const L = evaluate(ast.l, ctx);
      const R = evaluate(ast.r, ctx);
      const ls = Array.isArray(L) ? flat(L) : [L];
      const rs = Array.isArray(R) ? flat(R) : [R];
      const numeric = ['<', '<=', '>', '>='].includes(ast.op) || typeof L === 'number' || typeof R === 'number';
      const test = (a, b) => {
        if (numeric) {
          const x = toNum(a);
          const y = toNum(b);
          return { '==': x === y, '!=': x !== y, '<': x < y, '<=': x <= y, '>': x > y, '>=': x >= y }[ast.op];
        }
        const x = toStr(a);
        const y = toStr(b);
        return ast.op === '==' ? x === y : x !== y;
      };
      // Leere Liste: XPath-Vergleich ist dann immer falsch
      if ((Array.isArray(L) && !ls.length) || (Array.isArray(R) && !rs.length)) return false;
      return ls.some((a) => rs.some((b) => test(a, b)));
    }
    default: throw new Error('Unbekannter Ausdruck');
  }
}

/** Kompiliert einmal, wertet oft aus. */
export function createExpressionEngine() {
  const cache = new Map();
  const compile = (src) => {
    if (!cache.has(src)) {
      try { cache.set(src, { ast: parse(src) }); } catch (err) { cache.set(src, { err }); }
    }
    const c = cache.get(src);
    if (c.err) throw c.err;
    return c.ast;
  };
  return {
    compile,
    value: (src, ctx) => evaluate(compile(src), ctx),
    string: (src, ctx) => toStr(evaluate(compile(src), ctx)),
    boolean: (src, ctx) => toBool(evaluate(compile(src), ctx)),
    list: (src, ctx) => {
      const v = evaluate(compile(src), ctx);
      return v === null || v === undefined ? [] : Array.isArray(v) ? v : [v];
    }
  };
}

/** Alle Pfade, die ein Ausdruck liest (für Feldlisten und Prüfungen). */
export function pathsOf(src) {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.k === 'path' && !n.base) out.push(n.steps.map((s) => (s.name !== undefined ? s.name : '[]')).join('.').replace(/\.\[\]/g, '[]'));
    for (const v of Object.values(n)) {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(parse(src));
  return out;
}

/** Text als Literal im Ausdruck. */
export const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
