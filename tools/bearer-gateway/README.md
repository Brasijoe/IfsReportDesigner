# IFS Bearer → Flow x-api-key Gateway (nur Test)

IFS External Reports Gateway ruft den Report-Endpoint mit `Authorization: Bearer <API Key>` auf.
Novacura Flow Connect-Automationen akzeptieren nur `x-api-key: <Access Key>`.
Dieses Mini-Gateway nimmt den IFS-Aufruf an, setzt `x-api-key` und leitet den Body unverändert an Flow weiter.
Die Flow-Antwort (Status + Body) geht 1:1 an IFS zurück. Für Live ist eine dauerhafte Lösung vorgesehen.

```
IFS ──POST + Bearer──▶ Gateway /<envId>/<automationId> ──POST + x-api-key──▶ https://run.novacura.com/<envId>/<automationId>
```

- `GET` (IFS „Test Endpoint URL“) → `200 {"status":"ok"}` ohne Weiterleitung.
- Weitergeleitet wird nur an `FLOW_BASE` (Standard `https://run.novacura.com`), der Pfad wird übernommen.
- Log je Aufruf: Pfad, `traceId`, `printJobKey`, `layoutName`, Flow-Status (keine Keys).

## Modi

| Modus | Konfiguration | IFS „API Key“ |
|---|---|---|
| **A Durchreichen** (Standard) | nichts | = Flow Access Key (muss 32–64 Zeichen `A-Za-z0-9-` erfüllen) |
| **B Tauschen** | `IFS_API_KEY` + `FLOW_API_KEY` als Secret | eigener Key = `IFS_API_KEY`; Gateway prüft ihn und sendet `FLOW_API_KEY` |

Modus B nehmen, wenn der Flow-Key die IFS-Regel nicht erfüllt oder IFS einen anderen Key bekommen soll.

## Variante 1: Cloudflare Worker (feste HTTPS-URL, kostenlos)

```bash
cd tools/bearer-gateway
npx wrangler login
npx wrangler deploy                      # → https://ifs-bearer-gateway.<account>.workers.dev
# nur Modus B:
npx wrangler secret put IFS_API_KEY
npx wrangler secret put FLOW_API_KEY
npx wrangler tail                        # Live-Log
```

## Variante 2: Lokal + Tunnel (ohne Konto, URL ändert sich bei jedem Start)

```bash
cd tools/bearer-gateway
node local.mjs                           # http://localhost:8787 (Node 18+)
cloudflared tunnel --url http://localhost:8787   # → https://<zufall>.trycloudflare.com
```
Windows PowerShell, Modus B: `$env:IFS_API_KEY="…"; $env:FLOW_API_KEY="…"; node local.mjs`

## In IFS eintragen

Layout (`.irg`) → External Reports Gateway Settings:
- **Report Endpoint URL:** `https://<gateway>/<envId>/<automationId>` (= Flow-Automation-URL, nur Host getauscht)
- **Test Endpoint URL:** `https://<gateway>/`
- **API Key:** siehe Modus

## Test ohne IFS

```bash
curl -X POST https://<gateway>/<envId>/<automationId> \
  -H "Authorization: Bearer <IFS API Key>" -H "Content-Type: application/json" \
  -d '{"traceId":"test","reportKey":"X","dataKey":"1","layoutName":"X.irg","printJobKey":"1","language":"en"}'
```
Achtung: Ein echter Flow-Lauf ruft danach `GetFullXml` mit dem Token auf; mit Fake-Daten schlägt das erwartungsgemäß fehl.

## Hinweise

- IFS ruft über die sequenzielle Queue `EXTERNAL_REPORTING` auf. Die Automation sollte schnell antworten (Flow: > 3 min → 202 + Callback).
- Keys nie committen oder in Chats posten.
