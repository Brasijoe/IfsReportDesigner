# Phase 1: Bestehende IFS-Reports als Startpunkt für den Designer

**Stand:** 2026-12-02 · Ergänzung zu [IFS-External-Reports-Gateway.md](IFS-External-Reports-Gateway.md)
**Legende:** 📘 offiziell dokumentiert (IFS Techdocs 26R1) · 💬 Community · 🔍 eigene Ableitung, nicht verifiziert

---

## Kurzfassung

| Frage | Antwort |
|---|---|
| Datenformat (Schema) | 📘 Jeder Report hat ein **XML-Schema (.xsd)** in der Datenbank. Export über **Report Definitions → Export Schema** (UI). 🔍 Eine REST-Projection dafür ist **nicht dokumentiert**. |
| Echte Beispieldaten | 📘 **Report Archive → „Save XML Data“** (und „Save JSON Data“ für Report-Studio-Reports) liefert das XML eines bereits gedruckten Reports. Weitere Wege: Gateway `GetFullXml` (26R1) oder Logical Printer `SEND_FULL_XML_TO_CONNECT`. REST-Pfad für „Save XML Data“ nicht dokumentiert. |
| Bestehendes Layout | 📘 Layouts (.rdl, .rep, .rpl, .xsl) liegen in der Datenbank. Export/Import über das Kontextmenü am Layout in **Report Definitions** (UI). 🔍 Kein REST-Endpunkt dokumentiert. |
| Format .rdl | 📘 Proprietäres IFS-XML (nicht Microsoft-RDL). Wird zur Laufzeit zu **XSLT 1.0 → XSL-FO → PDF** (Apache FOP). 🔍 Lässt sich grundsätzlich auf HTML abbilden (siehe §3). |
| Beispiel-PDF per REST | 💬 Ja: `ReportArchive.svc/ArchiveDocumentSet(ResultKey=…,Id='…')/Pdf` (Stream). `PdfArchiveSet` liefert Base64, bricht aber ab ca. 64 KB mit `ODP_PAYLOAD_TOO_LARGE_ERROR` ab. Rechte: nur eigene/verteilte Reports, außer mit Admin-Rechten. |

**Wichtigster nächster Schritt:** Die fehlenden REST-Pfade lassen sich in 10 Minuten im IFS-Web-Client mitschneiden: in *Report Definitions* „Export Schema“ und „Export Layout“, im *Report Archive* „Save XML Data“ und „Show Document“ klicken und die Requests mit „Copy as fetch“ oder HAR sichern. Danach sind sie keine Vermutung mehr.

---

## 1. Datenformat eines bestehenden Reports

📘 **Report Definition (RDF)** = PL/SQL, das die Daten sammelt. Sie speichert sie als **XML** und/oder als **Result Set** (Tabelle `<REPORT>_RPT`/View `<REPORT>_REP`). Pro Report einstellbar (Report Definitions, „Create Xml“ / „Create Result Set“). Report-Designer- und Gateway-Layouts brauchen XML.
📘 **XML-Schema (.xsd):** „each Report Definition will have an XML schema“, gespeichert in der DB, Ein-/Export per Button in Report Definitions, Massenimport per Ordner.
📘 Aufbau des XML: Root = Report-ID (View-Name, z. B. `MODULE_REP`), verschachtelte Elemente pro Master/Detail-Block (`MODULES/MODULE/...`), Elementnamen in GROSSBUCHSTABEN, Namespace `tns:`. Zusätzlich Header-Bereiche, z. B. `<REPORT_ID>_ARCHIVE_VARIABLES/VARIABLE{NAME,VALUE}` (z. B. `companyName`, `rhSysLogo`) und Übersetzungen (`…_translations`). XPath-Beispiel aus der Doku: `/tns:<report_id>_REQUEST/tns:<report_id>_ARCHIVE_VARIABLES/tns:VARIABLE[tns:NAME='rhSysLogo']/tns:VALUE`.
📘 **Custom Fields** landen im XML, wenn der Report dafür aktiviert ist (Report Definitions „Enable Custom Fields“ + RDF-Code `Xml_Record_Writer_SYS.Add_Custom_Fields`) und das Feld „Enabled for Reports“ hat. Die meisten Standard-Reports sind aktiviert.
📘 „Full XML“ (`SEND_FULL_XML_TO_CONNECT`) = Daten **plus Übersetzungen und Framework-Daten**; „XML“ (`SEND_XML_TO_CONNECT`) = nur RDF-Daten. Das Gateway liefert per `GetFullXml` die volle Variante.

