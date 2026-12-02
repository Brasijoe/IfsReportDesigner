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
