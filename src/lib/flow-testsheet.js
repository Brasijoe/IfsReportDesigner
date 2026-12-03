// CSS2-Testblatt für den Novacura-Renderer (FileSystem.convertHtmlToPdf).
// Ziel: herausfinden, welche Kopf-/Fuß-/Seitenzahl-Strategie in Flow Connect funktioniert
// (research/Flow-Demo-und-HTML-to-PDF.md §3.4, §6): position:fixed, thead-Wiederholung,
// Umbrüche, Schriften, Bilder, Umlaute, 500 Zeilen, Seiten einzeln rendern + mergePdfs.
//
// Das HTML entsteht hier in JS und wird als Verbatim-Text in den Script-Step geschrieben.
// So bleibt der FlowScript-Teil klein (nur convertHtmlToPdf/mergePdfs-Aufrufe).
import { createFlowBuilder, verbatim } from './flow-elements.js';

export const TEST_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAYCAIAAAAzn+mLAAAAT0lEQVR42mPgSf1CEmJgYPgPA8Swn9lokIQYSHUQSa4BsunkIOLDiR4OIinWaO6g0TQ0moZG09BoGhpNQ6NpaDQNjaah0TQ0moZG0xAKAgAV2GOKC4eilQAAAABJRU5ErkJggg==';

const A4 = { pageSize: 'A4', pageOrientation: 'portrait' };
const MARGIN = { marginTop: 56, marginBottom: 56, marginLeft: 48, marginRight: 48 };

const BASE_CSS = [
  'body { font-family: Arial, sans-serif; font-size: 9pt; color: #000000; margin: 0; padding: 0; }',
  'h1 { font-size: 14pt; margin: 0 0 6pt 0; }',
  'p.q { background-color: #fff6d6; border: 1pt solid #d4a800; padding: 4pt; margin: 0 0 8pt 0; }',
  'table.grid { width: 100%; border-collapse: collapse; }',
  'table.grid td, table.grid th { border: 0.5pt solid #999999; padding: 2pt 4pt; text-align: left; }',
  'table.grid th { background-color: #0c65f4; color: #ffffff; }',
  'td.num { text-align: right; }',
  'tr { page-break-inside: avoid; }'
].join(' ');

const doc = (title, body) => `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd"><html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><title>${title}</title></head><body>${body}</body></html>`;
const rows = (n, from = 1) => Array.from({ length: n }, (_, i) => {
  const k = from + i;
  return `<tr class="${k % 2 ? 'odd' : 'even'}"><td>${k}</td><td>Artikel ${k} – Größe Ä/Ö/Ü ß</td><td class="num">${(k * 3.25).toFixed(2)}</td><td class="num">${k % 7 + 1}</td></tr>`;
}).join('');
const grid = (body, head = true) => `<table class="grid" cellpadding="0" cellspacing="0">${head ? '<thead><tr><th>Nr</th><th>Text</th><th>Betrag</th><th>Menge</th></tr></thead>' : ''}<tbody>${body}</tbody></table>`;

