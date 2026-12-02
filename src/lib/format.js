// Zahlen- und Datumsformate aus dem .rdl (<number-format>, <datetime-format>) für die HTML-Vorschau.
// "#BASEONLOCALE#" heißt: Zeichen aus der gewählten Zahlenformatierung (z. B. en-US, de-DE).

const BASE = '#BASEONLOCALE#';
const num = (v, d) => (v === undefined || v === null || v === '' || isNaN(Number(v)) ? d : Number(v));

export function formatNumber(raw, nf = {}, locale = 'en-US') {
  const s = String(raw ?? '').trim();
  if (s === '') return '';
  const n = Number(s);
  if (!isFinite(n)) return s;
  const minFrac = num(nf.minFrac, -1);
  const maxFrac = num(nf.maxFrac, -1);
  const opts = {
    useGrouping: num(nf.groupSize, 3) > 0,
    minimumIntegerDigits: Math.min(21, Math.max(1, num(nf.minInt, 1)))
  };
  if (minFrac >= 0) opts.minimumFractionDigits = minFrac;
  if (maxFrac >= 0) opts.maximumFractionDigits = Math.max(maxFrac, opts.minimumFractionDigits || 0);
  else opts.maximumFractionDigits = Math.max(10, opts.minimumFractionDigits || 0);
  let fmt;
  try {
    fmt = new Intl.NumberFormat(locale, opts);
  } catch {
    fmt = new Intl.NumberFormat('en-US', opts);
  }
  const parts = fmt.formatToParts(Math.abs(n));
  const abs = parts
    .map((p) => {
      if (p.type === 'group' && nf.groupSymbol && nf.groupSymbol !== BASE) return nf.groupSymbol;
      if (p.type === 'decimal' && nf.decimalSymbol && nf.decimalSymbol !== BASE) return nf.decimalSymbol;
      return p.value;
    })
    .join('');
  const isNeg = n < 0 && /[1-9]/.test(abs);
  if (!isNeg) return abs;
  const sign = nf.negSign && nf.negSign !== BASE ? nf.negSign : '-';
  const pattern = nf.negNumFormat || '-1.1';
  if (pattern.startsWith('(')) return `(${abs})`;
  if (/1\.1-$/.test(pattern) || /1\.1 -$/.test(pattern)) return `${abs}${pattern.endsWith(' -') ? ' ' : ''}${sign}`;
  return `${sign}${pattern.startsWith('- ') ? ' ' : ''}${abs}`;
}

/** "2026-10-16T10:23:20" als lokale Zeit lesen (IFS liefert ohne Zeitzone). */
export function parseIfsDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(s || '').trim());
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
}

const STYLES = ['short', 'medium', 'long', 'full'];

export function formatDateTime(raw, df = {}, locale = 'en-US') {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const d = parseIfsDate(s);
  if (!d) return s;
  const ds = STYLES.includes(df.dateFormat) ? df.dateFormat : null;
  const ts = STYLES.includes(df.timeFormat) ? df.timeFormat : null;
  if (!ds && !ts) return s;
  const fmt = (o) => {
    try {
      return new Intl.DateTimeFormat(locale, o).format(d);
    } catch {
      return new Intl.DateTimeFormat('en-US', o).format(d);
    }
  };
  return [ds && fmt({ dateStyle: ds }), ts && fmt({ timeStyle: ts })].filter(Boolean).join(' ');
}
