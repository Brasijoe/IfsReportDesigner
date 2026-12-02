# IFS Cloud External Reports Gateway – Projektwissen

**Stand:** 2026-12-02 · **Zweck:** Alles, was öffentlich zum External Reports Gateway (ERG, Layout-Typ `.irg`) bekannt ist, plus Abbildung auf Novacura Flow.
**Legende:** 📘 = offiziell dokumentiert (IFS Techdocs, wörtlich übernommen/übersetzt) · 💬 = Community/Partner-Aussage · 🔍 = eigene Ableitung, nicht verifiziert.
Technische Bezeichner bleiben englisch.

---

## 0. Das Wichtigste in Kürze

1. 📘 Druck mit einem `.irg`-Layout → IFS Reporting Hub schickt **asynchron über IFS Connect** einen `POST` (JSON) an unsere **Report Endpoint URL** (HTTPS), Header `Authorization: Bearer <API Key>`.
2. 📘 Payload: `traceId`, `reportKey`, `dataKey`, `layoutName`, `printJobKey`, `language`, `numberFormatting`.
3. 📘 Daten holen (ab **26R1** dokumentiert): `POST …/int/ifsapplications/projection/v1/ReportGatewayHandler.svc/GetFullXml` `{PrintJobId, Token=traceId}` → ObjKey → `GET …/XmlVirtualSet(Objkey='…')/FileData` = Report-XML. **Token ist Einmal-Token.**
4. 📘 PDF zurück: `FndTempLobs` anlegen → `PUT …/BlobData` (octet-stream, If-Match ETag) → `POST …/ReportGatewayHandler.svc/Upload` `{PrintJobId, CorrelationId=traceId, ResultKey=dataKey, PdfTempLobId}`.
5. 📘 Auth gegen IFS: OAuth2 Client Credentials, ausgelieferter IAM-Client **`IFS_reporting_external`**, Service-User **`IFSFNDTPIINT`**, Permission Set **`IFS_FNDTPIINT`** (nur Projection `ReportGatewayHandler`). Komponente **FNDTPI** muss aktiv sein.
6. 💬 **File Storage Service (FSS) muss aktiv sein**, sonst schlägt `Upload` mit HTTP 500 fehl.
7. 🔍 Für Flow kritisch: IFS sendet den API-Key als `Authorization: Bearer`, der Flow-Webhook erwartet (laut Flow-Kontext) `x-api-key`. Das muss als Erstes getestet werden (siehe §8).

---

## 1. Was ist das Gateway?

📘 Generische, herstellerneutrale Schnittstelle, mit der externe Reporting-Tools IFS-Operational-Reports rendern. Ablauf laut Doku: Druckereignis in IFS Cloud Web mit Layout-Typ „External Reports Gateway“ → IFS Reporting Hub benachrichtigt das externe System asynchron über IFS Connect → externes System erzeugt den Report und speichert das PDF über einen gesicherten API-Endpunkt in IFS → das PDF wird **verpflichtend auf Viren gescannt** und dann im **IFS File Storage Service** abgelegt → Benutzer bekommen Statusbenachrichtigungen.

💬 Martin Olsson (IFS, Sep 2025): IFS liefert nur den Integrationspunkt; die Anbindung an das gewünschte Reporting-Tool muss man selbst bauen. Datenquelle ist das Report-XML (nicht die Result-Set-Tabellen). Bestehende Crystal-Layouts lassen sich teilweise wiederverwenden, müssen aber auf das XML umgestellt werden.
💬 IFS-Deprecation-Log (Feb 2025): „generic report rendering engine integration“ für jede Engine, die XML annimmt und PDF liefert.

---

## 2. Voraussetzungen und Einrichtung 📘

- Komponente **FNDTPI** im Solution Set aktiv.
- Externer REST-Dienst, der Anfragen annimmt.
- **Layout anlegen:** *Report Definitions* → Report wählen → neues Layout mit Typ **External Reports Gateway**. Layout-**Name muss auf `.irg` enden**, Titel frei. Danach erscheint es im Druckdialog (*Order Report*).
- **Seite „External Reports Gateway Settings“** (IFS Cloud Web):