/** Die Testfälle: { key, file, title, question, html, css, layout, margin } */
export function testVariants() {
  const v = [];

  v.push({
    key: 'fixed', file: '01-position-fixed.pdf', title: 'position: fixed',
    question: 'Erscheinen der gelbe Kopf und der blaue Fuß auf JEDER Seite (ca. 4 Seiten)? Überdecken sie Tabellenzeilen?',
    css: BASE_CSS + ' div.hd { position: fixed; top: 0; left: 0; width: 100%; height: 30pt; background-color: #ffe680; } div.ft { position: fixed; bottom: 0; left: 0; width: 100%; height: 20pt; background-color: #cfe0ff; } div.content { margin-top: 40pt; margin-bottom: 30pt; }',
    html: doc('fixed', '<div class="hd">KOPF (position: fixed, top: 0)</div><div class="ft">FUSS (position: fixed, bottom: 0)</div><div class="content"><h1>01 position: fixed</h1><p class="q">Frage: Kopf/Fuß auf jeder Seite?</p>' + grid(rows(160)) + '</div>')
  });

  v.push({
    key: 'thead', file: '02-thead-wiederholen.pdf', title: 'thead auf Folgeseiten',
    question: 'Wird die blaue Kopfzeile der Tabelle (thead) auf jeder Folgeseite wiederholt? Werden Zeilen mitten durchgeschnitten?',
    css: BASE_CSS + ' thead { display: table-header-group; }',
    html: doc('thead', '<h1>02 thead-Wiederholung</h1><p class="q">Frage: Tabellenkopf auf jeder Seite?</p>' + grid(rows(200)))
  });

  v.push({
    key: 'breaks', file: '03-seitenumbrueche.pdf', title: 'Seitenumbrüche',
    question: 'Sollte 6 Seiten ergeben: A | B (page-break-before) | C (page-break-after an B? siehe Text) | D (<pagebreak />) | E (hohe Zeilen mit avoid). Welche Umbrüche greifen?',
    css: BASE_CSS + ' div.pb { page-break-before: always; } div.pa { page-break-after: always; } td.tall { height: 120pt; vertical-align: top; }',
    html: doc('breaks', '<h1>03 Umbrüche</h1><div><b>Abschnitt A</b>: Start auf Seite 1.</div>'
      + '<div class="pb"><b>Abschnitt B</b>: steht nach page-break-before: always → soll auf Seite 2 beginnen.</div>'
      + '<div class="pa"><b>Abschnitt B2</b>: hat page-break-after: always → danach neue Seite.</div>'
      + '<div><b>Abschnitt C</b>: soll auf Seite 3 stehen. Danach folgt ein &lt;pagebreak /&gt;-Tag (Flow Classic).</div><pagebreak />'
      + '<div><b>Abschnitt D</b>: soll nach &lt;pagebreak /&gt; auf Seite 4 stehen.</div>'
      + '<div class="pb"><b>Abschnitt E</b>: 12 hohe Zeilen (je 120pt) mit page-break-inside: avoid → keine Zeile darf geteilt sein.</div>'
      + `<table class="grid" cellpadding="0" cellspacing="0">${Array.from({ length: 12 }, (_, i) => `<tr><td class="tall">Hohe Zeile ${i + 1} (oben)<br><br><br><br><br><br><br>… (unten)</td></tr>`).join('')}</table>`)
  });

  const font = (f) => `<tr><td>${f}</td><td style="font-family: ${f}">Größe ÄÖÜ äöüß € © „Zitat“ – 0123456789 <b>fett</b> <i>kursiv</i></td></tr>`;
  const feat = (name, sample, cssNote = '') => `<tr><td>${name}${cssNote ? '<br><span class="note">' + cssNote + '</span>' : ''}</td><td>${sample}</td></tr>`;
  v.push({
    key: 'css2', file: '04-css2-matrix.pdf', title: 'CSS2-Matrix',
    question: 'Pro Zeile: sieht das Muster rechts so aus wie beschrieben? Welche Schriften gibt es wirklich (sonst Ersatzschrift)?',
    css: BASE_CSS + ' span.note { color: #777777; font-size: 7pt; } .b-dash { border: 2pt dashed #c00000; } .b-dot { border: 2pt dotted #c00000; } .b-dbl { border: 3pt double #c00000; }'
      + ' .bg { background-color: #0c65f4; color: #ffffff; padding: 6pt; } .ls { letter-spacing: 3pt; } .tt { text-transform: uppercase; } .lh { line-height: 18pt; }'
      + ' .pre { white-space: pre; font-family: Courier New, monospace; } .pl { white-space: pre-line; } .nw { white-space: nowrap; } .ul { text-decoration: underline; }'
      + ' table.cells td.first:first-child { color: #c00000; } table.cells tr:nth-child(2) td { background-color: #ffe680; } div.outer span.inner { color: #c00000; } div.outer > span.child { color: #008000; }'
      + ' .ib { display: inline-block; width: 60pt; border: 1pt solid #000000; } .fl { float: right; width: 80pt; background-color: #ffe680; } .abs { position: relative; left: 40pt; }'
      + ' .bgimg { background-image: url(' + TEST_PNG + '); height: 24pt; } .w50 { width: 50%; background-color: #cfe0ff; } .mm { width: 40mm; background-color: #cfe0ff; } .ov { width: 60pt; overflow: hidden; white-space: nowrap; border: 1pt solid #000000; }'
      + ' .min { min-height: 40pt; background-color: #eeeeee; } .va td { height: 30pt; border: 1pt solid #999999; }',
    html: doc('css2', '<h1>04 CSS2-Matrix</h1><p class="q">Frage: Was wird korrekt dargestellt? (Muster rechts mit Beschreibung links vergleichen)</p>'
      + '<table class="grid" cellpadding="0" cellspacing="0"><tbody>'
      + ['Arial', 'Helvetica', 'DejaVu Sans', 'DejaVuSansCondensed', 'Times New Roman', 'Courier New', 'Verdana', 'Tahoma', 'Calibri', 'Segoe UI', 'Liberation Sans', 'Georgia'].map(font).join('')
      + feat('Schriftgrößen 6/9/12/16pt', '<span style="font-size: 6pt">6pt</span> <span style="font-size: 9pt">9pt</span> <span style="font-size: 12pt">12pt</span> <span style="font-size: 16pt">16pt</span>')
      + feat('Unterstrichen, Großbuchstaben', '<span class="ul">unterstrichen</span> <span class="tt">wird groß</span>', 'text-decoration, text-transform')
      + feat('Rahmen gestrichelt / gepunktet / doppelt', '<span class="b-dash">dashed</span> <span class="b-dot">dotted</span> <span class="b-dbl">double</span>')
      + feat('Hintergrund + Padding 6pt', '<div class="bg">weiß auf blau</div>')
      + feat('letter-spacing 3pt', '<span class="ls">GESPERRT</span>', 'laut Quellen defekt')
      + feat('line-height 18pt', '<div class="lh">Zeile 1<br>Zeile 2</div>')
      + feat('white-space: pre (2 Leerzeichen, Zeilenumbruch)', '<div class="pre">A  B\nC   D</div>')
      + feat('white-space: pre-line', '<div class="pl">Zeile 1\nZeile 2</div>')
      + feat('white-space: nowrap (darf nicht umbrechen)', '<div class="nw">' + 'langer Text ohne Umbruch '.repeat(6) + '</div>')
      + feat('text-align rechts / mittig / Blocksatz', '<div style="text-align: right">rechts</div><div style="text-align: center">mittig</div><div style="text-align: justify">Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz Blocksatz</div>')
      + feat('vertical-align top / middle / bottom', '<table class="va" cellpadding="0" cellspacing="0"><tr><td style="vertical-align: top">oben</td><td style="vertical-align: middle">mitte</td><td style="vertical-align: bottom">unten</td></tr></table>')
      + feat(':first-child (rot) und :nth-child(2) (gelb)', '<table class="cells" cellpadding="0" cellspacing="0"><tr><td class="first">rot?</td><td>normal</td></tr><tr><td>gelb?</td><td>gelb?</td></tr></table>', 'CSS2 kennt :first-child, nicht :nth-child')
      + feat('Nachfahre (rot) / Kind-Selektor &gt; (grün)', '<div class="outer"><span class="inner">rot?</span> <span class="child">grün?</span></div>')
      + feat('inline-block 60pt', '<span class="ib">A</span><span class="ib">B</span>')
      + feat('float: right', '<div><div class="fl">rechts schwebend</div>Text links daneben</div>')
      + feat('position: relative; left: 40pt', '<div class="abs">40pt eingerückt?</div>')
      + feat('Breite 50% / 40mm', '<div class="w50">50 %</div><div class="mm">40 mm</div>')
      + feat('overflow: hidden (abgeschnitten)', '<div class="ov">sehr langer Text, der abgeschnitten werden soll</div>')
      + feat('min-height 40pt (grau)', '<div class="min">min-height</div>')
      + feat('Bild data:PNG 48×24 px', `<img src="${TEST_PNG}" width="48" height="24" alt=""> und doppelt: <img src="${TEST_PNG}" width="96" height="48" alt="">`)
      + feat('background-image data:PNG', '<div class="bgimg">&nbsp;</div>')
      + feat('colspan / Spaltenbreiten %', '<table class="grid" cellpadding="0" cellspacing="0"><tr><td colspan="2" style="background-color: #eeeeee">über 2 Spalten</td></tr><tr><td style="width: 30%">30%</td><td style="width: 70%">70%</td></tr></table>')
      + feat('Sonderzeichen', '&amp; &lt; &gt; &quot; &#8364; &auml; &szlig; ½ ± × ° µ ™ • … ✓')
      + '</tbody></table>')
  });

  v.push({
    key: 'rows500', file: '05-500-zeilen.pdf', title: '500 Zeilen',
    question: 'Wie lange dauert der Schritt (Flow-Log)? Sind alle 500 Zeilen da, keine geteilt?',
    css: BASE_CSS + ' tr.even td { background-color: #f2f2f2; }',
    html: doc('500', '<h1>05 Massentest 500 Zeilen</h1>' + grid(rows(500)))
  });

  // Stufe 2: Seiten selbst umbrechen, einzeln rendern, mergePdfs
  const N = 3;
  v.push({
    key: 'merge', file: '06-seite-n-von-N-merge.pdf', title: 'Seiten einzeln + mergePdfs',
    question: '3 Seiten, jede mit Kopf und Fuß „Seite n von 3“, Übertrag. Sind es genau 3 Seiten in richtiger Reihenfolge?',
    css: BASE_CSS + ' table.page { width: 100%; } td.head { height: 40pt; background-color: #ffe680; } td.foot { height: 20pt; background-color: #cfe0ff; text-align: right; } td.body { vertical-align: top; }',
    pages: Array.from({ length: N }, (_, i) => doc(`p${i + 1}`, `<table class="page" cellpadding="0" cellspacing="0"><tr><td class="head">KOPF Seite ${i + 1} – Übertrag: ${(i * 20 * 3.25 * 10.5).toFixed(2)}</td></tr><tr><td class="body">${grid(rows(20, i * 20 + 1))}</td></tr><tr><td class="foot">Seite ${i + 1} von ${N}</td></tr></table>`))
  });
  // Alternative ohne mergePdfs: eine HTML-Datei, Seitenblöcke mit <pagebreak /> getrennt (03 zeigte: das wirkt)
  const block = (i) => `<table class="page" cellpadding="0" cellspacing="0"><tr><td class="head">KOPF Seite ${i + 1}</td></tr><tr><td class="body">${grid(rows(20, i * 20 + 1))}</td></tr><tr><td class="foot">Seite ${i + 1} von ${N}</td></tr></table>`;
  v.push({
    key: 'pagebreak', file: '07-seiten-pagebreak.pdf', title: 'Seitenblöcke mit <pagebreak />',
    question: 'Genau 3 Seiten ohne Leerseite, jede mit Kopf und Fuß „Seite n von 3“?',
    css: v[v.length - 1].css,
    html: doc('pb', Array.from({ length: N }, (_, i) => block(i)).join('<pagebreak />'))
  });
  for (const x of v) {
    x.layout = A4;
    x.margin = MARGIN;
  }
  return v;
}

