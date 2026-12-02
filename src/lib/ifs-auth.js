// Anmeldung an IFS Cloud per OAuth Client Credentials (Keycloak / IFS IAM).
// Muster aus NovacuraBuddy lib/ifs-instances.js (requestIfsToken, Origin-Regel).

/** Origin einer eingegebenen IFS-URL (ohne Pfad, ohne Slash am Ende). */
export function normalizeBaseUrl(url) {
  const raw = String(url || '').trim();
  return new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw).origin;
}

export function tokenEndpointFor(baseUrl, realm) {
  return `${normalizeBaseUrl(baseUrl)}/auth/realms/${encodeURIComponent(String(realm).trim())}/protocol/openid-connect/token`;
}

/** Liest den Realm aus der Login-Weiterleitung des Web-Clients
 *  (GET /main/ifsapplications/web/ ohne Cookies → /auth/realms/<realm>/protocol/openid-connect/auth). */
export async function discoverRealm(baseUrl, fetchImpl = fetch) {
  const res = await fetchImpl(normalizeBaseUrl(baseUrl) + '/main/ifsapplications/web/', { credentials: 'omit', redirect: 'follow' });
  const m = /\/auth\/realms\/([^/?#]+)\//.exec(res.url || '');
  if (!m) throw new Error('Realm nicht erkannt. Bitte von Hand eintragen (steht in der Login-Adresse nach /auth/realms/).');
  return decodeURIComponent(m[1]);
}

/** Neuere IFS-IAM-Versionen antworten auf `Origin: chrome-extension://…` mit 403 "Invalid origin".
 *  Eine Session-Regel entfernt den Origin-Header nur für Token-Aufrufe dieser Extension. */
export async function ensureNoOriginRule(url) {
  try {
    const dnr = globalThis.chrome && chrome.declarativeNetRequest;
    if (!dnr || !dnr.updateSessionRules || !chrome.runtime || !chrome.runtime.id) return;
    const u = new URL(url);
    let id = 7000;
    for (const ch of u.origin + u.pathname) id = (id * 31 + ch.charCodeAt(0)) % 900000;
    id += 7000;
    await dnr.updateSessionRules({
      removeRuleIds: [id],
      addRules: [{
        id,
        priority: 1,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Origin', operation: 'remove' }] },
        condition: {
          urlFilter: '|' + u.origin + u.pathname,
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: ['xmlhttprequest'],
          requestMethods: ['post']
        }
      }]
    });
  } catch {
    /* best effort */
  }
}

/** Ein Token-Aufruf. Werte werden getrimmt: ein mitkopiertes Leerzeichen führt sonst zu "unauthorized_client". */
export async function requestToken({ tokenEndpoint, clientId, clientSecret }, fetchImpl) {
  const endpoint = String(tokenEndpoint).trim();
  const params = new URLSearchParams();
  params.set('grant_type', 'client_credentials');
  params.set('client_id', String(clientId).trim());
  params.set('client_secret', String(clientSecret).trim());
  if (!fetchImpl) await ensureNoOriginRule(endpoint);
  const res = await (fetchImpl || fetch)(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString()
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Token-Abruf fehlgeschlagen (${res.status})${text ? ': ' + text.slice(0, 300) : ''}`);
  }
  const data = await res.json();
  if (!data.access_token) throw new Error('Token-Antwort ohne access_token.');
  return { token: data.access_token, expiresIn: Number(data.expires_in) || 300 };
}
