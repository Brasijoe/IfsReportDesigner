// Flow-Generator: Vorlage aus dem Design, Ausführung auf dem XML, FlowScript-Code.
import { normalizeReportXml, parseXml } from '/src/lib/xml-utils.js';
import { parseXsd } from '/src/lib/xsd-sample.js';
import { shapeFromModel, xmlToJson } from '/src/lib/data-json.js';
import { importRdl } from '/src/lib/rdl-import.js';
import { exportConnect } from '/src/lib/html-export.js';
import { buildTemplate, createExprCompiler } from '/src/lib/flow-template.js';
import { runTemplate } from '/src/lib/flow-template-run.js';
import { parse } from '/src/lib/expr.js';

const fx = (f) => fetch('/tests/fixtures/' + f).then((r) => r.text());
const demo = async () => {
  const model = parseXsd(await fx('demo.xsd'));
  const shape = shapeFromModel(model);
  const { doc } = normalizeReportXml(await fx('demo-full.xml'), { reportId: 'DEMO_INVOICE_REP', namespace: model.targetNamespace });
  const { design } = importRdl(parseXml(await fx('demo.rdl')), { shape });
  return { model, shape, doc, design, data: xmlToJson(doc, shape) };
};
const textOf = (html) => {
  const d = new DOMParser().parseFromString(html, 'text/html');
  return d.body.textContent.replace(/\s+/g, '');
};
window.__flowDemo = demo;

test('Flow-Vorlage: gleicher Text wie der Connector-Export (Demo)', async () => {
  const { shape, doc, design, data } = await demo();
  const tpl = buildTemplate(design, shape);
  const ref = exportConnect(design, data, { locale: 'en-US' });
  const got = runTemplate(tpl, doc, { locale: 'en-US' });
  eq(textOf(got), textOf(ref.html));
  ok(tpl.body.some((n) => n.t === 'each' || JSON.stringify(n).includes('"t":"each"')), 'Wiederholung vorhanden');
  eq(tpl.warnings, []);
});

test('Flow-Vorlage: leere Liste, Bedingungen, andere Daten', async () => {
  const { shape, doc, design } = await demo();
  const tpl = buildTemplate(design, shape);
  // Daten verändern: Zeilen löschen, Werte ändern
  const d2 = doc.cloneNode(true);
  for (const l of Array.from(d2.getElementsByTagNameNS('*', 'LINE'))) l.remove();
  const inv = d2.getElementsByTagNameNS('*', 'INVOICE_NO')[0];
  if (inv) inv.textContent = 'X<&>"1';
  const ref = exportConnect(design, xmlToJson(d2, shape), { locale: 'de-DE' });
  const got = runTemplate(tpl, d2, { locale: 'de-DE' });
  eq(textOf(got), textOf(ref.html));
  ok(got.includes('X&lt;&amp;&gt;&quot;1'), 'escaped');
});

test('Flow-Ausdrücke: Typen und Pfade über zusammengefasste Listen', async () => {
  const { shape } = await demo();
  const cx = createExprCompiler({ shape });
  const s = { items: [], depth: 0 };
  const p = cx.compile(parse('count(data.LINES)'), s);
  eq(p.type, 'num');
  eq(p.e.k, 'kids');
  eq(p.e.name, 'LINE');
  eq(p.e.base.name, 'LINES');
  eq(cx.compile(parse("data.INVOICE_NO == 'x'"), s).k, 'anycmp');
  eq(cx.compile(parse('variables.rhSysLogo'), s).k, 'var');
});

