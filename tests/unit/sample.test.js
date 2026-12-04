// Läuft nur, wenn echte IFS-Beispieldateien bereitliegen (nicht im Repo, siehe tests/README.md).
import { normalizeReportXml, createEvaluator, parseXml } from '/src/lib/xml-utils.js';
import { parseXsd, enrichWithSample } from '/src/lib/xsd-sample.js';
import { createRenderer } from '/src/lib/rdl-render.js';

const get = (f) => fetch('/__samples/' + f).then((r) => (r.ok ? r.text() : null));
const files = await (await fetch('/__samples/index.json').then((r) => (r.ok ? r.json() : null)));

if (files) {
  test(`Echtes Layout ${files.rdl}: rendert ohne Warnungen, Werte wie im IFS-PDF`, async () => {
    const [rdl, xsd, xml] = await Promise.all([get(files.rdl), get(files.xsd), get(files.xml)]);
    const model = parseXsd(xsd);
    const { doc } = normalizeReportXml(xml, { reportId: files.reportId, namespace: model.targetNamespace });
    enrichWithSample(doc, model, { fillLists: false });
    const r = createRenderer({ evaluator: createEvaluator(doc), locale: 'en-US' });
    const el = r.renderReport(parseXml(rdl));
    document.body.innerHTML = '';
    document.body.appendChild(el);
    eq(r.warnings.map((w) => w.msg), []);
    for (const s of files.expect || []) ok(el.innerText.includes(s), `fehlt im HTML: ${s}`);
    for (const s of files.notExpect || []) ok(!el.innerText.includes(s), `sollte fehlen: ${s}`);
  });
}

if (files) {
  const { shapeFromModel, xmlToJson } = await import('/src/lib/data-json.js');
  const { importRdl } = await import('/src/lib/rdl-import.js');
  const { createDesignRenderer } = await import('/src/lib/design-render.js');
  const { validateDesign } = await import('/src/lib/design-schema.js');
  const { generateSample } = await import('/src/lib/xsd-sample.js');

  test(`Echtes Layout ${files.rdl}: Import ins Design-JSON ohne Restposten, gleicher Text wie .rdl-Renderer`, async () => {
    const [rdl, xsd, xml] = await Promise.all([get(files.rdl), get(files.xsd), get(files.xml)]);
    const model = parseXsd(xsd);
    const shape = shapeFromModel(model);
    const layout = parseXml(rdl);
    const { design, warnings, stats } = importRdl(layout, { shape, layoutName: files.rdl });
    eq(warnings.map((w) => `${w.where}: ${w.xpath} → ${w.error}`), []);
    eq(validateDesign(design), []);
    const check = (doc, what) => {
      const a = createRenderer({ evaluator: createEvaluator(doc), locale: 'en-US' });
      const elA = a.renderReport(layout);
      const b = createDesignRenderer({ locale: 'en-US' });
      const elB = b.render(design, xmlToJson(doc, shape));
      document.body.innerHTML = '';
      document.body.append(elA, elB);
      eq(b.warnings.map((w) => w.msg), [], what + ': Warnungen');
      const la = elA.innerText.split('\n');
      const lb = elB.innerText.split('\n');
      const diff = la.map((l, i) => (l !== lb[i] ? `${i}: "${l}" ≠ "${lb[i]}"` : null)).filter(Boolean).slice(0, 8);
      eq(diff, [], what + ': Unterschiede');
      eq(lb.length, la.length, what + ': Zeilenzahl');
    };
    const { doc } = normalizeReportXml(xml, { reportId: files.reportId, namespace: model.targetNamespace });
    enrichWithSample(doc, model, { fillLists: false });
    check(doc, 'IFS-Daten');
    const sample = normalizeReportXml(generateSample(model, { rows: 2 }), { reportId: files.reportId, namespace: model.targetNamespace }).doc;
    check(sample, 'Beispieldaten (2 Zeilen je Liste)');
    window.__designStats = { ...stats, bytes: JSON.stringify(design).length };
  });
}

