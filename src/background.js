// Öffnet das Side Panel per Klick auf das Extension-Icon.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('[RD] setPanelBehavior', err));

// ---------- Novacura Flow: Token des angemeldeten Benutzers mitlesen ----------
// Wie in NovacuraBuddy: Die Flow-Designer-Seite (build.novacura.com) schickt bei jedem Aufruf ihren
// Bearer-Token. Wir merken ihn nur für diese Browser-Sitzung (chrome.storage.session) bis zum
// JWT-Ablauf. Er verlässt den Browser nie und geht nur an build.novacura.com zurück.
const FLOW_TOKEN_KEY = 'rd.flowToken';

function jwtExp(token) {
  try {
    const b = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(b + '='.repeat((4 - (b.length % 4)) % 4)));
    return typeof exp === 'number' ? exp * 1000 - 60000 : Date.now() + 45 * 60000;
  } catch {
    return Date.now() + 45 * 60000;
  }
}

let lastFlowToken = null;
let lastSeen = 0;
let lastSeenAuth = false;
if (chrome.webRequest && chrome.webRequest.onBeforeSendHeaders) {
  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      const h = (details.requestHeaders || []).find((x) => String(x.name).toLowerCase() === 'authorization');
      const m = h && /^bearer\s+(.+)$/i.exec(h.value || '');
      // Diagnose für die Flow-Seite: hat die Extension überhaupt Aufrufe gesehen?
      if (Date.now() - lastSeen > 5000 || (m && !lastSeenAuth)) {
        lastSeen = Date.now();
        lastSeenAuth = !!m;
        chrome.storage.session.set({ 'rd.flowSeen': { at: lastSeen, auth: !!m } }).catch(() => {});
      }
      if (!m || m[1] === lastFlowToken) return;
      lastFlowToken = m[1];
      const orgMatch = /\/organi[sz]ations\/([0-9a-f-]{36})/i.exec(details.url);
      const value = { token: m[1], expiresAt: jwtExp(m[1]), seenAt: Date.now() };
      if (orgMatch) value.orgId = orgMatch[1];
      chrome.storage.session.get(FLOW_TOKEN_KEY).then(({ [FLOW_TOKEN_KEY]: old }) => {
        if (!value.orgId && old && old.orgId) value.orgId = old.orgId;
        return chrome.storage.session.set({ [FLOW_TOKEN_KEY]: value });
      }).catch((err) => console.error('[RD] Flow-Token', err));
    },
    { urls: ['https://build.novacura.com/*'] },
    ['requestHeaders', 'extraHeaders']
  );
}
