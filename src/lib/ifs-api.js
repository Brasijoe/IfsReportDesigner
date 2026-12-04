// Alle IFS-Aufrufe des Prototyps. Quellen: HAR-Mitschnitte des Web-Clients (26R1) und live
// geprüfte $metadata, siehe docs/ifs-endpoints.md. Generisch für jeden Report.
import { parseReportMetadata } from './odata-metadata.js';

export const NO_PRINTOUT_ID = 'NO_PRINTOUT';

const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
const key = (v) => encodeURIComponent(q(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** "CUSTOMER_ORDER_CONF_REP" → "CustomerOrderConfRep" (Name der Report-Projection). */
export function reportIdToProjection(reportId) {
  return String(reportId)
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join('');
}

export function createIfsApi(client, { pollMs = 1500, timeoutMs = 120000 } = {}) {
  async function poll(what, fn) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const r = await fn();
      if (r) return r;
      if (Date.now() > until) throw new Error(`Zeitüberschreitung: ${what}`);
      await sleep(pollMs);
    }
  }

  // ---------- Report-Definitionen ----------
  async function listReports(search = '', top = 50) {
    const sel = '$select=ReportId,ReportTitle,ModuleName,ReportMode';
    const s = String(search).trim();
    const base = `ReportDefinitionsHandling.svc/ReportDefinitions?${sel}&$orderby=ReportId&$top=${top}&$count=true`;
    if (!s) return client.get(base);
    const up = s.toUpperCase().replace(/\s+/g, '_');
    const filter = `contains(ReportId,${q(up)}) or contains(tolower(ReportTitle),${q(s.toLowerCase())})`;
    try {
      return await client.get(`${base}&$filter=${encodeURIComponent(filter)}`);
    } catch (e) {
      // Falls tolower() nicht unterstützt wird: nur nach Report-ID suchen.
      return client.get(`${base}&$filter=${encodeURIComponent(`contains(ReportId,${q(up)})`)}`);
    }
  }

  const getReport = (reportId) =>
    client.get(`ReportDefinitionsHandling.svc/ReportDefinitions(ReportId=${key(reportId)})?$select=ReportId,ReportTitle,ModuleName,DomainDescription,CategoryDescription,ReportMode`);

  async function listLayouts(reportId) {
    const r = await client.get(
      `ReportDefinitionsHandling.svc/ReportDefinitions(ReportId=${key(reportId)})/ReportLayoutDefinitionArray?$select=LayoutName,LayoutTitle,LayoutType,Status,InUse,PaperFormat,IsCoreLayout`
    );
    return (r && r.value) || [];
  }

  const getLayout = (reportId, layoutName) =>
    client.getText(`ReportDefinitionsHandling.svc/ReportLayoutDefinitions(ReportId=${key(reportId)},LayoutName=${key(layoutName)})/Layout`);

  // ---------- Externes Layout anlegen (External Reports Gateway) ----------
  // Ablauf wie der Web-Client (Assistent „Neue Layout-Datei“, live 26R1 mitgeschnitten):
  // Virtual NewLayoutFile: _Default() → POST → PATCH Felder → UploadNewLayoutFile(Objkey).
  // Das Layout bleibt in IFS leer; den Inhalt rendert Flow. Bestehende Layouts werden nie überschrieben.
  const RDH = 'ReportDefinitionsHandling.svc/';

  async function validateLayoutName(layoutName) {
    const r = await client.get(`${RDH}ValidateLayoutName(LayoutName=${key(layoutName)})`);
    return String(r && r.value).toUpperCase() === 'TRUE';
  }

  async function createExternalLayout({ reportId, layoutName, layoutTitle = '', onStep = () => {} }) {
    const name = String(layoutName || '').trim();
    if (!name) throw new Error('Kein Name für das neue Layout.');
    onStep('Name prüfen');
    const existing = await listLayouts(reportId);
    if (existing.some((l) => String(l.LayoutName).toLowerCase() === name.toLowerCase()))
      throw new Error(`Layout „${name}“ gibt es für ${reportId} schon. Bitte einen neuen Namen wählen (bestehende Layouts werden nie überschrieben).`);
    if (!(await validateLayoutName(name))) throw new Error(`IFS lehnt den Namen „${name}“ ab. Der Name braucht eine Endung, z. B. .rdl oder .irg, und keine Leerzeichen.`);
    onStep('Layout in IFS anlegen');
    const defaults = (await client.get(`${RDH}NewLayoutFile/IfsApp.ReportDefinitionsHandling.ReportLayoutDefinitionVirtual_Default()`)) || {};
    const body = {};
    for (const [k, v] of Object.entries(defaults)) if (!k.startsWith('@') && !/^(Objkey|Objmodified|ObjCreatedBy|luname|keyref|FileData)$/.test(k) && v !== null) body[k] = v;
    body.ReportId = reportId;
    const v = await client.post(`${RDH}NewLayoutFile`, body);
    const objkey = v && v.Objkey;
    if (!objkey) throw new Error('IFS hat keinen Datensatz für das neue Layout angelegt.');
    const path = `${RDH}NewLayoutFile(Objkey=${key(objkey)})`;
    try {
      await client.patch(path, { LayoutName: name, LayoutTitle: layoutTitle || name.replace(/\.[^.]+$/, ''), LayoutType: 'ExternalReport' }, v['@odata.etag']);
      await client.post(`${RDH}UploadNewLayoutFile`, { Objkey: objkey });
    } catch (e) {
      await client.post(`${path}/IfsApp.ReportDefinitionsHandling.ReportLayoutDefinitionVirtual_CleanupVirtualEntity`, {}).catch(() => {});
      throw e;
    }
    onStep('Layout nachlesen');
    const created = (await listLayouts(reportId)).find((l) => String(l.LayoutName).toLowerCase() === name.toLowerCase());
    if (!created) throw new Error(`IFS hat „${name}“ nicht angelegt (nach dem Speichern nicht in der Layoutliste).`);
    if (created.LayoutType !== 'ExternalReport') throw new Error(`„${name}“ wurde angelegt, aber mit Typ ${created.LayoutType} statt ExternalReport. Bitte in IFS prüfen.`);
    return created;
  }

  const getSchema = (reportId) => client.getText(`ReportDefinitionsHandling.svc/ReportDefinitions(ReportId=${key(reportId)})/ExportSchema`);

  // ---------- Report bestellen ----------
  async function getOrderMetadata(projection) {
    return parseReportMetadata(await client.getText(`${projection}.svc/$metadata`));
  }

  const SKIP = /^(@|Objkey$|ParentObjkey$|keyref$|luname$|Objmodified$|ObjCreatedBy$|Objgrants$|ResultKey$|ScheduleJobId$|ScheduleId$|NextExecutionDate$|Executions$|RenderingCompleted$)/;

  /** Legt den virtuellen Bestell-Datensatz an, setzt die Parameter, bestellt. Liefert den ResultKey. */
  async function orderReport({ projection, meta, reportId, company, langCode = 'en', values = {}, onStep = () => {} }) {
    const set = `${projection}.svc/${meta.entitySet}`;
    let defaults = {};
    if (meta.defaultFunction) {
      try {
        onStep('Vorgabewerte lesen');
        const fnArgs = meta.defaultTakesCompany ? `(GlobalCompanyId=${key(company || '')})` : '()';
        defaults = (await client.get(`${set}/${meta.defaultFunction}${fnArgs}`)) || {};
      } catch {
        defaults = {};
      }
    }
    const body = {};
    for (const [k, v] of Object.entries(defaults)) if (!SKIP.test(k) && v !== null && !k.startsWith('Param')) body[k] = v;
    Object.assign(body, {
      Active: true,
      StreamMsgOnCompletion: false,
      ReportSendPdf: false,
      ArchiveDocument: false,
      ReportId: reportId,
      LangCode: langCode,
      ReportSetting: body.ReportSetting || 'NONE'
    });
    if (company) body.GlobalCompanyId = company;

    onStep('Bestellung anlegen');
    let rec = await client.post(set, body);
    if (!rec || !rec.Objkey) throw new Error('IFS hat keinen Bestell-Datensatz (Objkey) zurückgegeben.');
    const path = `${set}(Objkey=${key(rec.Objkey)})`;
    let etag = rec['@odata.etag'];

    const params = {};
    for (const p of meta.params) {
      const v = values[p.name];
      if (v === undefined || v === null || v === '') continue;
      params[p.name] = v;
    }
    if (Object.keys(params).length) {
      onStep('Parameter setzen');
      const upd = await client.patch(path, params, etag);
      etag = (upd && upd['@odata.etag']) || (await client.get(path))['@odata.etag'];
    }

    onStep('Report bestellen');
    const res = await client.post(`${path}/${meta.orderAction}`, {}, etag);
    const resultKey = res && (res.ResultKey ?? (res.value && res.value.ResultKey));
    if (resultKey === undefined || resultKey === null) throw new Error('Report bestellt, aber IFS hat keinen ResultKey geliefert.');
    return { resultKey: Number(resultKey), objkey: rec.Objkey };
  }

  // ---------- Archiv ----------
  async function waitForArchive(resultKey) {
    return poll(`Archiv-Eintrag ${resultKey}`, async () => {
      const r = await client.get(`ReportArchive.svc/ArchiveSet?$filter=ResultKey eq ${Number(resultKey)}&$top=1`);
      return r && r.value && r.value[0];
    });
  }

  /** Jüngster Archiv-Eintrag eines Reports (für Beschriftungen ohne neue Bestellung). */
  async function latestArchiveForReport(reportId) {
    const r = await client.get(`ReportArchive.svc/ArchiveSet?$filter=${encodeURIComponent(`ReportId eq ${q(reportId)}`)}&$orderby=ResultKey desc&$top=1`);
    return (r && r.value && r.value[0]) || null;
  }

  async function readXmlVirtual(objkey) {
    return client.getText(`ReportArchive.svc/XmlVirtualset(Objkey=${key(objkey)})/FileData`);
  }

  /** Nur Daten ("Save XML Data"): ohne _REQUEST-Hülle und ohne Übersetzungen. */
  async function getXml(resultKey) {
    const r = await client.post('ReportArchive.svc/GetXml', { ResultKey: String(resultKey) });
    return readXmlVirtual(r.value);
  }

  /** Volles XML eines Druckauftrags: mit Hülle, PROCESSING_INFO und _TRANSLATIONS (Beschriftungen). */
  async function getFullXml(printJobId) {
    const r = await client.post('ReportArchive.svc/GetFullXml', { PrintJobId: String(printJobId) });
    return readXmlVirtual(r.value);
  }

  async function latestPrintJob(resultKey) {
    const r = await client.get(`ReportArchive.svc/PrintJobSet?$filter=ResultKey eq ${Number(resultKey)}&$orderby=PrintJobId desc&$top=1`);
    return (r && r.value && r.value[0]) || null;
  }

  // ---------- Drucken: ausschließlich auf NO_PRINTOUT ----------
  async function getNoPrintoutPrinter() {
    const r = await client.get('PrintDialog.svc/NoPrintoutSet');
    const p = ((r && r.value) || []).find((x) => x.PrinterId === NO_PRINTOUT_ID);
    if (!p) throw new Error(`Logischer Drucker ${NO_PRINTOUT_ID} nicht gefunden. Aus Sicherheitsgründen wird nicht gedruckt.`);
    return p;
  }

  /** Rendert das Layout serverseitig (PDF ins Archiv, Druckauftrag mit vollem XML).
   *  Der Druckername kommt nur aus NoPrintoutSet; ein anderer Drucker ist hier nicht möglich. */
  async function printToNoPrintout({ resultKey, layoutName, langCode = 'en', numberFormatting = 'en-US', onStep = () => {} }) {
    const printer = await getNoPrintoutPrinter();
    const before = await latestPrintJob(resultKey);
    onStep('Auf NO_PRINTOUT drucken (IFS rendert das PDF)');
    await client.post('PrintDialog.svc/ReportPrintRequest', {
      ResultKey: String(resultKey),
      LayoutName: layoutName,
      LanguageCode: langCode,
      NumberFormatting: numberFormatting,
      // Der Web-Client sendet hier die Beschreibung ("No Printout"); sie stammt aus NoPrintoutSet.
      LogicalPrinter: printer.Description || printer.PrinterId,
      Copies: '1',
      Pages: null,
      Email: null
    });
    onStep('Auf Druckauftrag warten');
    return poll('Druckauftrag', async () => {
      const job = await latestPrintJob(resultKey);
      if (!job || (before && job.PrintJobId === before.PrintJobId)) return null;
      if (/error|fail/i.test(job.Status || '')) throw new Error(`Druckauftrag ${job.PrintJobId}: ${job.Status} ${job.Message || ''}`.trim());
      if (!/complete|finished|done|printed/i.test(job.Status || '')) return null;
      return job;
    });
  }

  async function getPdf(resultKey) {
    const docId = await poll('PDF im Archiv', async () => {
      const r = await client.get(`ReportArchive.svc/MultipleDocuments(ResultKey=${Number(resultKey)})`);
      const v = r && r.value ? String(r.value).split(/[,;]/)[0].trim() : '';
      return v || null;
    });
    return client.getBlob(`ReportArchive.svc/ArchiveDocumentSet(ResultKey=${Number(resultKey)},Id=${key(docId)})/Pdf`);
  }

  // ---------- Bilder (Logos) ----------
  // ReportImagesHandling.svc: ReportLogoSet (Key ImageName) für Logos wie IFSlogbw.gif,
  // ReportImageSet (Key ReportId, ImageName) für Bilder eines Reports. Dateiinhalt: …/FileData.
  async function listReportImages(reportId) {
    const B = 'ReportImagesHandling.svc/';
    const [logos, imgs] = await Promise.all([
      client.get(`${B}ReportLogoSet?$select=ImageName&$top=500`).catch(() => ({ value: [] })),
      client.get(`${B}ReportImageSet?$select=ReportId,ImageName&$filter=${encodeURIComponent(`ReportId eq ${q(reportId)}`)}&$top=500`).catch(() => ({ value: [] }))
    ]);
    const map = new Map();
    for (const x of (imgs && imgs.value) || []) map.set(String(x.ImageName).toLowerCase(), `${B}ReportImageSet(ReportId=${key(x.ReportId)},ImageName=${key(x.ImageName)})/FileData`);
    for (const x of (logos && logos.value) || []) {
      const k = String(x.ImageName).toLowerCase();
      if (!map.has(k)) map.set(k, `${B}ReportLogoSet(ImageName=${key(x.ImageName)})/FileData`);
    }
    return map;
  }

  const getImage = (path) => client.getBlob(path);

  return {
    listReportImages, getImage,
    listReports, getReport, listLayouts, getLayout, getSchema, validateLayoutName, createExternalLayout,
    getOrderMetadata, orderReport, waitForArchive, latestArchiveForReport,
    getXml, getFullXml, latestPrintJob, getNoPrintoutPrinter, printToNoPrintout, getPdf
  };
}
