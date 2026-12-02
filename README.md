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

## Entwicklung

`chrome://extensions` → Entwicklermodus → „Entpackte Erweiterung laden“ → diesen Ordner wählen. Icon klicken öffnet das Side Panel.

## Doku

- [docs/research/IFS-External-Reports-Gateway.md](docs/research/IFS-External-Reports-Gateway.md)
- [docs/research/IFS-Bestehende-Reports-als-Startpunkt.md](docs/research/IFS-Bestehende-Reports-als-Startpunkt.md)
- Referenz für Code und Konventionen: [Brasijoe/NovacuraBuddy](https://github.com/Brasijoe/NovacuraBuddy)
