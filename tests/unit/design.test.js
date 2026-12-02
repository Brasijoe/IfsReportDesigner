// Design-JSON: Daten-JSON, Ausdrücke, XPath-Umsetzung, .rdl-Import, Renderer, Schema.
import { parseXml, normalizeReportXml, createEvaluator } from '/src/lib/xml-utils.js';
import { parseXsd, generateSample } from '/src/lib/xsd-sample.js';
import { shapeFromModel, xmlToJson, listPaths } from '/src/lib/data-json.js';
import { createExpressionEngine, parse, pathsOf, quote } from '/src/lib/expr.js';
import { createXPathConverter } from '/src/lib/xpath-convert.js';
import { importRdl } from '/src/lib/rdl-import.js';
import { createDesignRenderer } from '/src/lib/design-render.js';
import { createRenderer } from '/src/lib/rdl-render.js';
import { validateDesign } from '/src/lib/design-schema.js';

const fx = (f) => fetch('/tests/fixtures/' + f).then((r) => r.text());
const demo = async () => {
  const model = parseXsd(await fx('demo.xsd'));
  const shape = shapeFromModel(model);
  const { doc } = normalizeReportXml(await fx('demo-full.xml'), { reportId: 'DEMO_INVOICE_REP', namespace: model.targetNamespace });
  return { model, shape, doc, data: xmlToJson(doc, shape), rdl: parseXml(await fx('demo.rdl')) };
};

test('Daten-JSON: Abschnitte, Listen per Schema, leere Werte', async () => {
  const { data } = await demo();
  eq(data.report, 'DEMO_INVOICE_REP');
  eq(data.data.INVOICE_NO, 'INV-42');
  eq(Array.isArray(data.data.LINES), true, 'LINES ist Liste');
  eq(data.data.LINES.map((l) => l.ITEM), ['Widget', 'Gadget']);
  eq(data.labels.REPORT_TEXTS.TITLE, 'Invoice');
  eq(Array.isArray(data.labels.ATTRIBUTE_DISPLAY_TEXTS.LINES), false, 'Beschriftungen keine Liste');
  eq(data.labels.ATTRIBUTE_DISPLAY_TEXTS.LINES.LINE.QTY, 'Qty');
  const paths = listPaths(data).map((p) => p.path);
  ok(paths.includes('data.LINES[].AMOUNT'), 'Pfad data.LINES[].AMOUNT');
});

test('Daten-JSON: ohne Schema geraten, Archiv-Variablen als Map', () => {
  const doc = parseXml('<X_REQUEST><X><A>1</A><L><I><V>a</V></I><I><V>b</V></I></L><N xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:nil="1"/></X><X_ARCHIVE_VARIABLES><VARIABLE><NAME>rhSysLogo</NAME><VALUE>logo.gif</VALUE></VARIABLE></X_ARCHIVE_VARIABLES></X_REQUEST>');
  const j = xmlToJson(doc);
  eq(j.data.A, '1');
  eq(j.data.L.map((x) => x.V), ['a', 'b']);
  eq(j.data.N, null);
  eq(j.variables, { rhSysLogo: 'logo.gif' });
});

test('Ausdrücke: Pfade, Zeilen-Scope, Filter, Funktionen, Vergleiche', () => {
  const E = createExpressionEngine();
  const root = { data: { NO: '7', AMT: '0', L: [{ N: 'a', Q: '2' }, { N: 'b', Q: '3' }], E: [], S: null }, labels: { T: 'x,y,z' }, variables: { logo: 'l.gif' } };
  const ctx = { root, item: null, aliases: {} };
  eq(E.string('data.NO', ctx), '7');
  eq(E.string("concat('Nr ', data.NO)", ctx), 'Nr 7');
  eq(E.value('count(data.L)', ctx), 2);
  eq(E.value('sum(data.L.Q)', ctx), 5);
  eq(E.string("data.L[N == 'b'].Q", ctx), '3');
  eq(E.string('data.L[1].N', ctx), 'b');
  eq(E.string('item(labels.T, 2)', ctx), 'z');
  eq(E.boolean('data.AMT != 0', ctx), false);
  eq(E.boolean("data.S == ''", ctx), true);
  eq(E.boolean('count(data.E) > 0', ctx), false);
  eq(E.boolean("data.L.N == 'b'", ctx), true, 'Liste: irgendein Element');
  eq(E.boolean("!(data.NO == '7') || data.NO > 5 && true", ctx), true);
  const row = { ...ctx, item: root.data.L[0], aliases: { LINE: root.data.L[0] } };
  eq(E.string("concat(N, '/', LINE.Q, '/', data.NO)", row), 'a/2/7');
  eq(E.string('if(Q > 1, upper(N), \'-\')', row), 'A');
  eq(pathsOf('concat(data.NO, LINE.Q)'), ['data.NO', 'LINE.Q']);
  eq(E.string(quote("it's"), ctx), "it's");
  let err = null;
  try { parse('data.(x'); } catch (e) { err = e; }
  ok(err, 'Syntaxfehler erkannt');
});

