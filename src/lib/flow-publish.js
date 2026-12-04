// Veröffentlichen in Flow: Modul RdReports (alle Designs), Modul RdGateway, Laufzeit-Flow.
// Regeln: Module dürfen angelegt/committet werden; Flows nur neu anlegen und speichern.
import { buildTemplate } from './flow-template.js';
import { generateReportsModule, generateGatewayModule, buildRuntimeFlow, buildRuntimeTestFlow, pack, unpack, packedDesignsOf, MODULE_REPORTS, MODULE_GATEWAY } from './flow-codegen.js';
import { lintFlowScript } from './flowscript-lint.js';
import { rdTag, uniqueName, parseRdTag, RUNTIME_TAG, MODULE_TAGS } from './flow-connect.js';

const sameKey = (a, b) => a.reportId === b.reportId && (a.layoutName || '') === (b.layoutName || '');

/** Code für alle Einträge (gepackte alte + neuer) erzeugen. */
export async function buildReportsCode({ existingSource = '', entry, doc = document }) {
  const old = [];
  for (const p of packedDesignsOf(existingSource)) {
    try {
      old.push(await unpack(p));
    } catch {
      throw new Error('Ein Design im bestehenden Modul RdReports ist nicht lesbar. Es wurde nichts geändert.');
    }
  }
  const all = [...old.filter((e) => !sameKey(e, entry)), entry].sort((a, b) => a.reportId.localeCompare(b.reportId) || (b.layoutName || '').localeCompare(a.layoutName || ''));
  const warnings = [];
  const items = [];
  for (const e of all) {
    const tpl = buildTemplate(e.design, e.shape, { doc, paging: e.paging || null });
    if (sameKey(e, entry)) warnings.push(...tpl.warnings);
    items.push({ reportId: e.reportId, layoutName: e.layoutName || '', name: e.name || '', tpl, packed: await pack(e) });
  }
  const code = generateReportsModule(items);
  const lint = lintFlowScript(code);
  if (lint.length) throw new Error('Erzeugter Code ist fehlerhaft (Generator-Fehler, nichts gespeichert): ' + lint.slice(0, 3).join('; '));
  const mine = items.find((i) => sameKey(i, entry));
  const paging = mine && mine.tpl.paged ? (mine.tpl.paged.rows ? `Seitenumbruch durch Flow: ${mine.tpl.paged.rows.first} Zeilen auf Seite 1, ${mine.tpl.paged.rows.next} je Folgeseite.` : 'Seitenumbruch durch Flow: keine Liste gefunden, eine Seite.') : 'Eine Seite je Report (Kopf oben, Fuß am Ende).';
  return { code, warnings, paging, reports: all.map((e) => `${e.reportId}${e.layoutName ? ' / ' + e.layoutName : ''}`) };
}

const tagKey = (n) => String(n).toLowerCase();
async function findTag(flow, orgId, name) {
  try {
    return (await flow.tags(orgId)).find((t) => tagKey(t.name) === tagKey(name)) || null;
  } catch {
    return null;
  }
}
/** Tag holen oder anlegen; scheitert das, ohne Tag weiter (Hinweis an den Aufrufer). */
async function ensureTag(flow, orgId, name, warn) {
  const t = await findTag(flow, orgId, name);
  if (t) return t;
  try {
    return await flow.createTag(orgId, name);
  } catch {
    warn(`Tag „${name}“ konnte nicht angelegt werden, bitte im Designer selbst setzen.`);
    return null;
  }
}

/** Modul finden: zuerst über seinen Flow-Tag, sonst über den Namen. */
async function findModule(flow, orgId, packageId, name, tagName) {
  const assets = await flow.assets(orgId, packageId);
  const modules = assets.filter((a) => a.type === 'module');
  const tag = tagName ? await findTag(flow, orgId, tagName) : null;
  return (tag && modules.find((a) => (a.tagIds || []).includes(tag.id))) || modules.find((a) => String(a.name).toLowerCase() === name.toLowerCase()) || null;
}