if (files) {
  const { shapeFromModel, xmlToJson } = await import('/src/lib/data-json.js');
  const { importRdl } = await import('/src/lib/rdl-import.js');
  const { exportConnect } = await import('/src/lib/html-export.js');
  const { buildTemplate } = await import('/src/lib/flow-template.js');
  const { runTemplate } = await import('/src/lib/flow-template-run.js');
  const { generateSample } = await import('/src/lib/xsd-sample.js');

  test(`Echtes Layout ${files.rdl}: Flow-Vorlage liefert denselben Text wie der Connector-Export`, async () => {
    const [rdl, xsd, xml] = await Promise.all([get(files.rdl), get(files.xsd), get(files.xml)]);
    const model = parseXsd(xsd);
    const shape = shapeFromModel(model);
    const { design } = importRdl(parseXml(rdl), { shape, layoutName: files.rdl });
    const tpl = buildTemplate(design, shape);
    const txt = (h) => new DOMParser().parseFromString(h, 'text/html').body.textContent.replace(/\s+/g, '');
    for (const [what, src] of [['echtes XML', xml], ['Beispiel mit 3 Zeilen', generateSample(model, { rows: 3 })]]) {
      const { doc } = normalizeReportXml(src, { reportId: files.reportId, namespace: model.targetNamespace });
      const ref = exportConnect(design, xmlToJson(doc, shape), { locale: 'en-US' });
      const got = runTemplate(tpl, doc, { locale: 'en-US' });
      eq(txt(got), txt(ref.html), what);
    }
    window.__tplWarnings = tpl.warnings;
  });
}

if (files) {
  test(`Echtes Layout ${files.rdl}: RdReports-Modul erzeugt, Syntax grob gültig`, async () => {
    const { shapeFromModel } = await import('/src/lib/data-json.js');
    const { importRdl } = await import('/src/lib/rdl-import.js');
    const { buildTemplate } = await import('/src/lib/flow-template.js');
    const { generateReportsModule } = await import('/src/lib/flow-codegen.js');
    const { lintFlowScript } = await import('/src/lib/flowscript-lint.js');
    const [rdl, xsd] = await Promise.all([get(files.rdl), get(files.xsd)]);
    const shape = shapeFromModel(parseXsd(xsd));
    const { design } = importRdl(parseXml(rdl), { shape, layoutName: files.rdl });
    const tpl = buildTemplate(design, shape);
    const code = generateReportsModule([{ reportId: files.reportId, layoutName: '', name: 'x', tpl, packed: '' }]);
    eq(lintFlowScript(code), []);
    window.__realModuleSize = code.length;
    window.__realModule = code;
  });
}

if (files) {
  test(`Echtes Layout ${files.rdl}: Seitenumbruch durch Flow (Hauptliste, Seiten, Code)`, async () => {
    const { shapeFromModel } = await import('/src/lib/data-json.js');
    const { importRdl } = await import('/src/lib/rdl-import.js');
    const { buildTemplate } = await import('/src/lib/flow-template.js');
    const { runTemplatePages, pageCount, imageNames } = await import('/src/lib/flow-template-run.js');
    const { generateReportsModule } = await import('/src/lib/flow-codegen.js');
    const { lintFlowScript } = await import('/src/lib/flowscript-lint.js');
    const { normalizeReportXml, parseXml: px } = await import('/src/lib/xml-utils.js');
    const { generateSample } = await import('/src/lib/xsd-sample.js');
    const [rdl, xsd] = await Promise.all([get(files.rdl), get(files.xsd)]);
    const model = parseXsd(xsd);
    const shape = shapeFromModel(model);
    const { design } = importRdl(px(rdl), { shape, layoutName: files.rdl });
    const tpl = buildTemplate(design, shape, { paging: { mode: 'flow' } });
    ok(tpl.paged && tpl.paged.split, 'Hauptliste gefunden');
    ok(tpl.paged.rows.first >= 1 && tpl.paged.rows.next >= tpl.paged.rows.first, 'Zeilen je Seite geschätzt: ' + JSON.stringify(tpl.paged.rows));
    // Beispiel-XML aus der .xsd mit 60 Auftragszeilen; Zeilenanzeige einschalten (DISPLAY_CO_LINES = TRUE)
    const { doc } = normalizeReportXml(generateSample(model, { rows: 60 }), { reportId: files.reportId, namespace: model.targetNamespace });
    for (const e of Array.from(doc.getElementsByTagNameNS('*', 'DISPLAY_CO_LINES'))) e.textContent = 'TRUE';
    ok(doc.getElementsByTagNameNS('*', 'ORDER_LINE').length >= 20, 'Beispiel hat Auftragszeilen');
    const pages = runTemplatePages(tpl, doc, { locale: 'en-US' });
    ok(pages.length >= 2, 'mehrere Seiten: ' + pages.length + ' rows=' + JSON.stringify(tpl.paged.rows) + ' src=' + JSON.stringify(tpl.paged.split.src).slice(0, 300) + ' cond=' + JSON.stringify(tpl.paged.split.cond).slice(0, 200));
    ok(pages.every((h) => /^<!DOCTYPE/.test(h)), 'ganze Dokumente');
    const code = generateReportsModule([{ reportId: files.reportId, layoutName: '', name: 'x', tpl, packed: '' }]);
    eq(lintFlowScript(code), []);
    ok(Array.isArray(imageNames(tpl, doc)), 'Bildnamen');
    window.__pagedRows = tpl.paged.rows;
  });
}