| Parameter | Pflicht | Bedeutung |
|---|---|---|
| Report Endpoint URL | ja | Gültige **HTTPS**-URL. Hierhin geht der `POST` zum Auslösen der Reporterzeugung. |
| Test Endpoint URL | nein | HTTPS-URL; Aktion **Test Connection** sendet einen **`GET`** dorthin. |
| API Key | ja | Wird verschlüsselt gespeichert und bei Eingabe validiert: **32–64 Zeichen, nur alphanumerisch und Bindestrich `-`**, keine anderen Sonderzeichen. |
| Scanning Timeout Period | nein | Timeout für den Virenscan vor Ablage im FSS; Überschreitung → Fehlermeldung. **Default 30 Minuten.** |
| Log Retention Period | nein | Aufbewahrung des Execution Logs. **Default 30 Tage** (geplanter DB-Task räumt auf). |

- Aktionen auf der Seite: **IFS Connect Configurations** (Dropdown, springt gefiltert zu den Connect-Objekten; „nicht ändern nötig“), **Application Messages** (gefilterte Nachrichtenliste).

### IFS-Connect-Objekte (kommen mit FNDTPI) 📘
| Typ | Name |
|---|---|
| REST Sender | `EXTERNAL_REPORTING_REST_SENDER` |
| Routing Rule | `IFS External Reports Gateway Routing Rule - Asynchronous` |
| Routing Rule | `IFS External Reports Gateway Routing Rule - Synchronous` |
| Routing Address | `IFS External Reports Gateway Destination Address` |
| Message Queue | `EXTERNAL_REPORTING` (Ausführungsmodus **IN SEQUENCE**) |

📘 Bei selbstsigniertem/nicht-CA-Zertifikat am externen Endpunkt muss das Zertifikat auf der Routing-Address-Seite importiert werden.
🔍 Weil die Queue „IN SEQUENCE“ läuft, blockiert ein langsam antwortender Endpunkt vermutlich alle folgenden Druckaufträge. Endpunkt sollte schnell mit 2xx antworten und die Arbeit danach erledigen.

---

## 3. Trigger-Request (IFS → unser Endpunkt) 📘

`POST <Report Endpoint URL>`
Header: `Authorization: Bearer <API Key>` (Doku: `"Authorization": ["Bearer <API Key>"]`). Der externe Dienst **SOLL** den Key prüfen.

```json
{
  "traceId": "7059c3c1-0f25-4b31-a7b9-d14f5d5000e6",
  "reportKey": "ALARM_REP",
  "dataKey": 27037,
  "layoutName": "abc.irg",
  "printJobKey": 26047,
  "language": "en",
  "numberFormatting": "en-US"
}
```

| Feld | Bedeutung |
|---|---|
| traceId | Eindeutige ID des Druckauftrags; später `Token` (GetFullXml) bzw. `CorrelationId` (Upload) |
| reportKey | Operational-Report-ID (z. B. `CUSTOMER_ORDER_CONF_REP`) |
| dataKey | Result Key; später `ResultKey` beim Upload |
| layoutName | gewähltes `.irg`-Layout → bei uns Schlüssel für das Template |
| printJobKey | Print-Job-ID; später `PrintJobId` |
| language | Sprache des Druckauftrags |
| numberFormatting | Locale für Datum/Zahl (z. B. `en-US`, `de-DE`) |

Nicht dokumentiert: erwarteter Response-Body/Statuscode, Timeout, Retry-Verhalten. 🔍 Fehler werden im Execution Log (IRG-OUT) und in Application Messages sichtbar; ein 2xx dürfte genügen.

---

## 4. Report-XML holen (ab 26R1 dokumentiert) 📘

Basis: `{ifs_cloud_environment_url}/int/ifsapplications/projection/v1/ReportGatewayHandler.svc` (**`/int/`**, nicht `/main/`).

1. `POST …/GetFullXml`, Body `{ "PrintJobId": "39732", "Token": "<traceId>" }`
   → `200 { "@odata.context": ".../$metadata#Edm.String", "value": "C04F5988…" }` (`value` = ObjKey der virtuellen XML-Datei)
2. `GET …/XmlVirtualSet(Objkey='<ObjKey>')/FileData` → Body = komplettes Report-XML.

