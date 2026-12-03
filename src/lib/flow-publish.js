// Veröffentlichen in Flow: Modul RdReports (alle Designs), Modul RdGateway, Laufzeit-Flow.
// Regeln: Module dürfen angelegt/committet werden; Flows nur neu anlegen und speichern.
import { buildTemplate } from './flow-template.js';
import { generateReportsModule, generateGatewayModule, buildRuntimeFlow, pack, unpack, packedDesignsOf, MODULE_REPORTS, MODULE_GATEWAY } from './flow-codegen.js';
import { lintFlowScript } from './flowscript-lint.js';
import { rdTag, uniqueName, parseRdTag } from './flow-connect.js';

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

async function findModule(flow, orgId, packageId, name) {
  const assets = await flow.assets(orgId, packageId);
  return assets.find((a) => a.type === 'module' && String(a.name).toLowerCase() === name.toLowerCase()) || null;
}

/** Design veröffentlichen: Modul RdReports anlegen oder neu erzeugen, committen, zurücklesen. */
export async function publishReport({ flow, orgId, packageId, entry, doc = document, log = () => {} }) {
  let mod = await findModule(flow, orgId, packageId, MODULE_REPORTS);
  const existingSource = mod ? await flow.moduleSource(orgId, packageId, mod.id) : '';
  if (mod && existingSource.trim() && !packedDesignsOf(existingSource).length) {
    throw new Error(`Im Package gibt es schon ein Modul „${MODULE_REPORTS}“, das nicht von der Extension stammt. Es wird nicht überschrieben.`);
  }
  // Erst Code bauen, dann schreiben: bei Fehlern bleibt Flow unverändert
  const built = await buildReportsCode({ existingSource, entry, doc });
  if (!mod) {
    mod = await flow.createAsset(orgId, packageId, { name: MODULE_REPORTS, type: 'module', description: `Report-Designs (IFS Report Designer). ${rdTag('reports')}` });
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
  let mod = await findModule(flow, orgId, packageId, MODULE_GATEWAY);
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
  mod = await flow.createAsset(orgId, packageId, { name: MODULE_GATEWAY, type: 'module', description: `Gateway-Aufrufe (GetFullXml, Upload). ${rdTag('gateway')}` });
  const res = await flow.commitModule(orgId, packageId, mod.id, code, 'IFS Report Designer: Gateway');
  return { id: mod.id, headVersionId: res.headVersionId, created: true, updated: false };
}

/** Laufzeit-Flow neu anlegen (nie überschreiben). type: automation | component */
export async function createRuntimeFlow({ flow, orgId, packageId, name, type, ifsConnector, fileSystemConnector, userId }) {
  const reports = await findModule(flow, orgId, packageId, MODULE_REPORTS);
  if (!reports) throw new Error('Erst einen Report veröffentlichen (Karte 3): das Modul RdReports fehlt noch.');
  const ra = await flow.asset(orgId, packageId, reports.id);
  // Flow-Daten vor dem Anlegen bauen (Platzhalter für das Gateway-Modul nur zur Prüfung)
  buildRuntimeFlow({ userId, ifsConnector, fileSystemConnector, modules: { reports: { id: ra.id, headVersionId: ra.mainBranch.headVersionId }, gateway: { id: 'x', headVersionId: 'x' } } });
  const gw = await ensureGatewayModule({ flow, orgId, packageId });
  const designer = buildRuntimeFlow({ userId, ifsConnector, fileSystemConnector, modules: { reports: { id: ra.id, headVersionId: ra.mainBranch.headVersionId }, gateway: gw } });
  const existing = type === 'automation' ? await flow.products(orgId, packageId) : await flow.assets(orgId, packageId);
  const finalName = uniqueName(name || 'RD Report-Gateway', existing);
  const description = `Laufzeit für das IFS External Reports Gateway. ${rdTag('runtime')}`;
  const item = type === 'automation'
    ? await flow.createProduct(orgId, packageId, { name: finalName, type: 'automation', description })
    : await flow.createAsset(orgId, packageId, { name: finalName, type: 'component', description });
  const saved = await flow.saveNewFlow(orgId, item.id, designer);
  return { id: item.id, name: finalName, gatewayCreated: gw.created, gatewayUpdated: gw.updated, ...saved };
}
