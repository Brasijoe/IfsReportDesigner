// Gespeicherte IFS-Verbindungen. Das Client-Secret liegt nur verschlüsselt in chrome.storage.local
// (AES-GCM, Schlüssel aus dem Master-Passwort). Der abgeleitete Schlüssel liegt für die laufende
// Browser-Sitzung in chrome.storage.session, damit Side Panel und Designer-Tab ihn teilen.
import * as C from './crypto.js';
import { normalizeBaseUrl, requestToken, tokenEndpointFor } from './ifs-auth.js';

const K = {
  instances: 'rd.instances',
  active: 'rd.activeInstance',
  salt: 'rd.credSalt',
  verifier: 'rd.credVerifier',
  sessionKey: 'rd.sessionKey',
  tokens: 'rd.tokens'
};

export function createStore({ storage = globalThis.chrome && chrome.storage, fetchImpl } = {}) {
  let cachedKey = null;

  async function getKey() {
    if (cachedKey) return cachedKey;
    const { [K.sessionKey]: raw } = await storage.session.get(K.sessionKey);
    if (raw) cachedKey = await C.importKeyRaw(raw);
    return cachedKey;
  }

  async function requireKey() {
    const key = await getKey();
    if (!key) throw Object.assign(new Error('Gesperrt: bitte zuerst das Master-Passwort eingeben.'), { code: 'LOCKED' });
    return key;
  }

  async function getLockStatus() {
    const { [K.salt]: salt } = await storage.local.get(K.salt);
    return { passwordSet: !!salt, unlocked: !!(await getKey()) };
  }

  /** Erstes Mal: legt das Master-Passwort fest. Danach: prüft es. */
  async function unlock(password) {
    if (!password) throw new Error('Bitte ein Master-Passwort eingeben.');
    const { [K.salt]: salt, [K.verifier]: verifier } = await storage.local.get([K.salt, K.verifier]);
    let key;
    if (!salt) {
      const newSalt = C.generateSalt();
      key = await C.deriveKey(password, newSalt);
      await storage.local.set({ [K.salt]: newSalt, [K.verifier]: await C.makeVerifier(key) });
    } else {
      key = await C.deriveKey(password, salt);
      if (!(await C.checkVerifier(key, verifier))) throw new Error('Master-Passwort falsch.');
    }
    cachedKey = key;
    await storage.session.set({ [K.sessionKey]: await C.exportKeyRaw(key) });
    return true;
  }

  async function lock() {
    cachedKey = null;
    await storage.session.remove([K.sessionKey, K.tokens]);
  }

  /** Passwort vergessen: Prüfwert und alle Secrets weg, Verbindungsdaten ohne Secret bleiben. */
  async function resetMasterPassword() {
    await lock();
    await storage.local.remove([K.salt, K.verifier]);
    const all = await readInstances();
    for (const k of Object.keys(all)) delete all[k].encryptedSecret;
    await storage.local.set({ [K.instances]: all });
  }

  async function readInstances() {
    const { [K.instances]: all = {} } = await storage.local.get(K.instances);
    return all;
  }

  async function listInstances() {
    const all = await readInstances();
    return Object.entries(all).map(([baseUrl, v]) => ({ baseUrl, ...v, encryptedSecret: undefined, hasSecret: !!v.encryptedSecret }));
  }

  async function getActive() {
    const { [K.active]: active } = await storage.local.get(K.active);
    const list = await listInstances();
    return list.find((i) => i.baseUrl === active) || list[0] || null;
  }

  async function setActive(baseUrl) {
    await storage.local.set({ [K.active]: normalizeBaseUrl(baseUrl) });
  }

  /** Speichert eine Verbindung erst, nachdem ein Token-Abruf geklappt hat.
   *  Leeres Secret bei bestehender Verbindung = gespeichertes Secret behalten. */
  async function saveInstance({ baseUrl, name, realm, clientId, clientSecret, company, langCode }) {
    const key = await requireKey();
    const origin = normalizeBaseUrl(baseUrl);
    const all = await readInstances();
    const existing = all[origin] || {};
    let secret = String(clientSecret || '').trim();
    if (!secret) {
      if (!existing.encryptedSecret) throw new Error('Bitte das Client-Secret eingeben.');
      secret = await C.decryptText(key, existing.encryptedSecret);
    }
    if (!String(realm || '').trim()) throw new Error('Bitte den Realm eingeben oder erkennen lassen.');
    if (!String(clientId || '').trim()) throw new Error('Bitte die Client-ID eingeben.');
    const tokenEndpoint = tokenEndpointFor(origin, realm);
    const { token, expiresIn } = await requestToken({ tokenEndpoint, clientId, clientSecret: secret }, fetchImpl);
    all[origin] = {
      name: String(name || '').trim() || new URL(origin).hostname,
      realm: String(realm).trim(),
      tokenEndpoint,
      clientId: String(clientId).trim(),
      company: String(company || '').trim(),
      langCode: String(langCode || '').trim() || 'en',
      encryptedSecret: await C.encryptText(key, secret)
    };
    await storage.local.set({ [K.instances]: all, [K.active]: origin });
    await cacheToken(origin, token, expiresIn);
    return origin;
  }

  async function updateSettings(baseUrl, fields) {
    const origin = normalizeBaseUrl(baseUrl);
    const all = await readInstances();
    if (!all[origin]) return;
    all[origin] = { ...all[origin], ...fields };
    await storage.local.set({ [K.instances]: all });
  }

  async function deleteInstance(baseUrl) {
    const origin = normalizeBaseUrl(baseUrl);
    const all = await readInstances();
    delete all[origin];
    await storage.local.set({ [K.instances]: all });
    await clearToken(origin);
  }

  async function cacheToken(origin, token, expiresIn) {
    const { [K.tokens]: tokens = {} } = await storage.session.get(K.tokens);
    tokens[origin] = { token, expiresAt: Date.now() + (expiresIn - 30) * 1000 };
    await storage.session.set({ [K.tokens]: tokens });
  }

  async function clearToken(baseUrl) {
    const origin = normalizeBaseUrl(baseUrl);
    const { [K.tokens]: tokens = {} } = await storage.session.get(K.tokens);
    delete tokens[origin];
    await storage.session.set({ [K.tokens]: tokens });
  }

  async function getToken(baseUrl) {
    const origin = normalizeBaseUrl(baseUrl);
    const { [K.tokens]: tokens = {} } = await storage.session.get(K.tokens);
    const hit = tokens[origin];
    if (hit && hit.expiresAt > Date.now()) return hit.token;
    const key = await requireKey();
    const inst = (await readInstances())[origin];
    if (!inst) throw new Error(`Keine Verbindung für ${origin} gespeichert.`);
    if (!inst.encryptedSecret) throw new Error('Secret fehlt (Master-Passwort wurde zurückgesetzt). Bitte Verbindung neu speichern.');
    const clientSecret = await C.decryptText(key, inst.encryptedSecret);
    const { token, expiresIn } = await requestToken({ tokenEndpoint: inst.tokenEndpoint, clientId: inst.clientId, clientSecret }, fetchImpl);
    await cacheToken(origin, token, expiresIn);
    return token;
  }

  return { getLockStatus, unlock, lock, resetMasterPassword, listInstances, getActive, setActive, saveInstance, updateSettings, deleteInstance, getToken, clearToken };
}
