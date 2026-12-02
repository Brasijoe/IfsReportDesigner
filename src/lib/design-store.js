// Designs lokal speichern (chrome.storage.local). Später zusätzlich in Novacura Flow.
//   rd.designs  = { [reportId]: { [name]: { design, savedAt } } }
//   rd.work.<reportId>.<layout> = { design, savedAt }   Arbeitskopie (automatisch)
const KEY = 'rd.designs';
const workKey = (reportId, layout) => `rd.work.${reportId}.${layout || '-'}`;

export function createDesignStore(storage = chrome.storage.local) {
  const all = async () => (await storage.get(KEY))[KEY] || {};
  return {
    async list(reportId) {
      const m = (await all())[reportId] || {};
      return Object.entries(m).map(([name, v]) => ({ name, savedAt: v.savedAt })).sort((a, b) => a.name.localeCompare(b.name));
    },
    async save(reportId, name, design) {
      const a = await all();
      a[reportId] = { ...(a[reportId] || {}), [name]: { design, savedAt: new Date().toISOString() } };
      await storage.set({ [KEY]: a });
    },
    async load(reportId, name) {
      const v = ((await all())[reportId] || {})[name];
      return v ? v.design : null;
    },
    async remove(reportId, name) {
      const a = await all();
      if (a[reportId]) delete a[reportId][name];
      await storage.set({ [KEY]: a });
    },
    async getWork(reportId, layout) {
      const k = workKey(reportId, layout);
      return (await storage.get(k))[k] || null;
    },
    async setWork(reportId, layout, design) {
      await storage.set({ [workKey(reportId, layout)]: { design, savedAt: new Date().toISOString() } });
    },
    /** Beschriftungen (labels) je Report und Sprache: sie sind konstant, nicht auftragsabhängig. */
    async getLabels(host, reportId, lang) {
      const k = `rd.labels.${host}.${reportId}.${lang}`;
      return (await storage.get(k))[k] || null;
    },
    async setLabels(host, reportId, lang, labels, source, xml = null) {
      await storage.set({ [`rd.labels.${host}.${reportId}.${lang}`]: { labels, source, ...(xml ? { xml } : {}), savedAt: new Date().toISOString() } });
    },
    async clearWork(reportId, layout) {
      await storage.remove(workKey(reportId, layout));
    }
  };
}