/** Design veröffentlichen: Modul RdReports anlegen oder neu erzeugen, committen, zurücklesen. */
export async function publishReport({ flow, orgId, packageId, entry, doc = document, log = () => {} }) {
  let mod = await findModule(flow, orgId, packageId, MODULE_REPORTS, MODULE_TAGS.reports);
  const existingSource = mod ? await flow.moduleSource(orgId, packageId, mod.id) : '';
  if (mod && existingSource.trim() && !packedDesignsOf(existingSource).length) {
    throw new Error(`Im Package gibt es schon ein Modul „${MODULE_REPORTS}“, das nicht von der Extension stammt. Es wird nicht überschrieben.`);
  }
  // Erst Code bauen, dann schreiben: bei Fehlern bleibt Flow unverändert
  const built = await buildReportsCode({ existingSource, entry, doc });
  if (!mod) {
    const tag = await ensureTag(flow, orgId, MODULE_TAGS.reports, (w) => built.warnings.push(w));
    mod = await flow.createAsset(orgId, packageId, { name: MODULE_REPORTS, type: 'module', description: `Report-Designs (IFS Report Designer). ${rdTag('reports')}`, tagIds: tag ? [tag.id] : [] });
    log('Modul angelegt', mod.id);
  }
  const res = await flow.commitModule(orgId, packageId, mod.id, built.code, `IFS Report Designer: ${entry.reportId}${entry.layoutName ? ' / ' + entry.layoutName : ''}`);
  const back = await flow.moduleSource(orgId, packageId, mod.id);
  const norm = (s) => String(s).replace(/\r\n/g, '\n').trim();
  if (norm(back) !== norm(built.code)) throw new Error('Modul gespeichert, aber beim Zurücklesen ist der Code anders. Bitte im Flow-Designer prüfen.');
  return { moduleId: mod.id, headVersionId: res.headVersionId, created: !existingSource, ...built };
}

/** Modul RdGateway sicherstellen: anlegen, oder ein eigenes (markiertes) bei geändertem Code neu committen. Fremde Module bleiben unverändert. */
export async function ensureGatewayModule({ flow, orgId, packageId }) {
  let mod = await findModule(flow, orgId, packageId, MODULE_GATEWAY, MODULE_TAGS.gateway);
  const code = generateGatewayModule();
  if (mod) {
    const a = await flow.asset(orgId, packageId, mod.id);
    const tag = parseRdTag(a.description || mod.description);
    const norm = (s) => String(s).replace(/\r\n/g, '\n').trim();
    if (!tag || tag.role !== 'gateway') return { id: mod.id, headVersionId: a.mainBranch.headVersionId, created: false, updated: false, foreign: true };
    const current = await flow.moduleSource(orgId, packageId, mod.id);
    if (norm(current) === norm(code)) return { id: mod.id, headVersionId: a.mainBranch.headVersionId, created: false, updated: false };
    const res = await flow.commitModule(orgId, packageId, mod.id, code, 'IFS Report Designer: Gateway aktualisiert');
    return { id: mod.id, headVersionId: res.headVersionId, created: false, updated: true };
  }
  const tag = await ensureTag(flow, orgId, MODULE_TAGS.gateway, () => {});
  mod = await flow.createAsset(orgId, packageId, { name: MODULE_GATEWAY, type: 'module', description: `Gateway-Aufrufe (GetFullXml, Upload). ${rdTag('gateway')}`, tagIds: tag ? [tag.id] : [] });
  const res = await flow.commitModule(orgId, packageId, mod.id, code, 'IFS Report Designer: Gateway');
  return { id: mod.id, headVersionId: res.headVersionId, created: true, updated: false };
}

/** Den einen Laufzeit-Flow finden: Asset/App im Package mit dem Flow-Tag RUNTIME_TAG. */
export async function findRuntimeFlow({ flow, orgId, packageId }) {
  const tag = (await flow.tags(orgId)).find((t) => String(t.name).toLowerCase() === RUNTIME_TAG.toLowerCase()) || null;
  if (!tag) return { tag: null, item: null };
  const [assets, products] = await Promise.all([flow.assets(orgId, packageId), flow.products(orgId, packageId).catch(() => [])]);
  const item = [...assets, ...products].find((i) => (i.tagIds || []).includes(tag.id)) || null;
  return { tag, item };
}

/**
 * Laufzeit-Flow: Es gibt genau einen (Flow-Tag RUNTIME_TAG). Ist er da, wird er genutzt und nicht verändert
 * (neue Reports erweitern nur RdReports). Sonst wird er als Component neu angelegt und getaggt. Nie committet.
 */