⚠️ 📘 Der **Token (traceId) gilt nur für einen einzigen GetFullXml-Aufruf.** Schlägt der Abruf fehl, muss der Druck neu ausgelöst werden (neue PrintJobId + Token). → Retries im Flow nur für Schritt 2, nie für Schritt 1.

**Versionen:** Die Seiten für 25R1 und 25R2 enthalten diesen Abschnitt **nicht** (nur Trigger + Upload). 26R1 und 26R2 sind identisch und enthalten ihn. 🔍 In 25R1/25R2 ist offen, wie das externe System an das XML kommt. Mögliche Wege: das Feature existiert dort undokumentiert, oder das XML kommt über die bekannten Connect-Drucker `SEND_FULL_XML_TO_CONNECT` / Report Rules (siehe 3rd-Party-Reporting-Seite). Vor Nutzung auf 25Rx live per `$metadata` von `ReportGatewayHandler.svc` prüfen.

**Inhalt des XML:** 💬 Laut IFS (Jan 2026) enthält das XML bei sauber gebautem Report dieselben Daten wie das Result Set. 🔍 Ob Custom Fields enthalten sind, ist für das Gateway nicht dokumentiert (die alte Crystal-Integration las das Result Set *ohne* Custom Fields). Empfehlung: mit einem echten Report prüfen; Custom Fields notfalls per zusätzlichem OData-Call aus Flow nachladen.

---

## 5. PDF hochladen 📘

Gleiche Basis-URL, gleiches Token. Muster = IFS „Large Parameters in Actions“ (Action-Parameter max. **64 KB**, deshalb Umweg über FndTempLobs).

1. `POST …/FndTempLobs`, `Content-Type: application/json`, Body `{"CreatedByModule":"ReportGatewayHandler"}`
   → Response-Header **`OData-EntityId`** (daraus `LobId` extrahieren) und **`ETag`**.
2. `PUT …/FndTempLobs(LobId='<LobId>')/BlobData`, `Content-Type: application/octet-stream`, `If-Match: <ETag>`, Body = PDF-Binärdaten (kein Base64).
3. `POST …/Upload`, `Content-Type: application/json`, **ohne If-Match**:
```json
{ "PrintJobId": 25335,
  "CorrelationId": "36525181-4adb-4ec8-866d-d90a9998c7e1",
  "ResultKey": 28379,
  "PdfTempLobId": "FE4AF981A0B944799708D36013B70DCE" }
```
(`CorrelationId` = traceId, `ResultKey` = dataKey, `PdfTempLobId` = LobId.) Danach Virenscan → FSS → Archiv/Druck im normalen IFS-Prozess.

---

## 6. Authentifizierung gegen IFS 📘

Client Credentials gegen IFS IAM (Keycloak):
```
POST https://<SYSTEM_URL>/auth/realms/<NAMESPACE>/protocol/openid-connect/token
grant_type=client_credentials
scope=openid microprofile-jwt
client_id=IFS_reporting_external
client_secret=<im IAM-Client generiert, regenerierbar>
```
Antwort u. a. `access_token`, `expires_in: 180` (Beispielwert, also kurzlebig), `token_type: Bearer`. Danach `Authorization: Bearer <access_token>`.

| Objekt | Wert |
|---|---|
| IAM Client | `IFS_reporting_external` |
| Service User | `IFSFNDTPIINT` („IFS FNDTPI Integration Service User“) |
| Permission Set | `IFS_FNDTPIINT` (IFS Managed), Projection `ReportGatewayHandler` |

💬 OasisPro: IFS rät, ausgelieferte IAM-Clients nicht zu verändern; Service-User haben keinen Manager und fallen bei Access Reviews leicht durch.

---

## 7. Execution Log, Fehler, Grenzen

📘 **External Reports Gateway Execution Log**: Log Id, Print Job Id, Request Type (**IRG-OUT** = POST an den externen Dienst inkl. Antwort, **IRG-IN** = Upload-Requests), Timestamp, Text. Aktion *Clear All*; Aufräumen nach Log Retention Period.

