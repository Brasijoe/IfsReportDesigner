import { formatNumber, formatDateTime } from '/src/lib/format.js';
import { parseReportMetadata, paramLabel } from '/src/lib/odata-metadata.js';
import { reportIdToProjection } from '/src/lib/ifs-api.js';
import { normalizeReportXml, createEvaluator, parseXml, splitArgs } from '/src/lib/xml-utils.js';
import { parseXsd, generateSample, enrichWithSample, humanize } from '/src/lib/xsd-sample.js';
import { createRenderer, describeLayout } from '/src/lib/rdl-render.js';
import { tokenEndpointFor, normalizeBaseUrl } from '/src/lib/ifs-auth.js';
import * as C from '/src/lib/crypto.js';

const fx = (f) => fetch('/tests/fixtures/' + f).then((r) => r.text());
const NF2 = { groupSize: '3', minInt: '1', minFrac: '2', maxFrac: '2', negNumFormat: '-1.1', negSign: '#BASEONLOCALE#', groupSymbol: '#BASEONLOCALE#', decimalSymbol: '#BASEONLOCALE#' };

test('Zahlenformat: Nachkommastellen, Gruppierung, Locale', () => {
  eq(formatNumber('1234.5', NF2, 'en-US'), '1,234.50');
  eq(formatNumber('1234.5', NF2, 'de-DE'), '1.234,50');
  eq(formatNumber('0', NF2, 'en-US'), '0.00');
  eq(formatNumber('', NF2, 'en-US'), '');
  eq(formatNumber('abc', NF2, 'en-US'), 'abc');
});
test('Zahlenformat: -1 = Stellen wie geliefert, Negativformate', () => {
  eq(formatNumber('1.5', { ...NF2, minFrac: '-1', maxFrac: '-1' }, 'en-US'), '1.5');
  eq(formatNumber('2', { ...NF2, minFrac: '-1', maxFrac: '-1' }, 'en-US'), '2');
  eq(formatNumber('-1234.5', { ...NF2, negNumFormat: '(1.1)' }, 'en-US'), '(1,234.50)');
  eq(formatNumber('-3', NF2, 'en-US'), '-3.00');
  eq(formatNumber('1234.5', { ...NF2, groupSymbol: "'", decimalSymbol: ',' }, 'en-US'), "1'234,50");
});
test('Datum: short/none und short/medium wie im IFS-PDF', () => {
  eq(formatDateTime('2026-10-16T10:23:20', { dateFormat: 'short', timeFormat: 'none' }, 'en-US'), '10/16/26');
  eq(formatDateTime('2027-01-28T00:00:00', { dateFormat: 'short', timeFormat: 'medium' }, 'en-US'), '1/28/27 12:00:00 AM');
  eq(formatDateTime('kein Datum', { dateFormat: 'short' }, 'en-US'), 'kein Datum');
});
test('Projection-Name aus Report-ID', () => {
  eq(reportIdToProjection('CUSTOMER_ORDER_CONF_REP'), 'CustomerOrderConfRep');
  eq(reportIdToProjection('DEMO_INVOICE_REP'), 'DemoInvoiceRep');
});
test('Auth: Token-Endpoint und URL-Normalisierung', () => {
  eq(normalizeBaseUrl(' ifs.example.com/main/x '), 'https://ifs.example.com');
  eq(tokenEndpointFor('https://ifs.example.com/', 'prod'), 'https://ifs.example.com/auth/realms/prod/protocol/openid-connect/token');
});
test('$metadata: Parameter, Enum, Actions generisch erkannt', async () => {
  const m = parseReportMetadata(await fx('demo-metadata.xml'));
  eq(m.entitySet, 'VirtualOrderReports');
  eq(m.orderAction, 'IfsApp.DemoInvoiceRep.VirtualOrderReport_OrderReport');
  eq(m.defaultFunction, 'IfsApp.DemoInvoiceRep.VirtualOrderReport_Default');
  eq(m.defaultTakesCompany, true);
  eq(m.params.map((p) => p.name), ['ParamInvoiceNo', 'ParamCompany', 'ParamPrintMode']);
  eq(m.params[2].enumMembers, ['Original', 'Copy']);
  eq(paramLabel('ParamOrderNo'), 'Order No');
});
test('Crypto: verschlüsseln, entschlüsseln, falsches Passwort', async () => {
  const salt = C.generateSalt();
  const k = await C.deriveKey('geheim123', salt);
  const enc = await C.encryptText(k, 'client-secret');
  eq(await C.decryptText(k, enc), 'client-secret');
  const wrong = await C.deriveKey('falsch', salt);
  eq(await C.checkVerifier(wrong, await C.makeVerifier(k)), false);
});
test('XML: Daten-XML wird in _REQUEST-Hülle mit Namespace gepackt', async () => {
  const { doc, wrapped, namespace } = normalizeReportXml(await fx('demo-data.xml'), { reportId: 'DEMO_INVOICE_REP' });
  eq(wrapped, true);
  eq(namespace, 'urn:ifsworld-com:demo_invoice_rep');
  const ev = createEvaluator(doc);
  eq(ev.string('/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP/tns:INVOICE_NO'), 'INV-42');
  eq(ev.boolean("tns:DEMO_INVOICE_REP/tns:SHOW_NOTE = 'TRUE'"), false);
});
test('XPath: IFS-Erweiterungen strCase/pageNumber', async () => {
  const { doc } = normalizeReportXml(await fx('demo-full.xml'));
  const ev = createEvaluator(doc);
  eq(ev.string('vldtstr:strCase(1,/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP_TRANSLATIONS/tns:REPORT_TEXTS/tns:FOOTER_TITLES)'), 'Phone');
  eq(ev.string("concat('Page ', vldtstr:pageNumber(), ' (', vldtstr:totalPages(), ')')"), 'Page 1 (1)');
  eq(splitArgs("a, f(b, c), 'x,y'"), ['a', 'f(b, c)', "'x,y'"]);
});
test('XSD: Beispieldaten mit Wiederholzeilen und Beschriftungen', async () => {
  const model = parseXsd(await fx('demo.xsd'));
  eq(model.targetNamespace, 'urn:ifsworld-com:demo_invoice_rep');
  const doc = generateSample(model, { rows: 4 });
  const ev = createEvaluator(doc);
  eq(ev.string('count(/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP/tns:LINES/tns:LINE)'), '4');
  eq(ev.string('/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP_TRANSLATIONS/tns:ATTRIBUTE_DISPLAY_TEXTS/tns:INVOICE_NO'), 'Invoice No');
  eq(ev.string('/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP/tns:SHOW_NOTE'), 'TRUE');
  ok(!isNaN(Number(ev.string('/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP/tns:LINES/tns:LINE[2]/tns:AMOUNT'))), 'float-Beispielwert');
  eq(humanize('ORDER_NO'), 'Order No');
});
test('XSD: echte Daten ergänzen (leere Liste + fehlende Beschriftungen)', async () => {
  const model = parseXsd(await fx('demo.xsd'));
  const { doc } = normalizeReportXml(await fx('demo-data.xml'), { reportId: 'DEMO_INVOICE_REP', namespace: model.targetNamespace });
  const added = enrichWithSample(doc, model, { rows: 2, fillLists: true });
  eq(added.translations, true);
  eq(added.lists, ['DEMO_INVOICE_REP/LINES/LINE']);
  const ev = createEvaluator(doc);
  eq(ev.string('count(//tns:LINES/tns:LINE)'), '3'); // 2 Daten + 1 in den Beschriftungen
  eq(ev.string('/tns:DEMO_INVOICE_REP_REQUEST/tns:DEMO_INVOICE_REP/tns:INVOICE_NO'), 'INV-42');
});

