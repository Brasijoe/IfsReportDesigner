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
