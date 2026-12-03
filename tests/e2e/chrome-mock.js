// Ersetzt die chrome.*-APIs, damit Side Panel und Designer als normale Seiten im Test laufen.
// Speicher liegt in localStorage (gemeinsam für alle Tabs derselben Herkunft).
(() => {
  const listeners = [];
  const area = (name) => {
    const P = `__chrome.${name}.`;
    const read = (k) => { const v = localStorage.getItem(P + k); return v === null ? undefined : JSON.parse(v); };
    const all = () => Object.keys(localStorage).filter((k) => k.startsWith(P)).map((k) => k.slice(P.length));
    const fire = (changes) => listeners.forEach((fn) => fn(changes, name));
    return {
      async get(keys) {
        const list = keys == null ? all() : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        const out = {};
        for (const k of list) { const v = read(k); if (v !== undefined) out[k] = v; else if (keys && typeof keys === 'object' && !Array.isArray(keys)) out[k] = keys[k]; }
        return out;
      },
      async set(obj) {
        const changes = {};
        for (const [k, v] of Object.entries(obj)) { changes[k] = { oldValue: read(k), newValue: v }; localStorage.setItem(P + k, JSON.stringify(v)); }
        fire(changes);
      },
      async remove(keys) {
        const changes = {};
        for (const k of [].concat(keys)) { changes[k] = { oldValue: read(k) }; localStorage.removeItem(P + k); }
        fire(changes);
      }
    };
  };
  window.addEventListener('storage', (e) => {
    const m = /^__chrome\.(local|session)\.(.*)$/.exec(e.key || '');
    if (m) listeners.forEach((fn) => fn({ [m[2]]: { oldValue: e.oldValue && JSON.parse(e.oldValue), newValue: e.newValue && JSON.parse(e.newValue) } }, m[1]));
  });
  window.__permissionRequests = [];
  window.chrome = {
    storage: { local: area('local'), session: area('session'), onChanged: { addListener: (fn) => listeners.push(fn) } },
    runtime: { id: 'testext', getURL: (p) => location.origin + '/' + p.replace(/^\//, '') },
    permissions: {
      contains: async () => false,
      request: async (p) => { window.__permissionRequests.push(p); return true; }
    },
    tabs: {
      create: async ({ url }) => { window.open(url, '_blank'); return {}; },
      getCurrent: async () => undefined,
      update: async () => ({}),
      query: async () => window.__flowTabs || []
    },
    scripting: { executeScript: async () => [{ result: window.__flowTabTokens || [] }] },
    declarativeNetRequest: { updateSessionRules: async () => {} }
  };
})();

// Playwright kann bei fetch() keine Weiterleitung (302) aus einer abgefangenen Antwort folgen.
// Für die Realm-Erkennung liefert der Test daher die Antwort so, wie Chrome sie nach der
// Weiterleitung sieht: mit der Login-Adresse als response.url.
(() => {
  const orig = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const u = String(input && input.url ? input.url : input);
    if (/^https:\/\/ifs\.test\/main\/ifsapplications\/web\/$/.test(u)) {
      const r = await orig('https://ifs.test/auth/realms/demo/protocol/openid-connect/auth?client_id=IFS_aurena', init);
      return { ok: r.ok, status: r.status, url: 'https://ifs.test/auth/realms/demo/protocol/openid-connect/auth?client_id=IFS_aurena', text: () => r.text() };
    }
    return orig(input, init);
  };
})();
