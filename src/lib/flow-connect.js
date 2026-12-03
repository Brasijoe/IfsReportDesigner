// Novacura Flow Connect (build.novacura.com): REST-Zugriff mit dem Token des angemeldeten Benutzers.
// Portiert aus dem öffentlichen Repo Brasijoe/NovacuraBuddy (lib/flow-token.js, flow-connect-rest.js,
// flow-modules.js, flow-transfer.js, flow-designer-tab.js), dort live erprobt.
//
// Harte Regeln (Novacura-Flow-Context §0/§3, durch Schaden gelernt):
//   - Nur NEUE Assets/Products anlegen und befüllen. Ein bestehendes Designer-Item wird nie
//     überschrieben (der Designer-POST hängt Events an → doppelte Steps).
//   - Nie mit leerem oder unvollständigem data speichern; nach dem Speichern zurücklesen.
//   - Flows/Apps/Automations nur speichern, NICHT committen (Commit erzeugte leere Versionen).
//     Module dürfen committed werden.
//   - Kein Delete/Deploy/Environment-Schreiben.

export const FLOW_BASE = 'https://build.novacura.com';
const API = '/admin/application/api/v2/organisations';
const TAGS = (orgId) => `/admin/tags/api/organizations/${orgId}/domains/applications/tags`;
/** Flow-Tag des einen Laufzeit-Flows (Gateway-Endpunkt), live von Johannes gesetzt 2026-12-03. */
export const RUNTIME_TAG = 'IfsReportGateway';
/** Flow-Tags der Module (Johannes 2026-12-03: eigene Tags für die Module). */
export const MODULE_TAGS = { reports: 'IfsReportDesigns', gateway: 'IfsReportGatewayCalls' };

/** JWT-Ablauf (exp) minus 1 Minute, oder null. */
export function jwtExpiresAt(token) {
  try {
    const b = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(b + '='.repeat((4 - (b.length % 4)) % 4)));
    return typeof exp === 'number' ? exp * 1000 - 60000 : null;
  } catch {
    return null;
  }
}

export function extractBearerToken(headers) {
  for (const h of headers || []) {
    if (String(h.name).toLowerCase() === 'authorization') {
      const m = /^bearer\s+(.+)$/i.exec(h.value || '');
      if (m) return m[1];
    }
  }
  return null;
}

