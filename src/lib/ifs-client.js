// Schlanker REST-Client für IFS-Cloud-Projections (Muster: NovacuraBuddy lib/ifs-client.js).
// Header wie im IFS-Web-Client mitgeschnitten: IEEE754Compatible JSON, Prefer: wait=99999.

export const PROJECTION_ROOT = '/main/ifsapplications/projection/v1/';
const ODATA_JSON = 'application/json;IEEE754Compatible=true';
const ODATA_ACCEPT = 'application/json;odata.metadata=full;IEEE754Compatible=true';

export class IfsError extends Error {
  constructor(message, { status, body, path } = {}) {
    super(message);
    this.status = status;
    this.body = body;
    this.path = path;
  }
}

/** Fehlermeldung aus einem IFS-Fehler-Body (details zuerst, dort steht der ORA-Text). */
export function ifsErrorMessage(body) {
  try {
    const e = JSON.parse(body).error || {};
    const details = (e.details || []).map((d) => d && d.message).filter(Boolean);
    return details.length ? details.join(' ') : e.message || null;
  } catch {
    return null;
  }
}

export function createIfsClient({ baseUrl, getToken, clearToken, fetchImpl, log }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));

  async function request(path, init = {}, retried = false) {
    const url = baseUrl + (path.startsWith('/') ? path : PROJECTION_ROOT + path);
    const token = await getToken();
    const t0 = Date.now();
    const res = await doFetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
    if (log) log({ method: init.method || 'GET', path: url.replace(baseUrl, ''), status: res.status, ms: Date.now() - t0 });
    if (res.status === 401 && !retried) {
      await clearToken();
      return request(path, init, true);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const msg = ifsErrorMessage(text) || text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
      throw new IfsError(`IFS-Aufruf fehlgeschlagen (${path.split('?')[0]}, HTTP ${res.status})${msg ? ': ' + msg : ''}`, { status: res.status, body: text, path });
    }
    return res;
  }

  const json = async (res) => (res.status === 204 ? undefined : res.json());
  const odataHeaders = (etag) => ({ 'Content-Type': ODATA_JSON, Accept: ODATA_ACCEPT, Prefer: 'wait=99999', ...(etag ? { 'If-Match': etag } : {}) });

  return {
    baseUrl,
    get: async (path) => json(await request(path, { headers: { Accept: ODATA_ACCEPT, Prefer: 'wait=99999' } })),
    getText: async (path) => (await request(path, { headers: { Accept: '*/*' } })).text(),
    getBlob: async (path) => (await request(path, { headers: { Accept: '*/*' } })).blob(),
    post: async (path, body, etag) => json(await request(path, { method: 'POST', headers: odataHeaders(etag), body: JSON.stringify(body || {}) })),
    patch: async (path, body, etag) => json(await request(path, { method: 'PATCH', headers: odataHeaders(etag || '*'), body: JSON.stringify(body || {}) }))
  };
}