test('XPath → Ausdruck: absolut, relativ in Wiederholung, Beschriftungen, Variablen, Funktionen', async () => {
  const { shape } = await demo();
  const c = createXPathConverter({ shape, reportId: 'DEMO_INVOICE_REP' });
  const R = ['DEMO_INVOICE_REP_REQUEST'];
  eq(c.toExpr('/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP/tns:INVOICE_NO', R), 'data.INVOICE_NO');
  eq(c.toExpr("tns:DEMO_INVOICE_REP/tns:SHOW_NOTE = 'TRUE'", R), "data.SHOW_NOTE == 'TRUE'");
  eq(c.toExpr('vldtstr:strCase(1,/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP_TRANSLATIONS/tns:REPORT_TEXTS/tns:FOOTER_TITLES)', R), 'item(labels.REPORT_TEXTS.FOOTER_TITLES, 1)');
  eq(c.toExpr("concat('Page ', vldtstr:pageNumber(), ' (', vldtstr:totalPages(), ')')", R), "concat('Page ', pageNumber(), ' (', totalPages(), ')')");
  const rep = c.repeatOf('/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP/tns:LINES/tns:LINE', R);
  eq([rep.source, rep.as], ['data.LINES', 'LINE']);
  const sc = [{ xml: rep.xml, depth: rep.xml.length, as: rep.as }];
  eq(c.toExpr('tns:ITEM', rep.xml, sc), 'ITEM');
  eq(c.toExpr('../../tns:TOTAL > 0', rep.xml, sc), 'data.TOTAL > 0');
  eq(c.toExpr('count(../tns:LINE)', rep.xml, sc), 'count(data.LINES)');
  eq(c.toExpr("count(/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP/tns:LINES/tns:LINE[tns:QTY > 1 and tns:ITEM != ''])", R), "count(data.LINES[QTY > 1 && ITEM != ''])");
  eq(c.toExpr('string-length(tns:DEMO_INVOICE_REP/tns:CUSTOMER) = 0 or (1 + 2) * 3 > 4', R), 'len(data.CUSTOMER) == 0 || (1 + 2) * 3 > 4');
  // Archiv-Variablen
  const cv = createXPathConverter({ shape: null, reportId: 'X' });
  eq(cv.toExpr("/X_REQUEST/X_ARCHIVE_VARIABLES/VARIABLE[NAME='rhSysLogo']/VALUE", ['X_REQUEST']), 'variables.rhSysLogo');
  let err = null;
  try { c.toExpr('//tns:ITEM', R); } catch (e) { err = e; }
  ok(err && /nicht unterstützt/.test(err.message), '"//" wird abgelehnt');
});

test('Import .rdl → Design-JSON: alles umgesetzt, Schema gültig', async () => {
  const { shape, rdl } = await demo();
  const { design, warnings, stats } = importRdl(rdl, { shape, layoutName: 'DemoInvoiceRep.rdl' });
  eq(warnings, []);
  eq(stats.converted, stats.expressions);
  eq(design.format, 'rd-design/1');
  eq(design.report.id, 'DEMO_INVOICE_REP');
  const tables = JSON.stringify(design).match(/"repeat":\{[^}]*\}/g);
  eq(tables, ['"repeat":{"source":"data.LINES","as":"LINE"}']);
  eq(validateDesign(design), []);
  // Prüfung schlägt bei kaputtem Design an
  const bad = JSON.parse(JSON.stringify(design));
  bad.body.elements.push({ id: 'x1', type: 'text', value: 'data.(' });
  bad.areas[Object.keys(bad.areas)[0]].elements.push({ id: 'x2', type: 'nope' });
  const errs = validateDesign(bad);
  ok(errs.some((e) => /Ausdruck/.test(e.message)), 'Ausdruck geprüft: ' + JSON.stringify(errs));
  ok(errs.length >= 2, 'beide Fehler gefunden');
});

