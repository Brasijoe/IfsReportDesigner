// Lokaler Start (Node 18+):  node local.mjs   → http://localhost:8787
// Öffentlich per HTTPS z. B.:  cloudflared tunnel --url http://localhost:8787
// Env: PORT, FLOW_BASE, IFS_API_KEY, FLOW_API_KEY, LOG (siehe gateway.mjs)
import http from 'node:http';
import { handle } from './gateway.mjs';

const port = Number(process.env.PORT || 8787);
http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const request = new Request(`http://${req.headers.host || 'localhost'}${req.url}`, {
      method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
    const ctx = { waitUntil: (p) => p.catch((e) => console.error(e)) };
    const r = await handle(request, process.env, ctx);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    console.error(e);
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: String(e) }));
  }
}).listen(port, () => console.log(`[gateway] läuft auf http://localhost:${port} → ${process.env.FLOW_BASE || 'https://run.novacura.com'}`));