/** FlowScript für den Script-Step (Connector: File System). Liefert [{ filename, data }]. */
export function testSheetScript(variants = testVariants()) {
  const lines = ['open FileSystem;', '', '// IFS Report Designer: CSS2-Testblatt. Jede Datei beantwortet eine Frage (siehe Anmerkung im Flow).', ''];
  const lay = (l) => `{ pageSize: "${l.pageSize}", pageOrientation: "${l.pageOrientation}" }`;
  const mar = (m) => `{ marginTop: ${m.marginTop}, marginBottom: ${m.marginBottom}, marginLeft: ${m.marginLeft}, marginRight: ${m.marginRight} }`;
  const names = [];
  v: for (const [i, x] of variants.entries()) {
    const n = `pdf${i + 1}`;
    lines.push(`// ${x.file}: ${x.title}`);
    lines.push(`let css${i + 1} = ${verbatim(x.css)};`);
    if (x.pages) {
      x.pages.forEach((p, k) => {
        lines.push(`let page${i + 1}_${k + 1} = FileSystem.convertHtmlToPdf("p${k + 1}.pdf", ${verbatim(p)}, { css: css${i + 1}, layout: ${lay(x.layout)}, margin: ${mar(x.margin)} });`);
      });
      let acc = `page${i + 1}_1`;
      for (let k = 2; k <= x.pages.length; k++) {
        const out = k === x.pages.length ? n : `merged${i + 1}_${k}`;
        lines.push(`let ${out} = FileSystem.mergePdfs("${k === x.pages.length ? x.file : 'tmp.pdf'}", { data: ${acc}.data }, { data: page${i + 1}_${k}.data });`);
        acc = out;
      }
      names.push({ n, file: x.file });
      lines.push('');
      continue v;
    }
    lines.push(`let ${n} = FileSystem.convertHtmlToPdf("${x.file}", ${verbatim(x.html)}, { css: css${i + 1}, layout: ${lay(x.layout)}, margin: ${mar(x.margin)} });`);
    lines.push('');
    names.push({ n, file: x.file });
  }
  lines.push('return [');
  lines.push(names.map(({ n, file }) => `    { filename: "${file}", data: ${n}.data }`).join(',\n'));
  lines.push('];');
  return lines.join('\r\n');
}