test('FlowScript: RdReports-Modul aus der Demo, Syntax grob gültig, Designs gepackt', async () => {
  const { generateReportsModule, pack, unpack, packedDesignsOf, numberPattern } = await import('/src/lib/flow-codegen.js');
  const { lintFlowScript } = await import('/src/lib/flowscript-lint.js');
  const { shape, design } = await demo();
  const tpl = buildTemplate(design, shape);
  const packed = await pack({ reportId: 'DEMO_INVOICE_REP', design });
  const code = generateReportsModule([{ reportId: 'DEMO_INVOICE_REP', layoutName: 'Demo.irg', name: 'Demo', tpl, packed }], { generatedAt: 'x' });
  eq(lintFlowScript(code), []);
  ok(/function render\(reportKey: text/.test(code), 'render()');
  ok(code.includes('if reportKey = "DEMO_INVOICE_REP" and layoutName = "Demo.irg"'), 'Dispatch');
  ok(code.includes('rdKids(rdKids(c.data, "LINES"), "LINE")'), 'zusammengefasste Liste als zwei Schritte');
  ok(!/`/.test(code), 'keine Template-Literale');
  const back = await unpack(packedDesignsOf(code)[0]);
  eq(back.design.report.id, design.report.id);
  eq(numberPattern({ minFrac: '2', maxFrac: '2', groupSize: '3', negNumFormat: '(1.1)' }), '#,##0.00;(#,##0.00)');
  eq(numberPattern({}), '#,##0.##########');
  window.__demoModule = code;
});

test('FlowScript: Gateway-Modul, Testblatt und Laufzeit-Flow', async () => {
  const { generateGatewayModule, buildRuntimeFlow } = await import('/src/lib/flow-codegen.js');
  const { lintFlowScript } = await import('/src/lib/flowscript-lint.js');
  const { testSheetScript } = await import('/src/lib/flow-testsheet.js');
  eq(lintFlowScript(generateGatewayModule(), { allowTemplates: true }), []);
  eq(lintFlowScript(testSheetScript()), []);
  const flow = buildRuntimeFlow({
    userId: '11111111-1111-4111-8111-111111111111', deterministic: true,
    ifsConnector: { id: 'i', name: 'IFS', type: 'Http.Rest' }, fileSystemConnector: { id: 'f', name: 'FS', type: 'FileSystem' },
    modules: { reports: { id: 'r', headVersionId: 'rv' }, gateway: { id: 'g', headVersionId: 'gv' } }
  });
  const steps = flow.data.filter((e) => e.type === 'step-created');
  eq(steps.map((s) => s.stepType), ['start', 'script', 'script', 'script', 'script', 'script', 'end']);
  eq(steps.filter((s) => s.stepType === 'script').map((s) => (s.configuration.connector || {}).id || null), ['i', 'i', null, 'f', 'i']);
  ok(/getImages/.test(steps[2].configuration.script) && /report\.html/.test(steps[4].configuration.script) && !/mergePdfs/.test(steps[4].configuration.script), 'Logos und ein PDF-Aufruf');
  eq(flow.assets.map((a) => a.assetId), ['r', 'g']);
  eq(flow.data.filter((e) => e.type === 'module-added').map((e) => e.name), ['RdReports', 'RdGateway']);
  eq(flow.data.filter((e) => e.type === 'arrow-created').length, 6);
  for (const s of steps.filter((x) => x.stepType === 'script')) eq(lintFlowScript(s.configuration.script), [], s.label);
});

test('Seitenumbruch durch Flow: Seiten je Liste, Kopf/Fuß, Seitenzahlen (Demo)', async () => {
  const { shape, doc, design } = await demo();
  const { runTemplatePages, runTemplateDoc, runTemplate, pageCount, imageNames, sectionsOf } = await import('/src/lib/flow-template-run.js');
  const { generateReportsModule } = await import('/src/lib/flow-codegen.js');
  const { lintFlowScript } = await import('/src/lib/flowscript-lint.js');
  eq([pageCount(3, 5, 10, 1), pageCount(5, 5, 10, 1), pageCount(6, 5, 10, 0), pageCount(16, 5, 10, 1), pageCount(15, 5, 10, 0)], [1, 2, 2, 3, 2]);
  // Viele Zeilen erzeugen
  const d2 = doc.cloneNode(true);
  const holder = Array.from(sectionsOf(d2.documentElement, 'DEMO_INVOICE_REP').data[0].children).find((c) => c.localName === 'LINES');
  const lines = Array.from(holder.children);
  ok(lines.length > 0, 'Demo hat Zeilen');
  for (let i = 0; i < 40; i++) holder.appendChild(lines[i % lines.length].cloneNode(true));
  const total = holder.children.length;
  const tpl = buildTemplate(design, shape, { paging: { mode: 'flow', first: 8, next: 12 } });
  ok(tpl.paged && tpl.paged.split, 'Liste gefunden');
  const pages = runTemplatePages(tpl, d2, { locale: 'en-US' });
  eq(pages.length, pageCount(total, 8, 12, tpl.paged.rows.post));
  const single = textOf(runTemplate(tpl, d2, { locale: 'en-US' }));
  // Jede Zeile genau einmal; Seiten sind vollständige HTML-Dokumente
  const lineNos = (h) => (new DOMParser().parseFromString(h, 'text/html').body.querySelectorAll('tr').length);
  ok(pages.every((h) => /^<!DOCTYPE/.test(h) && /<\/html>\s*$/.test(h)), 'ganze Dokumente');
  ok(pages.slice(1).every((h) => lineNos(h) > 0), 'Folgeseiten haben Zeilen');
  ok(textOf(pages.join('')).length >= single.length * 0.9, 'Inhalt vollständig');
  const one = runTemplateDoc(tpl, d2, { locale: 'en-US' });
  eq(one.split('<pagebreak />').length, pages.length, 'ein Dokument, Seiten mit <pagebreak />');
  ok(/^<!DOCTYPE/.test(one) && (one.match(/<!DOCTYPE/g) || []).length === 1, 'nur ein Dokumentkopf');
  const code = generateReportsModule([{ reportId: 'DEMO_INVOICE_REP', layoutName: '', name: 'Demo', tpl, packed: '' }], { generatedAt: 'x' });
  eq(lintFlowScript(code), []);
  ok(/join\(pages, "<pagebreak \/>"\)/.test(code), 'html mit <pagebreak />');
  ok(/rdPageCount\(count\(all\), 8, 12/.test(code) && /function images\(/.test(code), 'Seitenfunktionen im Code');
  eq(imageNames(tpl, doc).every((n) => typeof n === 'string'), true);
});

test('Connector-Lint: live geprüfte Grenzen (float, text-transform, Rahmenstile, page-break, ✓)', async () => {
  const { lintConnect } = await import('/src/lib/html-export.js');
  const found = lintConnect('<div style="float: right; border-top: 1pt dashed #000000">✓</div>', 'p { page-break-after: always; text-transform: uppercase; }').join(' | ');
  for (const w of ['float', 'text-transform', 'Rahmen gestrichelt', 'page-break-before/after', 'Zeichen']) ok(found.includes(w), w);
  ok(!/(^| )transform \(/.test(found), 'text-transform zählt nicht als transform');
  eq(lintConnect('<td style="border-top: 1pt solid #000000">ok</td>', 'td { text-align: right; }'), []);
});
