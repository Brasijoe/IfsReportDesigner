// Nachgebaute IFS-Cloud-Instanz (https://ifs.test) für den End-to-End-Test. Antworten im Aufbau,
// den die HAR-Mitschnitte und das live geprüfte $metadata zeigen (26R1).
import fs from 'node:fs';
import path from 'node:path';

export const IFS = 'https://ifs.test';
const CLIENT = { id: 'rd-client', secret: 'test-secret', token: 'tok-1' };

export function createMockIfs({ fixtures, samplesDir }) {
  const f = (n) => fs.readFileSync(path.join(fixtures, n));
  const sample = (n) => fs.readFileSync(path.join(samplesDir, n));
  const hasSamples = samplesDir && fs.existsSync(path.join(samplesDir, 'rd-test.json'));
  const log = [];
  const state = { printed: new Set(), polls: 0, params: null, created: null, unknown: [] };

  const reports = [
    { ReportId: 'DEMO_INVOICE_REP', ReportTitle: 'Demo Invoice', ModuleName: 'Test', ReportMode: 'PLSQL1.2', layouts: [
      { LayoutName: 'DemoInvoiceRep.rdl', LayoutTitle: 'Portrait', LayoutType: 'Report Designer', Status: 'Active', PaperFormat: 'A4', IsCoreLayout: true },
      { LayoutName: 'DemoInvoiceRep.irg', LayoutTitle: 'Gateway', LayoutType: 'External Reports Gateway', Status: 'Active', IsCoreLayout: false }
    ] }
  ];
  if (hasSamples) {
    const idx = JSON.parse(sample('rd-test.json'));
    reports.push({ ReportId: idx.reportId, ReportTitle: 'Sample from IFS', ModuleName: 'Sample', ReportMode: 'PLSQL1.2', sample: idx, layouts: [{ LayoutName: idx.rdl, LayoutTitle: 'Portrait', LayoutType: 'Report Designer', Status: 'Active', IsCoreLayout: true }] });
  }
  const byId = (id) => reports.find((r) => r.ReportId === id);
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

  async function handler(original) {
    // Jede Antwort mit CORS-Kopf (die echte Extension braucht ihn dank Host-Berechtigung nicht).
    const route = {
      request: () => original.request(),
      fulfill: (o) => original.fulfill({ ...o, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', ...(o.headers || {}), ...(o.contentType ? { 'Content-Type': o.contentType } : {}) } })
    };
    const req = route.request();
    const url = new URL(req.url());
    const p = decodeURIComponent(url.pathname);
    const method = req.method();
    const body = req.postData();
    log.push({ method, path: p + decodeURIComponent(url.search), body, auth: req.headers()['authorization'] });

    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' } });
    if (p === '/main/ifsapplications/web/') return route.fulfill({ status: 302, headers: { location: `${IFS}/auth/realms/demo/protocol/openid-connect/auth?client_id=IFS_aurena` } });
    if (p === '/auth/realms/demo/protocol/openid-connect/auth') return route.fulfill({ status: 200, contentType: 'text/html', body: '<html>login</html>' });
    if (p === '/auth/realms/demo/protocol/openid-connect/token') {
      const prm = new URLSearchParams(body);
      if (prm.get('grant_type') !== 'client_credentials' || prm.get('client_id') !== CLIENT.id || prm.get('client_secret') !== CLIENT.secret) return json(route, { error: 'unauthorized_client' }, 401);
      return json(route, { access_token: CLIENT.token, expires_in: 300, token_type: 'Bearer' });
    }
    if (req.headers()['authorization'] !== `Bearer ${CLIENT.token}`) return json(route, { error: { message: 'unauthorized' } }, 401);

    const P = '/main/ifsapplications/projection/v1/';
    if (!p.startsWith(P)) return route.fulfill({ status: 404 });
    const rest = p.slice(P.length);
    let m;

    if (rest === 'ReportDefinitionsHandling.svc/ReportDefinitions') {
      const filter = url.searchParams.get('$filter') || '';
      const term = (/contains\(ReportId,'([^']*)'\)/.exec(filter) || [])[1] || '';
      const list = reports.filter((r) => r.ReportId.includes(term)).map(({ layouts, sample, ...r }) => r);
      return json(route, { '@odata.count': list.length + 540, value: list });
    }
    if ((m = /^ReportDefinitionsHandling\.svc\/ReportDefinitions\(ReportId='([^']+)'\)\/ReportLayoutDefinitionArray$/.exec(rest))) return json(route, { value: byId(m[1]).layouts });
    // Assistent „Neue Layout-Datei“ (Virtual NewLayoutFile), wie live mitgeschnitten
    if ((m = /^ReportDefinitionsHandling\.svc\/ValidateLayoutName\(LayoutName='([^']*)'\)$/.exec(rest))) return json(route, { value: /\.(rdl|irg)$/i.test(m[1]) ? 'TRUE' : 'FALSE' });
    if (rest === 'ReportDefinitionsHandling.svc/NewLayoutFile/IfsApp.ReportDefinitionsHandling.ReportLayoutDefinitionVirtual_Default()')
      return json(route, { Objkey: null, DesignTime: false, InUse: true, PreventOverwrite: false, ReportId: null, LayoutName: null, LayoutTitle: null, PaperFormat: null, LayoutType: 'ReportDesigner' });
    if (rest === 'ReportDefinitionsHandling.svc/NewLayoutFile' && method === 'POST') {
      state.newLayout = { ...JSON.parse(body), Objkey: 'NL1' };
      return json(route, { ...state.newLayout, '@odata.etag': 'W/"1"' }, 201);
    }
    if (rest === "ReportDefinitionsHandling.svc/NewLayoutFile(Objkey='NL1')" && method === 'PATCH') {
      Object.assign(state.newLayout, JSON.parse(body));
      return json(route, { ...state.newLayout, '@odata.etag': 'W/"2"' });
    }
    if (rest === 'ReportDefinitionsHandling.svc/UploadNewLayoutFile' && method === 'POST') {
      const n = state.newLayout;
      if (!n || JSON.parse(body).Objkey !== n.Objkey) return json(route, { error: { message: 'unknown Objkey' } }, 400);
      byId(n.ReportId).layouts.push({ LayoutName: n.LayoutName, LayoutTitle: n.LayoutTitle, LayoutType: n.LayoutType, Status: 'Active', PaperFormat: 'Other', IsCoreLayout: false });
      state.layoutUploads = (state.layoutUploads || 0) + 1;
      state.newLayout = null;
      return route.fulfill({ status: 204 });
    }
    if ((m = /^ReportDefinitionsHandling\.svc\/ReportDefinitions\(ReportId='([^']+)'\)\/ExportSchema$/.exec(rest))) {
      const r = byId(m[1]);
      return route.fulfill({ status: 200, contentType: 'application/xsd', body: r.sample ? sample(r.sample.xsd) : f('demo.xsd') });
    }
    if ((m = /^ReportDefinitionsHandling\.svc\/ReportLayoutDefinitions\(ReportId='([^']+)',LayoutName='([^']+)'\)\/Layout$/.exec(rest))) {
      const r = byId(m[1]);
      return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: r.sample ? sample(r.sample.rdl) : f('demo.rdl') });
    }
    if (rest === 'DemoInvoiceRep.svc/$metadata') return route.fulfill({ status: 200, contentType: 'application/xml', body: f('demo-metadata.xml') });
    if (/^CustomerOrderConfRep\.svc\/\$metadata$/.test(rest)) return route.fulfill({ status: 200, contentType: 'application/xml', body: f('demo-metadata.xml').toString().replace(/DemoInvoiceRep/g, 'CustomerOrderConfRep') });
    if (/^DemoInvoiceRep\.svc\/VirtualOrderReports\/IfsApp\.DemoInvoiceRep\.VirtualOrderReport_Default\(GlobalCompanyId='NC LABS'\)$/.test(rest))
      return json(route, { Objkey: null, ScheduleOption: 'Daily', ScheduleTime: '00:00:00', ScheduledDays: [], ReportSetting: 'NONE', LangCode: 'en', ParamInvoiceNo: null, '@odata.context': 'x' });
    if (rest === 'DemoInvoiceRep.svc/VirtualOrderReports' && method === 'POST') {
      state.created = JSON.parse(body);
      return json(route, { ...state.created, Objkey: 'OBJ1', '@odata.etag': 'W/"1"' }, 201);
    }
    if (rest === "DemoInvoiceRep.svc/VirtualOrderReports(Objkey='OBJ1')" && method === 'PATCH') {
      state.params = JSON.parse(body);
      state.patchEtag = req.headers()['if-match'];
      return json(route, { Objkey: 'OBJ1', '@odata.etag': 'W/"2"' });
    }
    if (rest === "DemoInvoiceRep.svc/VirtualOrderReports(Objkey='OBJ1')/IfsApp.DemoInvoiceRep.VirtualOrderReport_OrderReport") {
      state.orderEtag = req.headers()['if-match'];
      return json(route, { ResultKey: 500, ScheduleJobId: null, RenderingCompleted: false });
    }
    if (rest === 'ReportArchive.svc/ArchiveSet' && /ReportId eq/.test(url.searchParams.get('$filter') || '')) {
      const rid = /ReportId eq '([^']+)'/.exec(url.searchParams.get('$filter'))[1];
      return json(route, { value: rid === 'DEMO_INVOICE_REP' ? [{ ResultKey: 500, ReportId: rid }] : [] });
    }
    if (rest === 'ReportArchive.svc/ArchiveSet') return json(route, { value: [{ ResultKey: Number(/ResultKey eq (\d+)/.exec(url.searchParams.get('$filter'))[1]) }] });
    if (rest === 'PrintDialog.svc/NoPrintoutSet') return json(route, { value: [{ PrinterId: 'NO_PRINTOUT', Description: 'No Printout' }] });
    if (rest === 'PrintDialog.svc/ReportPrintRequest') {
      const b = JSON.parse(body);
      state.printed.add(Number(b.ResultKey));
      state.printCount = (state.printCount || 0) + 1;
      state.polls = 0;
      return route.fulfill({ status: 204 });
    }
    if (rest === 'ReportArchive.svc/PrintJobSet') {
      const rk = Number(/ResultKey eq (\d+)/.exec(url.searchParams.get('$filter'))[1]);
      if (!state.printed.has(rk)) return json(route, { value: [] });
      state.polls++;
      // jeder Druck = neuer Druckauftrag (900, 1900, 2900 …)
      return json(route, { value: [{ PrintJobId: rk + 400 + 1000 * ((state.printCount || 1) - 1), ResultKey: rk, Status: state.polls < 2 ? 'Working' : 'Complete' }] });
    }
    if (rest === 'ReportArchive.svc/GetFullXml') {
      const id = JSON.parse(body).PrintJobId;
      // wie IFS mit IEEE754Compatible=true: Edm.Decimal nur als Text
      if (typeof id !== 'string') return json(route, { error: { message: 'Invalid json type: NUMBER for Edm.Decimal property: PrintJobId' } }, 400);
      if (id % 1000 === 900) return json(route, { value: 'XFULL' });
      return json(route, { error: { message: 'Kein volles XML (Mock)' } }, 400);
    }
    if (rest === 'ReportArchive.svc/GetXml') return json(route, { value: 'XDATA-' + JSON.parse(body).ResultKey });
    if (rest === "ReportArchive.svc/XmlVirtualset(Objkey='XFULL')/FileData") return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: f('demo-full.xml') });
    if ((m = /^ReportArchive\.svc\/XmlVirtualset\(Objkey='XDATA-(\d+)'\)\/FileData$/.exec(rest))) {
      const s = reports.find((r) => r.sample);
      return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: m[1] === '500' ? f('demo-data.xml') : sample(s.sample.xml) });
    }
    if ((m = /^ReportArchive\.svc\/MultipleDocuments\(ResultKey=(\d+)\)$/.exec(rest))) return json(route, { value: 'doc-' + m[1] });
    if ((m = /^ReportArchive\.svc\/ArchiveDocumentSet\(ResultKey=(\d+),Id='doc-\d+'\)\/Pdf$/.exec(rest))) {
      const s = reports.find((r) => r.sample);
      const pdf = m[1] === '388' && s && fs.existsSync(path.join(samplesDir, 'order-1007.pdf')) ? sample('order-1007.pdf') : f('demo.pdf');
      return route.fulfill({ status: 200, contentType: 'application/pdf', body: pdf });
    }
    if (rest === 'ReportImagesHandling.svc/ReportLogoSet') return json(route, { value: [{ ImageName: 'IFSlogbw.gif' }] });
    if (rest === 'ReportImagesHandling.svc/ReportImageSet') {
      const rid = (/ReportId eq '([^']+)'/.exec(url.searchParams.get('$filter') || '') || [])[1];
      return json(route, { value: rid === 'DEMO_INVOICE_REP' ? [{ ReportId: rid, ImageName: 'logo.gif' }] : [] });
    }
    if (/^ReportImagesHandling\.svc\/(ReportLogoSet\(ImageName='IFSlogbw\.gif'\)|ReportImageSet\(ReportId='DEMO_INVOICE_REP',ImageName='logo\.gif'\))\/FileData$/.test(rest)) {
      state.images = (state.images || 0) + 1;
      return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: f('demo-logo.gif') });
    }
    state.unknown.push(method + ' ' + rest);
    return json(route, { error: { message: 'Mock kennt ' + rest + ' nicht' } }, 404);
  }

  return { handler, log, state, hasSamples, CLIENT };
}