async function renderDemo(xmlFile, opts = {}) {
  const { doc } = normalizeReportXml(await fx(xmlFile), { reportId: 'DEMO_INVOICE_REP' });
  const r = createRenderer({ evaluator: createEvaluator(doc), locale: 'en-US', ...opts });
  const el = r.renderReport(parseXml(await fx('demo.rdl')), { pageType: opts.pageType || 'first' });
  document.body.innerHTML = '';
  document.body.appendChild(el);
  return { r, el };
}

test('Renderer: Kopf, Formate, Wiederholzeilen, Fuß', async () => {
  const { r, el } = await renderDemo('demo-full.xml');
  const txt = el.innerText;
  for (const s of ['Invoice', 'Invoice Number:', 'INV-42', '10/16/26', 'Customer: ACME Ltd', 'Widget', 'Gadget', '1,000.00', '234.50', '1.5', '(1,234.50)', 'Address', 'Phone', 'Page 1 (1)']) ok(txt.includes(s), `fehlt: ${s}`);
  ok(!txt.includes('Hidden note'), 'Bedingung nicht angewendet');
  eq(r.stats.repeatedRows, 2);
  eq(r.warnings, []);
  eq(el.querySelectorAll('tbody tr.rd-repeat').length, 2);
  ok(el.querySelector('.rd-head') && el.querySelector('.rd-foot'), 'Kopf/Fuß');
  ok(el.querySelector('.rd-graphic').textContent.includes('logo.gif'), 'Bild-Platzhalter');
});
test('Renderer: Ausgeblendete zeigen markiert sie statt sie wegzulassen', async () => {
  const { el } = await renderDemo('demo-full.xml', { conditions: 'show' });
  const hidden = [...el.querySelectorAll('.rd-hidden')].map((x) => x.textContent);
  ok(hidden.includes('Hidden note'), 'Hidden note markiert');
});
test('Renderer: Folgeseite nutzt eigenen Kopf', async () => {
  const { el } = await renderDemo('demo-full.xml', { pageType: 'repeating' });
  ok(el.innerText.includes('Invoice INV-42'), 'Folgeseitenkopf');
  ok(!el.innerText.includes('Customer: ACME Ltd'), 'kein Erste-Seite-Kopf');
});
test('Renderer: leere Liste ohne show-table-when-empty', async () => {
  const { el } = await renderDemo('demo-data.xml');
  ok(el.querySelector('.rd-empty-table'), 'Hinweis auf leere Liste');
  ok(!el.innerText.includes('Widget'));
});
test('Layout-Kurzinfo', async () => {
  const info = describeLayout(parseXml(await fx('demo.rdl')));
  eq(info.reportId, 'DEMO_INVOICE_REP');
  eq(info.pageTypes, ['first', 'repeating']);
  eq(info.counts.tables, 3);
});
