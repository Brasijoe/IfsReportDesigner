// Übergabe Side Panel → Designer-Tab über chrome.storage.session (nur für diese Browser-Sitzung).
const KEY = 'rd.job';

export async function saveJob(job) {
  await chrome.storage.session.set({ [KEY]: job });
}

export async function loadJob() {
  const { [KEY]: job = null } = await chrome.storage.session.get(KEY);
  return job;
}

export function onJobChange(fn) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[KEY]) fn(changes[KEY].newValue);
  });
}

/** Holt einen offenen Designer-Tab nach vorn; ohne Antwort binnen kurzer Zeit wird ein neuer geöffnet. */
export async function focusOrOpenDesigner() {
  const ch = new BroadcastChannel('rd-designer');
  const answered = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 400);
    ch.onmessage = (e) => {
      if (e.data === 'here') {
        clearTimeout(t);
        resolve(true);
      }
    };
    ch.postMessage('focus');
  });
  ch.close();
  if (!answered) await chrome.tabs.create({ url: chrome.runtime.getURL('src/designer/designer.html') });
}

/** Im Designer: auf "focus" antworten und den eigenen Tab nach vorn holen. */
export function listenForFocus() {
  const ch = new BroadcastChannel('rd-designer');
  ch.onmessage = async (e) => {
    if (e.data !== 'focus') return;
    ch.postMessage('here');
    try {
      const tab = await chrome.tabs.getCurrent();
      if (tab) {
        await chrome.tabs.update(tab.id, { active: true });
        if (chrome.windows) await chrome.windows.update(tab.windowId, { focused: true });
      }
    } catch { /* egal */ }
  };
}
