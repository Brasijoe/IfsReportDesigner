// IFS Bearer → Novacura Flow x-api-key Gateway (nur für Tests).
//
// IFS External Reports Gateway sendet:  Authorization: Bearer <API Key>
// Flow-Automationen erwarten:            x-api-key: <Access Key>
//
// Aufruf:  POST https://<gateway>/<pfad>  →  POST <FLOW_BASE>/<pfad>
// Beispiel: https://<gateway>/<envId>/<automationId> → https://run.novacura.com/<envId>/<automationId>
//
// Modi:
//  A) Durchreichen (Standard, keine Secrets im Gateway): Bearer-Wert wird 1:1 als x-api-key gesendet.
//     In IFS als "API Key" also den Flow Access Key eintragen (muss 32–64 Zeichen A-Za-z0-9- haben).
//  B) Tauschen: IFS_API_KEY und FLOW_API_KEY gesetzt → Bearer muss IFS_API_KEY sein, gesendet wird FLOW_API_KEY.

const DEFAULT_FLOW_BASE = 'https://run.novacura.com';
const DROP = new Set(['authorization', 'host', 'content-length', 'connection', 'cf-connecting-ip',
  'cf-ipcountry', 'cf-ray', 'cf-visitor', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip']);

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const json = (status, obj) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json' } });

export async function handle(request, env = {}, ctx) {
  const url = new URL(request.url);
  const log = env.LOG !== 'off';

  // "Test Endpoint URL" in IFS macht ein GET → einfach OK melden.
  if (request.method === 'GET' || request.method === 'HEAD') {
    return json(200, { status: 'ok', service: 'ifs-bearer-gateway' });
  }
  if (request.method !== 'POST') return json(405, { error: 'Only POST' });
  if (url.pathname === '/' || url.pathname === '') {
    return json(400, { error: 'Pfad fehlt: /<envId>/<automationId>' });
  }

  const auth = request.headers.get('authorization') || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return json(401, { error: 'Authorization: Bearer fehlt' });
  const bearer = m[1].trim();

  let flowKey = bearer;
  if (env.FLOW_API_KEY) {
    if (!env.IFS_API_KEY || !timingSafeEqual(bearer, env.IFS_API_KEY)) {
      return json(401, { error: 'API Key ungültig' });
    }
    flowKey = env.FLOW_API_KEY;
  }

  const base = (env.FLOW_BASE || DEFAULT_FLOW_BASE).replace(/\/+$/, '');
  const target = base + url.pathname + url.search;

  const headers = new Headers();
  for (const [k, v] of request.headers) if (!DROP.has(k.toLowerCase())) headers.set(k, v);
  headers.set('x-api-key', flowKey);
  if (!headers.has('accept')) headers.set('accept', 'application/json');

  const body = await request.arrayBuffer();
  if (log) {
    let info = '';
    try { const p = JSON.parse(new TextDecoder().decode(body));
      info = ` traceId=${p.traceId} printJobKey=${p.printJobKey} layout=${p.layoutName}`; } catch {}
    console.log(`[gateway] POST ${url.pathname} → ${target}${info}`);
  }

  // Asynchron (Standard): IFS sofort 202 geben und Flow danach aufrufen. IFS-Doku: Endpoint soll schnell
  // mit 2xx antworten; der traceId-Token ist für GetFullXml offenbar erst NACH der Antwort an IFS gültig
  // (synchron kam GetFullXml leer zurück). ASYNC=off schaltet auf synchron zurück.
  if (env.ASYNC !== 'off' && ctx && ctx.waitUntil) {
    const delay = Number(env.DELAY_MS ?? 3000);
    ctx.waitUntil((async () => {
      await new Promise((r) => setTimeout(r, delay));
      await forward(target, headers, body, log);
    })());
    return json(202, { status: 'accepted' });
  }
  return forward(target, headers, body, log);
}

async function forward(target, headers, body, log) {
  let res;
  try {
    res = await fetch(target, { method: 'POST', headers, body, redirect: 'manual' });
  } catch (e) {
    console.log(`[gateway] Flow nicht erreichbar: ${e}`);
    return json(502, { error: 'Flow nicht erreichbar', detail: String(e) });
  }
  const resBody = await res.arrayBuffer();
  if (log) {
    let msg = `[gateway] Flow antwortet ${res.status}`;
    if (res.status >= 400) {
      msg += ` | content-type=${headers.get('content-type')} | Antwort: ` +
        new TextDecoder().decode(resBody).slice(0, 800);
    }
    console.log(msg);
  }

  const out = new Headers(res.headers);
  out.delete('content-encoding'); out.delete('content-length'); out.delete('transfer-encoding');
  return new Response(resBody, { status: res.status, headers: out });
}

// Cloudflare Worker
export default { fetch: (request, env, ctx) => handle(request, env, ctx) };