/** Hinweistext für die Anmerkung im Flow und die Testanleitung. */
export function testQuestions(variants = testVariants()) {
  return variants.map((x) => `${x.file}: ${x.question}`).join('\n');
}

/**
 * Designer-Daten der Test-App: Start → Script „PDFs rendern“ (File System) → User-Step mit
 * Dateiliste → End. Kein Start-Parameter, kein IFS.
 */
export function buildTestFlow({ userId, fileSystemConnector, deterministic = false }) {
  if (!fileSystemConnector) throw new Error('Kein File-System-Connector gewählt.');
  const variants = testVariants();
  const f = createFlowBuilder({ userId, deterministic });
  const start = f.start();
  const render = f.script('CSS2-Testblatt rendern', 'testPdfs', testSheetScript(variants), { connector: fileSystemConnector, loadingMessage: 'PDFs werden gerendert …', after: start });
  const show = f.user('Ergebnis ansehen', [f.fileGallery('Test-PDFs (je Datei eine Frage, siehe Anmerkung)', 'testPdfs')], { after: render, buttons: [{ label: 'Fertig' }] });
  const end = f.end();
  show.buttons[0].to = end;
  show.connect();
  f.annotation('IFS Report Designer – CSS2-Testblatt\n\n' + testQuestions(variants), { x: 0, y: 160 }, { width: 900, height: 260 });
  return f.toDesigner();
}