### Wege an Beispieldaten
1. 📘 **Report Archive → Save XML Data** (UI). Pro Druck/Vorschau gibt es ein XML; bei mehreren PDFs über *Report Archive Documents*.
2. 📘 **Gateway** (26R1+): einmal mit `.irg`-Layout drucken, Hilfs-Flow holt `GetFullXml` und speichert das XML (Einmal-Token!).
3. 📘 **Logical Printer** `SEND_FULL_XML_TO_CONNECT` → IFS Connect → z. B. an einen Flow-Webhook. Geht auch ohne Gateway und vor 26R1.
4. 📘 **Schema-Export** (.xsd) für die vollständige Struktur inkl. leerer Felder; 🔍 daraus kann der Designer ein Dummy-XML erzeugen.
5. 💬 View `XML_REPORT_DATA` (DB) enthält die XML-Daten gedruckter Reports. Nur per SQL, z. B. über einen Quick Report → `QuickReport<id>`-Projection → Flow. 🔍 CLOB-Größe und Rechte prüfen.

🔍 Empfehlung: Schema (.xsd) **und** ein echtes XML pro Report. Das Schema liefert alle Felder, das XML liefert realistische Werte für die Vorschau.

---

## 2. Bestehendes Layout holen

📘 Layouttypen pro Report: Report Designer **.rdl**, Report Studio **.rep**, Report Plug-in **.rpl** (auch SSRS), StreamServe **.xsl**, Crystal (Plug-in), Gateway **.irg**. Alle in der Datenbank, verwaltet in **Report Definitions** (Detailseite → Layoutzeile → Kontextmenü Import/Export). Core-Layouts im REP-Format sind gegen Import/Delete gesperrt. Option „Prevent Overwrite“ schützt eigene Layouts bei Updates.
📘 Der IFS Report Designer (Desktop) kann sich mit IFS verbinden („Connect to IFS“, eigener IAM-Client nötig) und dann Schemas aus der DB wählen, Beispieldaten aus der DB für die Vorschau nehmen und Layouts direkt deployen. 🔍 Es gibt also serverseitige APIs dafür; sie sind aber nicht öffentlich dokumentiert.
💬 Community: keine REST-Projection für Layout-Download genannt; PL/SQL-APIs `Report_Layout_Definition_API`, `Report_SYS.Define_Report_Layout_`.
🔍 Vermutlich hängt die Seite *Report Definitions* an einer Projection wie `ReportDefinitionHandling` o. ä. mit einem Stream-Attribut für Layout/Schema. **Name, Entity und Rechte unbekannt → mitschneiden** (siehe Kurzfassung).

Rechte: 📘 Report Designer online braucht FND_ENDUSER + FND_DEVELOPER, Report Studio braucht FND_DESIGNER_REPORT. Für einen Service-User (Hilfs-Flow) gibt es keine Angabe; 🔍 voraussichtlich Grant auf die mitgeschnittene Projection.

---

## 3. Format .rdl und Überführung nach HTML

📘 Inhalt einer .rdl (laut Doku-Konzepten, nicht laut Dateispezifikation):
- **Seiten:** `first`, `rest` (repeat), `last`; jede mit `header`, `footer`, `flow`. Papierformat (auch „dynamic“), Ränder, Option „No flow on first page“, Seitennummer-Neustart pro Gruppe, statische Seiten mit PDF/Bild-Hintergrund, Wasserzeichen.
- **Tabellen** sind an einen XML-Knoten gebunden = „for each“. Sie haben Header/Footer (einmal) und Flow-Zeilen (pro Element), können verschachtelt sein und sortieren (lexikalisch/numerisch, auf-/absteigend). Gruppierung kann **nicht** umgebaut werden, nur ignoriert.
- **Blocks** (Block Container) in statischen Bereichen, Felder (XPath), statische Strings, Bilder (statisch/dynamisch), Barcodes inkl. 2D, Charts.
- **Bedingungen** (Sichtbarkeit und Eigenschaften), **Funktionen** (String, Mathe, Datum, sum/count, XPath-Operatoren wie `div`, `mod`), Zahl/Datum-Formatierung nach Locale (Java-Formate short/medium/long/full), Edit History in der Datei, RTL-Spiegelung.
- 📘 Laufzeit: RDL-Objekte → XSLT 1.0 → auf XML angewendet → XSL-FO → PDF (FOP).

