# IFS Report Designer

Inoffizielles Add-on: Browser-Extension (Chrome/Edge, Manifest V3, Side Panel), mit der man Reports aus **IFS Cloud** für das **External Reports Gateway** (ab 25R1) gestaltet. Ersatz für die native Crystal-Integration, die mit 26R2 entfällt. Zur Laufzeit rendert **Novacura Flow** die Reports (HTML-to-PDF-Connector). Kein eigenes Hosting, frei verteilbar.

**Zielversion: IFS Cloud 26R1 oder neuer.** Ab 26R1 ist `ReportGatewayHandler.svc/GetFullXml` dokumentiert; ältere Versionen werden nicht unterstützt.

## Architektur (entschieden 2026-12-02)

- **Design-Phase:** Die Extension spricht direkt mit IFS Cloud (eigener IAM-Client, Client Credentials; Secret wird per Master-Passwort verschlüsselt gespeichert, wie in NovacuraBuddy).
- **Laufzeit:** IFS pusht `{traceId, reportKey, dataKey, layoutName, printJobKey, language, numberFormatting}` an einen Flow-Webhook. Der Flow holt per `ReportGatewayHandler` das XML, rendert HTML zu PDF und lädt das PDF zurück. Die Extension erzeugt diese Flows (eigenes Package, Marker in der Beschreibung). Designs (Template + Mapping) liegen bevorzugt in Flow.
- KI-gestützt, eigene KI anbindbar.

## Prototyp Schritt 1: Bestehendes sichtbar machen

1. Mit IFS Cloud verbinden.
2. Report auswählen, dann ein vorhandenes Layout (.rdl).
3. Report-Parameter (Keys) erscheinen als Eingabefelder.
4. Keys eingeben: Report-Daten (XML) holen und das Layout als HTML mit diesen Daten anzeigen, daneben das Original-PDF.

Noch kein Bearbeiten, keine KI, kein Flow.

Grundregeln:
- **Generisch:** Der Designer funktioniert für jeden Report. Keine report-spezifische Logik im Code; Keys, Schema und Layout werden aus IFS gelesen.
- **Drucken immer auf `NO_PRINTOUT`:** Testdrucke der Extension erzeugen nur einen Archiv-Eintrag (XML/PDF) und gehen nie an einen echten Drucker.

ToDo-Liste zum Abhaken: [Report Designer Prototyp – ToDo](https://claude.ai/artifact/EnjxpjUwSo7kTRd5MdVArA)

## Prototyp benutzen (Stand 0.2)

1. `chrome://extensions` → Entwicklermodus → „Entpackte Erweiterung laden“ → diesen Ordner wählen. Icon klicken öffnet das Side Panel.
2. **IAM-Client in IFS anlegen** (einmalig, Admin): IAM Client mit Client Credentials (Service-Account) und einem Service-Benutzer, dessen Permission Sets diese Projections erlauben: `ReportDefinitionsHandling`, `ReportArchive`, `PrintDialog`, `ReportImagesHandling` und die Report-Projections, die du ansehen willst (z. B. `CustomerOrderConfRep`), plus das Recht, die Reports zu bestellen.
3. Side Panel, Karte 1: Master-Passwort festlegen, IFS-Adresse eintragen, „Erkennen“ füllt den Realm, Client-ID und Secret eintragen. Gespeichert wird erst, wenn ein Token-Abruf klappt. Das Secret liegt nur verschlüsselt im Browser.
4. Karte 2: Report suchen, Layout wählen (.rdl wird vorgewählt).
5. Karte 3: Die Parameter des Reports erscheinen als Felder (aus dem `$metadata` der Report-Projection).
6. Karte 4: „Report bestellen“ (oder einen vorhandenen ResultKey laden, oder „Nur Beispieldaten“). Mit dem Haken „IFS-PDF“ wird auf `NO_PRINTOUT` gedruckt: das liefert das IFS-PDF und das volle XML mit Beschriftungen.
7. Der Designer-Tab zeigt das Layout als HTML neben dem IFS-PDF. Element anklicken zeigt XPath, Wert, Bedingung. Umschalter: IFS-Daten / + Beispielzeilen (leere Listen aus dem Schema füllen) / Nur Beispiel, Bedingungen anwenden oder Ausgeblendete zeigen, erste Seite / Folgeseite, Zahlenformat.

Grenzen der Vorschau: kein echter Seitenumbruch (Hilfslinie bei Seitenhöhe), Logos aus IFS „Report Logos/Images“, Bilder aus der Media Library nur als Platzhalter, IFS-Erweiterungsfunktionen nur `strCase`, `pageNumber`, `totalPages`.

## Aufbau

| Datei | Zweck |
|---|---|
| `src/lib/crypto.js`, `store.js` | Master-Passwort, verschlüsseltes Secret, Token-Cache (Muster NovacuraBuddy) |
| `src/lib/ifs-auth.js`, `ifs-client.js` | Token (Client Credentials), Realm-Erkennung, REST-Client |
| `src/lib/ifs-api.js`, `odata-metadata.js` | alle IFS-Aufrufe, Parameter aus `$metadata` ([docs/ifs-endpoints.md](docs/ifs-endpoints.md)) |
| `src/lib/xml-utils.js` | XML vereinheitlichen (_REQUEST-Hülle, Namespace), XPath 1.0 + IFS-Erweiterungen |
| `src/lib/xsd-sample.js` | Beispieldaten aus dem Schema, leere Listen füllen, fehlende Beschriftungen |
| `src/lib/rdl-render.js`, `format.js` | generischer Renderer .rdl → HTML, Zahlen-/Datumsformate |
| `src/sidepanel/`, `src/designer/`, `src/ui/` | Oberfläche |

## Entwicklung und Tests

`npm test` (Playwright-Chromium muss vorhanden sein). Details: [tests/README.md](tests/README.md).

## Doku

- [docs/research/IFS-External-Reports-Gateway.md](docs/research/IFS-External-Reports-Gateway.md)
- [docs/research/IFS-Bestehende-Reports-als-Startpunkt.md](docs/research/IFS-Bestehende-Reports-als-Startpunkt.md)
- IFS-Aufrufe: [docs/ifs-endpoints.md](docs/ifs-endpoints.md)
- Referenz für Code und Konventionen: [Brasijoe/NovacuraBuddy](https://github.com/Brasijoe/NovacuraBuddy)