export async function createRuntimeFlow({ flow, orgId, packageId, name, ifsConnector, fileSystemConnector, userId }) {
  const reports = await findModule(flow, orgId, packageId, MODULE_REPORTS, MODULE_TAGS.reports);
  if (!reports) throw new Error('Erst einen Report veröffentlichen (Karte 3): das Modul RdReports fehlt noch.');
  const ra = await flow.asset(orgId, packageId, reports.id);
  // Flow-Daten vor dem Anlegen bauen (Platzhalter für das Gateway-Modul nur zur Prüfung)
  buildRuntimeFlow({ userId, ifsConnector, fileSystemConnector, modules: { reports: { id: ra.id, headVersionId: ra.mainBranch.headVersionId }, gateway: { id: 'x', headVersionId: 'x' } } });
  const gw = await ensureGatewayModule({ flow, orgId, packageId });
  const found = await findRuntimeFlow({ flow, orgId, packageId });
  if (found.item) return { id: found.item.id, name: found.item.name, existing: true, gatewayCreated: gw.created, gatewayUpdated: gw.updated };
  const designer = buildRuntimeFlow({ userId, ifsConnector, fileSystemConnector, modules: { reports: { id: ra.id, headVersionId: ra.mainBranch.headVersionId }, gateway: gw } });
  const finalName = uniqueName(name || 'RD Report-Gateway', await flow.assets(orgId, packageId));
  const description = `Laufzeit für das IFS External Reports Gateway. ${rdTag('runtime')}`;
  let tagWarning = '';
  const tag = found.tag || (await ensureTag(flow, orgId, RUNTIME_TAG, (w) => { tagWarning = w; }));
  const item = await flow.createAsset(orgId, packageId, { name: finalName, type: 'component', description, tagIds: tag && tag.id ? [tag.id] : [] });
  const saved = await flow.saveNewFlow(orgId, item.id, designer);
  return { id: item.id, name: finalName, existing: false, tagWarning, gatewayCreated: gw.created, gatewayUpdated: gw.updated, ...saved };
}

/**
 * Test-App für den Laufzeit-Flow anlegen: gleiche Schritte, aber XML aus der Extension, kein GetFullXml/Upload.
 * Immer eine NEUE App (nie überschreiben), nicht committet.
 */
export async function createRuntimeTestApp({ flow, orgId, packageId, name, test, ifsConnector, fileSystemConnector, userId }) {
  const reports = await findModule(flow, orgId, packageId, MODULE_REPORTS, MODULE_TAGS.reports);
  if (!reports) throw new Error('Erst den Report veröffentlichen (Karte 3): das Modul RdReports fehlt noch.');
  const ra = await flow.asset(orgId, packageId, reports.id);
  // Erst prüfen/bauen, dann anlegen
  buildRuntimeTestFlow({ userId, ifsConnector, fileSystemConnector, test, modules: { reports: { id: ra.id, headVersionId: ra.mainBranch.headVersionId }, gateway: { id: 'x', headVersionId: 'x' } } });
  const gw = await ensureGatewayModule({ flow, orgId, packageId });
  const designer = buildRuntimeTestFlow({ userId, ifsConnector, fileSystemConnector, test, modules: { reports: { id: ra.id, headVersionId: ra.mainBranch.headVersionId }, gateway: gw } });
  const finalName = uniqueName(name || `RD Test – Laufzeit ${test.reportKey}`, await flow.products(orgId, packageId));
  const app = await flow.createProduct(orgId, packageId, { name: finalName, type: 'application', description: `Testlauf des Laufzeit-Flows mit XML aus der Extension. ${rdTag('test-runtime')}` });
  const saved = await flow.saveNewFlow(orgId, app.id, designer);
  return { id: app.id, name: finalName, gatewayCreated: gw.created, gatewayUpdated: gw.updated, ...saved };
}

/** Veröffentlichte Designs aus dem Modul RdReports lesen (zum Weiterbearbeiten). Liefert [] ohne Modul. */
export async function listFlowDesigns({ flow, orgId, packageId }) {
  const mod = await findModule(flow, orgId, packageId, MODULE_REPORTS, MODULE_TAGS.reports);
  if (!mod) return [];
  const src = await flow.moduleSource(orgId, packageId, mod.id);
  const out = [];
  for (const p of packedDesignsOf(src)) {
    try {
      const e = await unpack(p);
      if (e && e.reportId && e.design) out.push(e);
    } catch {
      /* unlesbarer Eintrag: überspringen */
    }
  }
  return out.sort((a, b) => a.reportId.localeCompare(b.reportId) || (a.layoutName || '').localeCompare(b.layoutName || ''));
}