🔍 **Abbildung auf HTML-to-PDF:**

| RDL | HTML/CSS |
|---|---|
| Tabelle an XML-Knoten | Schleife im Template (`{{#each}}` o. ä.) + `<table>` |
| Table Header/Footer | `<thead>`/`<tfoot>` (wiederholt sich je nach PDF-Engine auf jeder Seite) |
| first/rest/last-Seiten, Header/Footer | CSS Paged Media `@page :first`, `position: running()` oder Engine-spezifische Header/Footer |
| Bedingungen | `{{#if}}` bzw. CSS-Klassen |
| Funktionen | Hilfsfunktionen im Template/Skript |
| Barcodes/2D | JS-Bibliothek oder Bild-Service |
| Locale-Formatierung | `Intl.NumberFormat`/`DateTimeFormat` mit `numberFormatting` aus dem Trigger |

Die Struktur (Bindung an XML-Pfade) lässt sich gut übertragen, absolute Positionen (Blocks im Header) brauchen `position:absolute` in cm/mm. Exakte Pixeltreue ist nicht realistisch, als **Startpunkt für die KI** reicht es aber. Voraussetzung: eine echte .rdl-Datei ansehen (Elementnamen sind nirgends öffentlich beschrieben).
Alternativen: **.rep** (Report Studio) ist JSON-basiert und vermutlich leichter zu parsen. **Crystal .rpt** ist binär und für uns praktisch nicht lesbar; dort besser das **PDF als visuelle Vorlage** nehmen.

---

## 4. Beispiel-PDF aus dem Archiv per REST 💬

- `GET …/ReportArchive.svc/ArchiveDocumentSet(ResultKey=<n>,Id='<guid>')/Pdf` → PDF als Binär-Stream. Ein Poster nutzte `/b2b/ifsapplications/projection/v1/`; ein anderer fand `/int/` nicht und nutzte `/main/`.
- `ReportArchive.svc/PdfArchiveSet` liefert das PDF Base64-kodiert im Feld `Pdf`, aber Antworten über ca. **64 KB** scheitern mit `ODP_PAYLOAD_TOO_LARGE_ERROR`. Darum immer den `/Pdf`-Stream nehmen.
- Schlüssel: `ResultKey` + `Id` (GUID); DB-View `PDF_ARCHIVE` (result_key, id, layout_name, notes).
- Rechte: Nutzer sieht nur selbst bestellte oder an ihn verteilte Reports; ein Service-User braucht laut Community das System-Privileg ADMINISTRATOR. Ein IFS-Mitarbeiter schreibt (Mär 2026), dass mit einem anderen IAM-Client als `IFS_print_agent` (z. B. `IFS_boomi`) keine Daten kommen. ⚠️ Nicht offiziell bestätigt.
- 🔍 Für den Designer: Das PDF als Bild an die KI geben (z. B. Seite 1 rendern). Das ist der realistischste Weg, „so soll es aussehen“ für .rdl **und** Crystal zu vermitteln.

---

## 5. Folgerungen für den Workflow (Phase 1): Extension spricht direkt mit IFS

Entscheidung Johannes (2026-12-02): In der Design-Phase spricht die Extension **direkt mit IFS** über einen eigenen IAM-Client. Flow kommt erst zur Laufzeit (Gateway-Empfänger, HTML-to-PDF) ins Spiel.