test('Renderer Design-JSON: gleicher Text wie der .rdl-Renderer (Demo)', async () => {
  const { shape, rdl, doc, data } = await demo();
  const { design } = importRdl(rdl, { shape });
  const oldR = createRenderer({ evaluator: createEvaluator(doc), locale: 'en-US' });
  const a = oldR.renderReport(rdl);
  const newR = createDesignRenderer({ locale: 'en-US' });
  const b = newR.render(design, data);
  document.body.innerHTML = '';
  document.body.append(a, b);
  eq(b.innerText, a.innerText);
  eq(newR.warnings, []);
  for (const s of ['INV-42', 'Widget', '1,000.00', '(1,234.50)', 'Page 1 (1)']) ok(b.innerText.includes(s), 'fehlt ' + s);
  ok(!b.innerText.includes('Hidden note'), 'Bedingung angewendet');
  const line = [...newR.registry.values()].find((r) => r.el.value === 'ITEM');
  eq(line.count, 2);
  eq(line.scopes.map((s) => s.path), ['data.LINES[]']);
  // Beispieldaten aus dem Schema
  const model = parseXsd(await fx('demo.xsd'));
  const sample = normalizeReportXml(generateSample(model, { rows: 3 }), { reportId: 'DEMO_INVOICE_REP', namespace: model.targetNamespace }).doc;
  const c = createDesignRenderer().render(design, xmlToJson(sample, shape));
  document.body.innerHTML = '';
  document.body.append(c);
  eq(c.querySelectorAll('tbody tr.rd-repeat').length, 3);
});

test('Ausrichtungslinien: Kante, Mitte, Bereich, gleiche Abstände, Größe', async () => {
  const { snapRect } = await import('/src/lib/snap.js');
  const area = { w: 600, h: 200 };
  const A = { x: 10, y: 10, w: 100, h: 20 };
  // linke Kante 3 px neben A.x → rastet auf 10
  let r = snapRect({ x: 13, y: 60, w: 50, h: 20 }, [A], area);
  eq(r.dx, -3);
  ok(r.guides.some((g) => g.axis === 'x' && g.pos === 10), 'Linie bei x=10');
  // Mitte auf Bereichsmitte (300)
  r = snapRect({ x: 248, y: 100, w: 50, h: 20 }, [A], area);
  eq(r.dx, 2);
  // gleiche Abstände: A(10..110) B(130..230) → Lücke 20; C rastet bei 250
  const B = { x: 130, y: 10, w: 100, h: 20 };
  r = snapRect({ x: 253, y: 11, w: 40, h: 18 }, [A, B], area);
  eq(r.dx, -3);
  ok(r.gaps.length >= 2, 'Abstandsmarken');
  // weit weg: nichts
  r = snapRect({ x: 400, y: 150, w: 30, h: 7 }, [A], area);
  eq([r.dx, r.dy, r.guides.length], [0, 0, 0]);
  // Größe ändern: rechte Kante auf A.right (110)
  r = snapRect({ x: 20, y: 60, w: 87, h: 20 }, [A], area, { mode: 'resize' });
  eq(r.dx, 3);
});

test('Einfügen mit automatischem Anordnen: unten, rechts, frei, ohne Anordnen', async () => {
  const { insertAbs } = await import('/src/lib/arrange.js');
  const mk = () => [
    { id: 'a', type: 'text', value: "''", box: { left: '1cm', top: '1cm', width: '4cm', height: '0.5cm' } },
    { id: 'b', type: 'text', value: "''", box: { left: '1cm', top: '2cm', width: '4cm', height: '0.5cm' } },
    { id: 'c', type: 'text', value: "''", box: { left: '8cm', top: '2cm', width: '4cm', height: '0.5cm' } }
  ];
  let L = mk();
  let n = { id: 'n', type: 'text', value: "''", box: { width: '4cm', height: '0.5cm' } };
  let r = insertAbs(L, n, { target: L[0], side: 'bottom' });
  eq([n.box.left, n.box.top], ['1cm', '1.6cm']);
  eq(r.moved, ['b'], 'nur b liegt darunter in derselben Spalte');
  eq(L[2].box.top, '2.6cm');
  eq(L[3].box.top, '2cm', 'c (andere Spalte) bleibt');
  eq(L.map((x) => x.id), ['a', 'n', 'b', 'c']);
  L = mk();
  n = { id: 'n', type: 'text', value: "''", box: { width: '2cm', height: '0.5cm' } };
  r = insertAbs(L, n, { target: L[1], side: 'right' });
  eq([n.box.left, n.box.top, r.moved], ['5.1cm', '2cm', ['c']]);
  eq(L.find((x) => x.id === 'c').box.left, '10.1cm');
  L = mk();
  n = { id: 'n', type: 'text', value: "''", box: { width: '2cm', height: '0.5cm' } };
  r = insertAbs(L, n, { target: L[0], side: 'bottom', auto: false });
  eq(r.moved, []);
  L = mk();
  n = { id: 'n', type: 'text', value: "''" };
  r = insertAbs(L, n, { side: 'free', at: { x: 1.5, y: 2.1 } });
  eq(r.moved, ['b'], 'frei abgelegt auf b → b rückt');
  eq(n.box.top, '2cm');
  eq(r.bottom, 3.1);
});