💬 Bekannte Fehler (Community-Thread 62419):
- `Upload` → HTTP 500 `PROJECTION_IMPL_EXCEPTION` „Error while pushing message to redis queue“ (ungelöst im Thread).
- `Upload` → HTTP 500 „Error while uploading file to IFS FSS“ → **Ursache: File Storage Service war nicht aktiviert**; laut Poster ist dieser Schritt in der Doku „versteckt“.
- 26R1: HTTP 400 mit `TraceId : …` und „Failed to execute automation. Error in step [Upload POST]“ sowie `ifs.fnd.connect.senders.ConnectSender$TemporaryFailureException` (ungelöst). Interessant: Das Beispiel zeigt, dass jemand den externen Dienst als Automation gebaut hat.

Weitere Grenzen:
- 📘 Action-Parameter max. 64 KB (darum FndTempLobs).
- 📘 Endpoint muss HTTPS sein; nicht-CA-Zertifikate importieren.
- 🔍 Kein dokumentierter Rückkanal für Fehler (z. B. „Report fehlgeschlagen“) außer, dass kein Upload erfolgt. Benutzer sehen den Status über IFS-Benachrichtigungen.

---

## 8. Abbildung auf Novacura Flow (Architektur „Flow als Proxy“) 🔍

Alles in diesem Abschnitt ist abgeleitet und **ungetestet**.

### 8.1 Ablauf
```
IFS Druck (.irg) ──POST JSON + Bearer API-Key──▶ Flow-Automation-Webhook (run.novacura.com/<envId>/<8hex>)
   Flow-Automation:
   1. API-Key prüfen (falls Flow das nicht selbst tut)
   2. Token holen (client_credentials, IFS_reporting_external)
   3. GetFullXml (einmalig!) → ObjKey → FileData (XML)
   4. Template anhand layoutName/reportKey wählen, XML → HTML (vom Report Designer erzeugtes Skript)
   5. HTML-to-PDF-Connector → PDF (binary)
   6. FndTempLobs POST → BlobData PUT → Upload POST
```

### 8.2 Offene Knackpunkte (zuerst testen)
1. **Header-Konflikt:** IFS sendet `Authorization: Bearer <API Key>`. Flow-Webhooks werden in unserem Wissen mit `x-api-key=<Access Key>` aufgerufen (siehe Flow-Kontext §9.3). Optionen:
   a) Prüfen, ob der Flow-Webhook auch `Authorization: Bearer <AccessKey>` akzeptiert und ob der Flow-Access-Key die IFS-Regel (32–64 Zeichen, nur `A-Za-z0-9-`) erfüllt.
   b) In der Routing Address „IFS External Reports Gateway Destination Address“ ein **AdditionalHeaders** `x-api-key=…` ergänzen (Feld existiert bei REST-Routing-Adressen, aber IFS sagt „nicht ändern nötig“; Risiko: wird bei Updates überschrieben).
   c) Webhook ohne Flow-Auth und den Bearer-Wert im Flow selbst prüfen (nur wenn Flow das erlaubt; Sicherheitsrisiko abwägen).
2. **Antwortzeit:** Queue `EXTERNAL_REPORTING` läuft IN SEQUENCE. Wenn der Flow-Webhook synchron bis zum Upload läuft, warten alle anderen Druckaufträge. Prüfen, ob die Flow-Automation sofort 2xx zurückgibt (asynchron) oder erst am Ende.
3. **Test Connection** sendet `GET`. Flow-Webhooks sind vermutlich POST → Test Endpoint URL ggf. leer lassen oder auf eine eigene GET-fähige Automation/Seite zeigen.
4. **Einmal-Token:** GetFullXml nie automatisch wiederholen; bei Fehler im Execution Log/Flow-Log klar melden („Druck neu auslösen“).
5. **25R1/25R2:** XML-Abruf nicht dokumentiert (siehe §4). IFS-Version des Kunden klären.
6. **FSS** muss beim Kunden aktiv sein.
7. **Client-Secret** von `IFS_reporting_external` gehört in den Flow-Connector/Flow-Umgebung, nie in die Extension.