### 5.1 Anmeldung 🔍 (Flows 📘 in IFS-Techdocs „Authenticate an External Integration“)
- **Projektentscheidung:** eigener IAM-Client mit Client Credentials, Secret verschlüsselt per Master-Passwort (wie in Novacura Buddy). Dann handelt ein **Service-User**. Achtung beim Archiv: Ein Service-User sieht laut Community nur eigene oder an ihn verteilte Einträge; für fremde Druckaufträge bräuchte er ADMINISTRATOR-Rechte. Das wäre zu weit, daher vorher testen.
- Option, falls das Archiv-Thema hakt: zusätzlich **Authorization Code + PKCE** (Nutzer meldet sich mit eigenem IFS-Konto an, kein Secret im Browser, Redirect-URI `https://<extension-id>.chromiumapp.org/` via `chrome.identity.launchWebAuthFlow`). Dann sieht die Extension genau die Reports, die der Nutzer selbst gedruckt hat.
- Token-Endpoint: `https://<SYSTEM_URL>/auth/realms/<NAMESPACE>/protocol/openid-connect/token`, Scope `openid microprofile-jwt` 📘.
- API-Pfad: Ein direkter Client mit Nutzer-Token nutzt `/main/ifsapplications/projection/v1/…`. `/int/` ist für Integrationen (Gateway). 🔍 Community: `/int/` war nicht immer erreichbar, `/main/` ging.

### 5.2 Benötigte Projections und Rechte
| Zweck | Projection / Endpunkt | Status |
|---|---|---|
| Reports + Layouts auflisten, Schema/Layout exportieren, `.irg`-Layout registrieren | Projection hinter der Seite *Report Definitions* | 🔍 Name unbekannt |
| Beispiel-XML eines gedruckten Reports | Projection hinter *Report Archive* („Save XML Data“), vermutlich `ReportArchive` | 🔍 Pfad unbekannt |
| Beispiel-PDF | `ReportArchive.svc/ArchiveDocumentSet(ResultKey=…,Id='…')/Pdf` | 💬 Community |
| Projection-Namen finden | `ProjectionExplorer.svc/ProjExplorerQuerySet?$filter=contains(tolower(ProjectionName),'report')` | ✅ aus Novacura Buddy bekannt |
| Rechte prüfen | `PermissionSetHandling.svc/UsersGrantedProjection` | ✅ aus Novacura Buddy bekannt |

Rechte: 🔍 Nutzer braucht Grants auf die Projections von Report Definitions und Report Archive. 📘 FND_DEVELOPER ist für Report-Designer-Online-Modus und Custom Fields genannt, FND_DESIGNER_REPORT für Report Studio. 🔍 Sinnvoll: ein eigenes Permission Set `RD_REPORT_DESIGNER` mit genau diesen Projections (Grant wie bei Quick Reports mit `GrantProjections`, abschließendes `^`).

**So schließen wir die Lücken (10 Minuten):** Im IFS-Web-Client Report Definitions öffnen, „Export Schema“ und „Export Layout“ klicken. Dann Report Archive öffnen, „Save XML Data“ und „Show Document“ klicken. Requests per DevTools „Copy as fetch“/HAR sichern (oder per Claude in Chrome mitschneiden). Damit sind Projection, Entity, Stream-Attribut und Keys bestätigt.

### 5.3 Ablauf in der Extension
1. **Report wählen:** Liste der Report Definitions + vorhandene Layouts; Filter auf Reports mit XML-Erzeugung.
2. **Startpaket je Report holen** (direkt aus IFS): Schema (.xsd), letztes XML aus dem Archiv, vorhandenes Layout (.rdl/.rep), Beispiel-PDF.
3. **KI-Startpunkt:** .rdl → HTML-Rohgerüst (deterministischer Konverter), PDF als visuelle Referenz, XML für die Vorschau.
4. **Ergebnis:** HTML-Template + Flow-Skript für den Laufzeit-Flow; `.irg`-Layout in Report Definitions registrieren.

