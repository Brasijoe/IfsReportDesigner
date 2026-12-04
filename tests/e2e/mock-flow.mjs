// Nachgebaute Novacura-Flow-Admin-API (build.novacura.com) für die Browser-Tests.
// Bildet das live beobachtete Verhalten nach: Designer-POST hängt Events an, ETag im Header,
// Products/Assets bekommen einen mainBranch. Jeder schreibende Aufruf wird protokolliert.
export const FLOW = 'https://build.novacura.com';
export const ORG = '6ce39144-0000-4000-8000-000000000001';
export const USER = 'dd72d790-0000-4000-8000-000000000002';

export function fakeJwt(expSeconds = Math.floor(Date.now() / 1000) + 3600) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'none' })}.${b({ exp: expSeconds, sub: USER })}.sig`;
}

export function createMockFlow() {
  const uuid = () => crypto.randomUUID();
  const st = {
    packages: [{ id: 'pkg-other', name: 'Andere Sachen', description: '' }],
    connectors: [
      { id: 'con-fs', name: 'File System (unconnected)', type: 'FileSystem' },
      { id: 'con-ifs', name: 'IFS Cloud', type: 'Http.Rest' }
    ],
    items: new Map(), // id → { kind, type, name, description, packageId, data[], assets[], etag, mainBranch, source }
    tags: [{ id: 'tag-other', name: 'Golf', color: '#141635' }],
    writes: [],
    commits: []
  };
  const newItem = (o) => {
    const it = { ...o, id: uuid(), data: [], assets: [], etag: '"e1"', mainBranch: { id: uuid(), headVersionId: uuid() } };
    st.items.set(it.id, it);
    return it;
  };
  const json = (route, body, status = 200, headers = {}) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-expose-headers': 'etag', ...headers }, body: JSON.stringify(body) });

  async function handler(route) {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const m = req.method();
    const auth = req.headers().authorization || '';
    if (!/^Bearer .+/.test(auth) || req.headers()['x-origin'] !== 'HubWebApp') return json(route, { error: 'unauthorized' }, 401);
    if (m !== 'GET') st.writes.push({ method: m, path: p, body: req.postData(), ifMatch: req.headers()['if-match'] });
    let r;
    if (p === '/admin/security/api/v3/user/whoAmI') return json(route, { userBasicDto: { id: USER }, organizations: [{ id: ORG, name: 'Testorg' }] });
    if (p === `/admin/admin-connector/api/organisation/${ORG}/connectors`) return json(route, st.connectors);
    if (p === `/admin/tags/api/organizations/${ORG}/domains/applications/tags`) {
      if (m === 'GET') return json(route, st.tags);
      const b = JSON.parse(req.postData());
      const t = { id: uuid(), name: b.name, color: b.color };
      st.tags.push(t);
      return json(route, t);
    }
    const A = `/admin/application/api/v2/organisations/${ORG}`;
    if (p === `${A}/packages` && m === 'GET') return json(route, st.packages);
    if (p === `${A}/packages` && m === 'POST') {
      const b = JSON.parse(req.postData());
      const pkg = { id: uuid(), name: b.name, description: b.description };
      st.packages.push(pkg);
      return json(route, pkg);
    }
    if ((r = new RegExp(`^${A}/packages/([^/]+)/(products|assets)$`).exec(p))) {
      const [, pkgId, kind] = r;
      if (m === 'GET') return json(route, [...st.items.values()].filter((i) => i.packageId === pkgId && i.kind === kind).map(({ data, assets, ...x }) => x));
      const b = JSON.parse(req.postData());
      const it = newItem({ kind, packageId: pkgId, name: b.name, type: b.type, description: b.description, tagIds: b.tagIds || [] });
      // Wie live: neue Apps/Automationen haben schon einen leeren Start-Step
      if (kind === 'products' || b.type === 'component') {
        const s0 = uuid();
        const ph = uuid();
        it.data = [{ type: 'step-created', id: s0, stepType: 'start', location: { x: 0, y: 0 }, label: '', configuration: null }, { type: 'placeholder-created', id: ph }, { type: 'arrow-created', id: uuid(), fromStep: s0, toStep: ph }];
      }
      return json(route, { id: it.id, name: it.name, type: it.type, mainBranch: it.mainBranch });
    }
    if ((r = new RegExp(`^${A}/packages/([^/]+)/(products|assets)/([^/]+)$`).exec(p))) {
      const it = st.items.get(r[3]);
      if (!it) return json(route, {}, 404);
      return json(route, { id: it.id, name: it.name, type: it.type, description: it.description, tagIds: it.tagIds || [], mainBranch: it.mainBranch });
    }
    if ((r = new RegExp(`^${A}/items/([^/]+)/designer$`).exec(p))) {
      const it = st.items.get(r[1]);
      if (!it) return json(route, {}, 404);
      if (m === 'GET') return json(route, { assets: it.assets, data: it.data, parameterTypeExpression: '{}', resultTypeExpression: '{}', isInbox: false, hasSuitcase: false, architecture: 'sequential', packageInfo: { id: it.packageId } }, 200, { etag: it.etag });
      if (req.headers()['if-match'] !== it.etag) return json(route, { error: 'etag' }, 412);
      const b = JSON.parse(req.postData());
      // Verhalten wie live: neue Events werden an die Head-Version angehängt
      const known = new Set(it.data.map((e) => e.id).filter(Boolean));
      it.data = [...it.data, ...b.data.filter((e) => !e.id || !known.has(e.id) || !/-created$/.test(e.type))];
      it.assets = b.assets;
      it.etag = `"e${Number(it.etag.replace(/\D/g, '')) + 1}"`;
      return route.fulfill({ status: 204 });
    }
    if ((r = new RegExp(`^${A}/items/([^/]+)/(designerXml|tasks|data)/([^/]+)$`).exec(p))) {
      const it = st.items.get(r[1]);
      if (r[2] === 'designerXml' && m === 'GET') return route.fulfill({ status: 200, contentType: 'text/plain', body: it.xml || '' });
      if (r[2] === 'designerXml') it.xml = req.postData();
      if (r[2] === 'data') it.source = JSON.parse(req.postData()).source;
      return route.fulfill({ status: 204 });
    }
    if ((r = new RegExp(`^${A}/items/([^/]+)/branches/([^/]+)(/validate|/commit)?$`).exec(p))) {
      const it = st.items.get(r[1]);
      if (r[3] === '/validate') return json(route, { snapshot: 'snap' });
      if (r[3] === '/commit') {
        st.commits.push({ id: it.id, type: it.type });
        it.mainBranch = { ...it.mainBranch, headVersionId: uuid() };
        return json(route, it.mainBranch);
      }
      return json(route, {});
    }
    return json(route, { error: 'nicht nachgebaut: ' + m + ' ' + p }, 404);
  }
  return { handler, state: st, newItem };
}