### 8.3 FlowScript-Skizze (ungetestet, Syntax nach FlowScript-Quick-Guide)
```flowscript
// Eingabe: Webhook-Body als text
type Trigger = { traceId: text, reportKey: text, dataKey: number, layoutName: text,
                 printJobKey: number, language: text, numberFormatting: text };
type TokenResp = { access_token: text, expires_in: number };
type StrResp = { value: text };

let t = JSON.deserialize<Trigger>(body);
let base = ifsUrl & '/int/ifsapplications/projection/v1/ReportGatewayHandler.svc';

// 1) Token
let tokRes = HTTP.request(ifsUrl & '/auth/realms/' & ns & '/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials&scope=' & urlEncode('openid microprofile-jwt')
          & '&client_id=IFS_reporting_external&client_secret=' & urlEncode(secret)
});
let tok = JSON.deserialize<TokenResp>(tokRes.asText()).access_token;
let auth = { 'Authorization': 'Bearer ' & tok, 'Content-Type': 'application/json' };

// 2) XML (GetFullXml nur EINMAL aufrufen)
let objKey = JSON.deserialize<StrResp>(HTTP.request(base & '/GetFullXml', {
    method: 'POST', headers: auth,
    body: JSON.serialize({ PrintJobId: str(t.printJobKey), Token: t.traceId })
}).asText()).value;
let xml = HTTP.request(base & "/XmlVirtualSet(Objkey='" & objKey & "')/FileData",
                       { headers: { 'Authorization': 'Bearer ' & tok } }).asText();

// 3) xml -> html -> pdf (HTML-to-PDF-Connector, eigener Step) => pdf: binary

// 4) Upload
let lobRes = HTTP.request(base & '/FndTempLobs', { method: 'POST', headers: auth,
    body: '{"CreatedByModule":"ReportGatewayHandler"}' });
// LobId aus Header OData-EntityId, ETag aus Header ETag lesen (lobRes.headers)
// PUT base & "/FndTempLobs(LobId='" & lobId & "')/BlobData"
//     headers Authorization, Content-Type: application/octet-stream, If-Match: etag; body: pdf
// POST base & '/Upload' body { PrintJobId, CorrelationId: t.traceId, ResultKey: t.dataKey, PdfTempLobId: lobId }
```
Hinweise: `str()` ist im Guide nur im Beispiel genutzt (ggf. `format`); Namen wie `count`, `left` nicht als Variablen verwenden. Alternativ die Projection `ReportGatewayHandler` per Novacura Code-Gen als Modul erzeugen (siehe Flow-Kontext §2/§7) und den IFS-Connector die Auth übernehmen lassen; der Code-Gen-Pfad kennt allerdings nur `/main/`-Projections. Prüfen, ob `/int/` geht.

### 8.4 Folgerungen für den Report Designer (Extension)
- Template-Schlüssel = `reportKey` + `layoutName` (`.irg`). Die Extension kann das `.irg`-Layout in IFS anlegen (Report Definitions) und das passende Template/Skript für Flow erzeugen.
- Zum Designen braucht die Extension ein Beispiel-XML eines Reports. Weg: einmal mit dem `.irg`-Layout drucken und das XML im Hilfs-Flow speichern bzw. zurückgeben (wegen Einmal-Token nicht doppelt abrufen).
- `language`/`numberFormatting` an das Template weiterreichen (Datums-/Zahlenformat, Übersetzungen).

---

## 9. Zeitleiste Crystal → Gateway 💬

| Release | Status (IFS-Community, Martin Olsson / Deprecation Log, Techdocs) |
|---|---|
| 24R2 | Crystal deprecated, weiter unterstützt |
| 25R1 | Crystal nicht mehr verkauft, Integration funktioniert (Support bis ca. Anfang 2027); **External Reports Gateway erstmals dokumentiert** |
| 25R2 | Crystal zunächst entfernt, **ab 25R2 SU3 (19.02.2026) wieder da**; SSRS deprecated |
| 26R1 | Crystal noch vorhanden; Report-Studio-Layouts für Standard-Reports; **GetFullXml dokumentiert** |
| 26R2 | 📘 Crystal-Integration „scheduled to be deprecated again“ (Techdocs 25R2) → Entfernung laut IFS geplant |

Weitere Punkte: 💬 Delivery Continuity (25R2) nicht aktivierbar, solange CRYSTL installiert ist. 💬 Pro Report gibt es einen Schalter „Result Set erzeugen“, der bei 25R2 für alle abgeschaltet wurde.