### 5.4 Wiedererkennung auf anderen Browsern
Der Zustand darf nicht nur im Browser liegen:
- **Templates und Mappings zentral ablegen**, nicht in `chrome.storage`. Projektentscheidung: bevorzugt in Flow (dort braucht sie der Laufzeit-Flow ohnehin). Alternative: Custom LU in IFS (z. B. `NcReportTemplate`: reportKey, layoutName, Version, HTML, Skript; Anlage-Sequenz aus Novacura Buddy bekannt).
- **Laufzeit-Flows** (Gateway-Empfänger) wiedererkennbar machen: eigenes Package + maschinenlesbarer Marker in der Beschreibung, z. B. `[rd role=gateway v=1]` (gleiches Muster wie `[nb-link …]` in Novacura Buddy), oder Flow-Tags. Am besten **ein** Empfänger-Flow für alle Reports, der das Template per `reportKey`/`layoutName` auswählt.
- Verbindungsdaten (IFS-URL, Client-ID, verschlüsseltes Secret) sind pro Browser einmal einzutragen oder per verschlüsselter Export/Import-Datei zu übertragen.

---

## Quellen
- 📘 [Report Definitions (26R1)](https://docs.ifs.com/techdocs/26r1/050_reporting/000_reporting/251_operational_reporting/011_setup/010_report_definitions/)
- 📘 [Report Archive](https://docs.ifs.com/techdocs/26r1/050_reporting/000_reporting/251_operational_reporting/021_report_output/050_report_archive/) · [PDF Archive](https://docs.ifs.com/techdocs/26r1/050_reporting/000_reporting/251_operational_reporting/021_report_output/060_pdf_archive/) · [Print Jobs](https://docs.ifs.com/techdocs/26r1/050_reporting/000_reporting/251_operational_reporting/021_report_output/040_print_jobs/)
- 📘 [Custom Fields in Reports](https://docs.ifs.com/techdocs/26r1/050_reporting/000_reporting/251_operational_reporting/011_setup/130_custom_fields_in_reports/)
- 📘 [IFS Report Designer](https://docs.ifs.com/techdocs/26r1/050_reporting/000_reporting/251_operational_reporting/001_report_design/010_operational_reports/300_report_designer/) · [Report Studio](https://docs.ifs.com/techdocs/26r1/050_reporting/000_reporting/251_operational_reporting/001_report_design/010_operational_reports/301_report_studio/)
- 📘 [Report Designer Development](https://docs.ifs.com/techdocs/26r1/060_development/025_operational_reporting/050_layout_design/) · [Tool Overview](https://docs.ifs.com/techdocs/26r1/060_development/025_operational_reporting/050_layout_design/020_layout_design/010_tool%20_overview/) · [Deployment & Configuration](https://docs.ifs.com/techdocs/26r1/060_development/025_operational_reporting/050_layout_design/030_configuration/) · [Data Assembly](https://docs.ifs.com/techdocs/26r1/060_development/025_operational_reporting/048_data_assembly/)
- 💬 [Report Archive API for PDF invoices](https://community.ifs.com/framework-experience-infrastructure-cloud-integration-dev-tools-50/report-archive-api-for-displaying-pdf-invoices-in-external-application-42326) · [ODP_PAYLOAD_TOO_LARGE bei PdfArchiveSet](https://community.ifs.com/framework-experience-infrastructure-cloud-integration-dev-tools-50/encountered-the-error-odp-payload-too-large-error-when-calling-reportarchive-pdfarchiveset-via-postman-66497) · [How to get the PDF from an IFS report](https://community.ifs.com/framework-experience-infrastructure-cloud-integration-dev-tools-50/how-to-get-the-pdf-from-an-ifs-generated-report-11345) · [A report layout failed to import](https://community.ifs.com/framework-experience-infrastructure-cloud-integration-dev-tools-50/a-report-layout-failed-to-import-16302) · [Layout definition entry](https://community.ifs.com/framework-experience-infrastructure-cloud-integration-dev-tools-50/how-to-create-layout-definition-entry-when-deploying-new-reports-30352) · [Generate report via API](https://community.ifs.com/framework-experience-infrastructure-cloud-integration-dev-tools-50/how-to-generate-a-report-using-api-40102) · [PDF_REPORT_CREATED event](https://community.ifs.com/framework-experience-infrastructure-cloud-integration-dev-tools-50/event-action-pdf-report-created-and-parameters-67766)