const DESIGNER_URL_RE = /\/admin\/design\/designer\/organizations\/([^/]+)\/items\/([^/?#]+)/;
/** Designer-URL → { orgId, itemId } oder null. */
export function parseDesignerUrl(url) {
  const m = DESIGNER_URL_RE.exec(String(url || ''));
  return m ? { orgId: m[1], itemId: m[2] } : null;
}
export const designerUrl = (orgId, itemId) => `${FLOW_BASE}/admin/design/designer/organizations/${orgId}/items/${itemId}`;

export class FlowError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * Flow-Client. getToken() liefert den aktuellen Bearer-Token (oder null).
 * fetchImpl ist für Tests austauschbar.
 */
export function createFlowClient({ getToken, fetchImpl = (...a) => fetch(...a), onWrite } = {}) {
  async function call(path, options = {}) {
    const token = await getToken();
    if (!token) throw new FlowError('Kein Flow-Token. Öffne einmal den Flow-Designer (build.novacura.com) in diesem Browser, dann erneut versuchen.', 401);
    const headers = { ...(options.headers || {}), Authorization: `Bearer ${token}`, 'X-Origin': 'HubWebApp' };
    const method = (options.method || 'GET').toUpperCase();
    if (method !== 'GET' && onWrite) onWrite(method, path);
    const res = await fetchImpl(/^https:\/\//.test(path) ? path : FLOW_BASE + path, { ...options, headers });
    return res;
  }
  async function fail(res, what) {
    const text = await res.text().catch(() => '');
    throw new FlowError(`${what} (${res.status})${text ? ': ' + text.slice(0, 400) : ''}`, res.status);
  }
  async function json(path, what, options) {
    const res = await call(path, options);
    if (!res.ok) await fail(res, what);
    const t = await res.text();
    return t ? JSON.parse(t) : null;
  }
  const post = (path, body, what) => json(path, what, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const assetsPath = (orgId, packageId) => (packageId ? `${API}/${orgId}/packages/${packageId}/assets` : `${API}/${orgId}/assets`);

  const api = {
    call,

    async whoAmI() {
      return json('/admin/security/api/v3/user/whoAmI', 'Benutzer konnte nicht gelesen werden');
    },
    async organisations() {
      const me = await api.whoAmI();
      return (me.organizations || []).map((o) => ({ id: o.id, name: o.name })).sort((a, b) => a.name.localeCompare(b.name));
    },
    /** User-GUID für attribution.userId (muss eine GUID sein). */
    async userId() {
      const me = await api.whoAmI();
      const id = (me.userBasicDto && me.userBasicDto.id) || me.id;
      if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) throw new FlowError('Flow-Benutzer-ID ist keine GUID.');
      return id;
    },
    async packages(orgId) {
      const list = await json(`${API}/${orgId}/packages`, 'Packages konnten nicht gelesen werden');
      return (list || []).map((p) => ({ id: p.id, name: p.name, description: p.description || '' })).sort((a, b) => a.name.localeCompare(b.name));
    },
    async connectors(orgId) {
      const list = await json(`/admin/admin-connector/api/organisation/${orgId}/connectors`, 'Connectoren konnten nicht gelesen werden');
      return (list || []).map((c) => ({ id: c.id, name: c.name, type: c.type }));
    },
    async assets(orgId, packageId) {
      return (await json(assetsPath(orgId, packageId), 'Assets konnten nicht gelesen werden')) || [];
    },
    async products(orgId, packageId) {
      const list = await json(`${API}/${orgId}/packages/${packageId}/products`, 'Apps/Automationen konnten nicht gelesen werden');
      return Array.isArray(list) ? list : [];
    },
    async product(orgId, packageId, id) {
      return json(`${API}/${orgId}/packages/${packageId}/products/${id}`, 'App/Automation konnte nicht gelesen werden');
    },
    async asset(orgId, packageId, id) {
      return json(`${assetsPath(orgId, packageId)}/${id}`, 'Asset konnte nicht gelesen werden');
    },
    /** Package anlegen (⚠️ in NovacuraBuddy ungetestet; wird nur auf ausdrücklichen Klick genutzt). */
    async createPackage(orgId, name, description = '') {
      return post(`${API}/${orgId}/packages`, { name, description }, `Package „${name}“ konnte nicht angelegt werden`);
    },
    /** Neues Asset (module | component). */
    async createAsset(orgId, packageId, { name, description = '', type, tagIds = [] }) {
      const color = type === 'module' ? '#4031F8' : '#0A68FF';
      return post(assetsPath(orgId, packageId), { name, description, color, type, tagIds }, `${type} „${name}“ konnte nicht angelegt werden`);
    },
    /** Flow-Tags der Organisation (eigener Dienst; Assets tragen nur tagIds). */
    async tags(orgId) {
      const list = await json(TAGS(orgId), 'Tags konnten nicht gelesen werden');
      return Array.isArray(list) ? list : [];
    },
    async createTag(orgId, name) {
      return post(TAGS(orgId), { name, color: '#141635' }, `Tag „${name}“ konnte nicht angelegt werden`);
    },
    /** Neues Product (application | automation | page), nur in einem Package. */
    async createProduct(orgId, packageId, { name, description = '', type }) {
      if (!packageId) throw new FlowError('Apps und Automationen gibt es nur in einem Package.');
      return post(`${API}/${orgId}/packages/${packageId}/products`, { name, description, tagIds: [], icon: 'default', color: '#0A68FF', type, showInClients: true }, `${type} „${name}“ konnte nicht angelegt werden`);
    },
    async designer(orgId, itemId) {
      const res = await call(`${API}/${orgId}/items/${itemId}/designer`);
      if (!res.ok) await fail(res, 'Designer-Daten konnten nicht gelesen werden');
      const body = await res.json();
      const etag = res.headers && res.headers.get ? res.headers.get('etag') : null;
      return { ...body, eTag: etag || body.eTag };
    },

    /**
     * Erstes Befüllen eines FRISCH angelegten Designer-Items mit dem vollständigen Flow.
     * Verweigert, wenn das Item schon Daten hat (kein Überschreiben). Liest danach zurück.
     */
    async saveNewFlow(orgId, itemId, flow) {
      if (!flow || !Array.isArray(flow.data) || !flow.data.length) throw new FlowError('Leerer Flow – es wird nichts gespeichert.');
      const steps = flow.data.filter((e) => e.type === 'step-created').length;
      if (!steps) throw new FlowError('Flow ohne Steps – es wird nichts gespeichert.');
      const current = await api.designer(orgId, itemId);
      const existing = Array.isArray(current.data) ? current.data.filter((e) => e.type === 'step-created' || e.type === 'arrow-created') : [];
      // Flow legt neue Apps/Automationen mit vorbelegten Steps an. Die übernehmen wir:
      // unsere Start/End-Steps entfallen, ihre Konfiguration kommt per configuration-changed, Pfeile zeigen auf sie.
      // Vorbelegung erkennen: nur Start (+ optional End und ein Pfeil Start→End), sonst Abbruch.
      const stepsNow = existing.filter((e) => e.type === 'step-created');
      const arrowsNow = existing.filter((e) => e.type === 'arrow-created');
      const isType = (e, t) => String(e.stepType || '').toLowerCase() === t;
      const starts = stepsNow.filter((e) => isType(e, 'start'));
      const ends = stepsNow.filter((e) => isType(e, 'end'));
      // Live (26R1-Zeit, 2026-12-03): neue App = Start + placeholder-created + Pfeil Start→Platzhalter.
      const placeholders = new Set((current.data || []).filter((e) => e.type === 'placeholder-created').map((e) => e.id));
      const defaultArrow = (x) => starts[0] && x.fromStep === starts[0].id && (placeholders.has(x.toStep) || ends.some((e) => e.id === x.toStep));
      const lone = starts.length === 1 && stepsNow.length === starts.length + ends.length && ends.length <= 1 && arrowsNow.length <= 1 && arrowsNow.every(defaultArrow) ? starts[0] : null;
      if (existing.length && !lone) {
        const what = [...stepsNow.map((e) => e.stepType || '?'), ...(arrowsNow.length ? [`${arrowsNow.length} Pfeil(e)`] : [])].join(', ');
        throw new FlowError(`Das Ziel hat schon Steps (${what}). Bestehende Flows werden nie überschrieben – es wurde nichts gespeichert.`);
      }
      if (lone) {
        // Unser Start (und End) werden durch die vorbelegten ersetzt; ein vorbelegter Pfeil Start→End wird gelöscht.
        const swap = (type, keep) => {
          const ours = flow.data.find((e) => e.type === 'step-created' && isType(e, type));
          if (!ours || !keep) return [];
          const rest = flow.data.filter((e) => e !== ours);
          flow = { ...flow, data: JSON.parse(JSON.stringify(rest).split(ours.id).join(keep.id)) };
          return ours.configuration ? [{ type: 'configuration-changed', stepId: keep.id, configuration: ours.configuration }] : [];
        };
        const cfg = [...swap('start', lone), ...swap('end', ends[0])];
        const del = arrowsNow.map((x) => ({ type: 'arrow-deleted', id: x.id, arrowId: x.id }));
        // Vorbelegten Platzhalter („Dummy-Schritt“) entfernen: Flow löscht Elemente per step-deleted (Designer-Code, live 2026-12-03)
        const gone = new Set((current.data || []).filter((e) => e.type === 'step-deleted').map((e) => e.stepId));
        const dropPh = [...placeholders].filter((id) => !gone.has(id)).map((id) => ({ type: 'step-deleted', stepId: id }));
        flow = { ...flow, data: [...del, ...dropPh, ...cfg, ...flow.data] };
      }
      const payload = {
        assets: flow.assets || [],
        parameterTypeExpression: flow.parameterTypeExpression || '{}',
        resultTypeExpression: flow.resultTypeExpression || '{}',
        errors: 0,
        isInbox: false,
        hasSuitcase: false,
        architecture: flow.architecture || 'sequential',
        data: [...(Array.isArray(current.data) ? current.data : []), ...flow.data]
      };
      const res = await call(`${API}/${orgId}/items/${itemId}/designer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(current.eTag ? { 'If-Match': current.eTag } : {}) },
        body: JSON.stringify(payload)
      });
      if (!res.ok) await fail(res, 'Flow konnte nicht gespeichert werden');
      // Zurücklesen und vergleichen
      const after = await api.designer(orgId, itemId);
      const ids = new Set((after.data || []).filter((e) => /-created$/.test(e.type)).map((e) => e.id));
      const want = flow.data.filter((e) => e.type === 'step-created' || e.type === 'arrow-created');
      const missing = want.filter((e) => !ids.has(e.id));
      const stepsAfter = (after.data || []).filter((e) => e.type === 'step-created').length;
      if (lone && (after.data || []).some((e) => e.type === 'step-created' && isType(e, 'start') && e.id !== lone.id)) {
        throw new FlowError('Gespeichert, aber es gibt jetzt zwei Start-Steps. Bitte im Designer prüfen.');
      }
      if (missing.length || stepsAfter !== steps) {
        throw new FlowError(`Gespeichert, aber beim Zurücklesen stimmen die Steps nicht (${stepsAfter} statt ${steps}, ${missing.length} fehlen). Bitte im Designer prüfen.`);
      }
      return { steps: stepsAfter, arrows: want.filter((e) => e.type === 'arrow-created').length };
    },

    async moduleSource(orgId, packageId, assetId) {
      const a = await api.asset(orgId, packageId, assetId);
      const res = await call(`${API}/${orgId}/items/${assetId}/designerXml/${a.mainBranch.headVersionId}`);
      if (!res.ok) await fail(res, 'Modul-Quelle konnte nicht gelesen werden');
      const xml = await res.text();
      const m = xml.match(/<Source>([\s\S]*)<\/Source>/);
      if (!m) return '';
      return m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    },

    /** Modul-Code setzen und committen (Sequenz aus NovacuraBuddy commitModuleCode, live bestätigt). */
    async commitModule(orgId, packageId, assetId, code, message = 'IFS Report Designer') {
      if (!String(code || '').trim()) throw new FlowError('Leerer Modul-Code – es wird nichts gespeichert.');
      const a = await api.asset(orgId, packageId, assetId);
      if (a.type !== 'module') throw new FlowError('Asset ist kein Modul.');
      const name = a.name;
      const xmlEsc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const base = `${API}/${orgId}/items/${assetId}`;
      const text = async (path, body, what) => {
        const res = await call(path, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'If-Match': '*' }, body });
        if (!res.ok) await fail(res, what);
      };
      const setXml = (ver) => text(`${base}/designerXml/${ver}`, `<Module><Name>${xmlEsc(name)}</Name><Source>${xmlEsc(code)}</Source></Module>`, 'Modul-XML konnte nicht gesetzt werden');
      const head = a.mainBranch.headVersionId;
      const branch = a.mainBranch.id;
      await setXml(head);
      await text(`${base}/tasks/${head}`, '@{"$t":"NovaCura.Flow.Engine.Model.ConnectorTaskCollection","$v":1,"d":{}}', 'Modul-Tasks konnten nicht gesetzt werden');
      await text(`${base}/data/${head}`, JSON.stringify({ name, source: code }), 'Modul-Daten konnten nicht gesetzt werden');
      const v = await post(`${base}/branches/${branch}/validate`, { assets: [] }, 'Modul-Prüfung fehlgeschlagen');
      await json(`${base}/branches/${branch}`, 'Modul-Branch konnte nicht aktualisiert werden', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ headVersionId: head, parameterType: '{}', resultType: '{}', isInbox: false, snapshotToken: v && v.snapshot, numberOfErrors: 0 })
      });
      const nb = await post(`${base}/branches/${branch}/commit`, { headVersionId: head, commitMessage: message }, 'Modul-Commit fehlgeschlagen');
      await setXml(nb.headVersionId);
      return { headVersionId: nb.headVersionId, validation: v };
    }
  };
  return api;
}

/** Eindeutiger Name in einer Liste ({name}). */
export function uniqueName(base, list) {
  const taken = new Set((list || []).map((x) => String(x.name).toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} (${i})`.toLowerCase())) return `${base} (${i})`;
}

/** Markierung in der Beschreibung: [rd role=… v=1 …] */
export function rdTag(role, extra = {}) {
  const parts = Object.entries({ role, v: 1, ...extra }).map(([k, v]) => `${k}=${String(v).replace(/[\s\]]/g, '_')}`);
  return `[rd ${parts.join(' ')}]`;
}
export function parseRdTag(description) {
  const m = /\[rd ([^\]]*)\]/.exec(String(description || ''));
  if (!m) return null;
  return Object.fromEntries(m[1].split(/\s+/).filter(Boolean).map((p) => p.split('=')));
}