## 10. Wettbewerb/Partnerlösungen 💬
- **Novacura**: Option 1 Flow Connect steuert weiter Crystal; Option 2 Flow-Dokumente aus Word/Excel-Vorlagen. Aussage: Flow dockt am „third-party application gateway“ an. Kein HTML-to-PDF erwähnt.
- **OasisPro CrystalWorks**: bestehende RPT-Dateien ohne Konvertierung weiter nutzen (vermutlich über das Gateway). OasisPro nennt 26R1 als Entfernungs-Release (widerspricht IFS).
- **oOTARY Armony Report**: eigener WYSIWYG-Designer mit ETL.
- **Kaizens Kai-REP**: Konvertierung Crystal → Report Studio/Report Designer (von IFS als Partner genannt).

---

## Quellen
- 📘 IFS Techdocs External Reports Gateway: [25R1](https://docs.ifs.com/techdocs/25r1/050_reporting/000_reporting/251_operational_reporting/001_report_design/010_operational_reports/400_external_reporting_gateway/) · [26R1](https://docs.ifs.com/techdocs/26r1/050_reporting/000_reporting/251_operational_reporting/001_report_design/010_operational_reports/400_external_reporting_gateway/) · [26R2](https://docs.ifs.com/techdocs/26r2/050_reporting/000_reporting/251_operational_reporting/001_report_design/010_operational_reports/400_external_reporting_gateway/) (25R1 = 25R2; 26R1 = 26R2, Textvergleich 2026-12-02)
- 📘 [Client Credential Flow (26R1)](https://docs.ifs.com/techdocs/26r1/030_administration/010_security/040_iam_settings/035_iam_clients/020_authenticate_external_integration/300_client_credential_flow/)
- 📘 [Large Parameters in Actions (26R1)](https://docs.ifs.com/techdocs/26r1/040_tailoring/300_extensibility/050_ifs_odata_performance_and_security_optimization/010_large_parameters/)
- 📘 [External Integrations / 3rd Party Reporting (25R2)](https://docs.ifs.com/techdocs/25r2/050_reporting/000_reporting/251_operational_reporting/001_report_design/010_operational_reports/220_3rd_party_reporting/)
- 💬 [Community: IFS External Report Gateway error in the last API](https://community.ifs.com/framework-experience-infrastructure-cloud-integration-dev-tools-50/ifs-external-report-gateway-error-in-the-last-api-62419)
- 💬 [Community: Removal of Crystal Reports in 25R1](https://community.ifs.com/framework-experience-infrastructure-cloud-integration-dev-tools-50/removal-of-crystal-reports-in-25r1-56012) (4 Seiten)
- 💬 [Community: Crystal Reports deprecated in 26R2](https://community.ifs.com/framework-experience-infrastructure-cloud-integration-dev-tools-50/crystal-reports-deprecated-in-26r2-68268)
- 💬 [Community: Migration from Crystal to Report Studio](https://community.ifs.com/products-manufacturing-products-engineering-40/migration-from-crystal-reports-to-ifs-report-studio-and-what-about-report-designer-reports-from-apps-9-63552)
- 💬 [Novacura: Crystal Reports is being removed – options](https://www.novacura.com/crystal-reports-is-being-removed-from-ifs-cloud-here-are-your-options/)
- 💬 [OasisPro CrystalWorks](https://oasispro.co.uk/ai/crystal-reports-ifs-cloud-26r1-crystalworks/) · [OasisPro IAM Clients](https://oasispro.co.uk/blog/ifs-cloud-iam-clients-service-accounts/)
- 💬 [oOTARY Armony Report](https://ootary.com/en/armony-report-solution-editions-crystal-reports-ifs-cloud/) · [Baker Tilly](https://www.bakertilly.com/insights/transitioning-from-crystal-reports-to-ifs-report-studio)
- Nicht gefunden: eigene Videos zum Gateway; separate ifsclouddocs-Seiten (Benutzerhilfe) zu „mandatory parameters“/„Test Connection“ waren per Suche nicht auffindbar, die Inhalte stehen aber in den Techdocs oben.