test('Wert-Assistent: Regeln und Zusammensetzen werden zu Ausdrücken', async () => {
  const { ruleToExpr, describeRule } = await import('/src/lib/value-rules.js');
  const E = createExpressionEngine();
  const ctx = { root: { data: { A: '', B: 'Bern', N: '5', C: 'CH' } }, item: null, aliases: {} };
  const cases = { kind: 'cases', cases: [
    { match: 'all', when: [{ field: 'data.A', op: 'notEmpty' }], then: { t: 'field', v: 'data.A' } },
    { match: 'all', when: [{ field: 'data.N', op: 'gt', value: '3' }, { field: 'data.C', op: 'eq', value: 'CH' }], then: { t: 'text', v: "Schweiz's" } }
  ], else: { t: 'field', v: 'data.B' } };
  const x = ruleToExpr(cases);
  eq(E.string(x, ctx), "Schweiz's");
  ctx.root.data.A = 'Zürich';
  eq(E.string(x, ctx), 'Zürich', 'erste zutreffende Regel gewinnt');
  ctx.root.data.A = '';
  ctx.root.data.C = 'DE';
  eq(E.string(x, ctx), 'Bern', 'sonst');
  ok(/Wenn data.A ist nicht leer/.test(describeRule(cases)));
  const join = { kind: 'join', parts: [{ t: 'field', v: 'data.A' }, { t: 'field', v: 'data.B' }, { t: 'text', v: 'CH' }], sep: ', ', skipEmpty: true };
  eq(E.string(ruleToExpr(join), ctx), 'Bern, CH', 'leere Teile fallen weg');
  eq(E.string(ruleToExpr({ ...join, skipEmpty: false }), ctx), ', Bern, CH');
  eq(validateDesign({ format: 'rd-design/1', report: { id: 'X' }, page: { width: '21cm', height: '29.7cm' }, pages: { first: ['page-body'] }, areas: {}, body: { elements: [{ id: 'e1', type: 'text', value: ruleToExpr(join), rule: join }] } }), []);
});

test('Felder in Klartext: Namen aus IFS-Beschriftungen, sonst aus dem Elementnamen; Format raten', async () => {
  const { buildFieldIndex, absKey, humanize, guessFormat } = await import('/src/lib/field-names.js');
  const { data } = await demo();
  const idx = buildFieldIndex(data);
  eq(idx.get('data.INVOICE_NO').name, 'Invoice Number', 'Beschriftung ohne Doppelpunkt');
  eq(idx.get('data.LINES.QTY').name, 'Qty');
  eq(idx.get('data.LINES.QTY').labelPath, 'labels.ATTRIBUTE_DISPLAY_TEXTS.LINES.LINE.QTY');
  eq(idx.get('data.CUSTOMER').name, 'Customer', 'ohne Beschriftung: aus dem Namen');
  eq(idx.get('data.LINES.QTY').groupName, 'Lines');
  eq(idx.itemName('data.LINES[]'), 'LINE');
  eq(humanize('CUSTOMER_PO_NO'), 'Customer Po No');
  eq(absKey('QTY', [{ as: 'LINE', path: 'data.LINES[]' }]), 'data.LINES.QTY');
  eq(absKey("concat(a, 'b')"), null);
  eq(guessFormat('2026-10-16T00:00:00').type, 'datetime');
  eq(guessFormat('12.5').type, 'number');
  eq(guessFormat('ACME'), null);
});
