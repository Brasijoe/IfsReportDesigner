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
3. Side Panel, Karte 1 „Umgebung“: Master-Passwort festlegen, IFS-Adresse eintragen, „Erkennen“ füllt den Realm, Client-ID und Secret eintragen. Gespeichert wird erst, wenn ein Token-Abruf klappt. Das Secret liegt nur verschlüsselt im Browser. Mehrere Umgebungen: „Neue Umgebung“, Wechsel über die Auswahl.
4. Karte 2: Report suchen, Layout wählen. Externe Layouts (Gateway) stehen oben, die Liste ist nach Typ gruppiert. Als Vorlage dient das .rdl-Layout des Reports.
5. „Designer öffnen“: der Designer startet sofort mit Beispieldaten aus dem Schema.
6. Im Designer „Mit echten Daten füllen“: Dialog mit den Parametern aus dem `$metadata` der Report-Projection (Pflichtfelder mit *), oder einen vorhandenen ResultKey laden. Gedruckt wird nur auf `NO_PRINTOUT`, und zwar mit dem .rdl-Layout, nie mit einem externen Layout. Das liefert das IFS-PDF und das volle XML mit Beschriftungen.
6b. Im Designer „Flow erstellen/updaten“: Design in Novacura Flow veröffentlichen (Modul RdReports), als neues externes Layout in IFS kopieren (sofort veröffentlicht, danach arbeitet der Designer am neuen Layout) oder ein veröffentlichtes Design aus Flow laden. Anmeldung und Package wählst du auf der Flow-Seite (Side Panel, Karte 3).
6c. Strg+C / Strg+X / Strg+V kopieren, ausschneiden und einfügen Elemente (auch zwischen Reports, Rechtsklick-Menü). Strg+Z macht rückgängig.
6d. Zusatzfelder (Tab „Felder“ → „+ Zusatzfeld“): Daten, die IFS im Report-XML nicht liefert. Name, Ebene (Kopf oder eine Liste, z. B. Auftragszeilen), Schlüssel der Ebene und Platzhalter festlegen; das Feld lässt sich wie jedes andere binden. In Flow liefert der Schritt „Zusatzfelder zuordnen“ (`RdReports.extraKeys`) je Zeile `{ field, key, value }`, z. B. `key = "ORDER_NO=1;LINE_NO=2"`; dort wird `value` zugeordnet und an `RdReports.renderWith(..., language, images, extra)` übergeben. Ohne Zuordnung erscheint der Platzhalter. `RdReports.render` bleibt unverändert.
6e. Übersetzungen fester Texte (Tab „Element“): Sprachcode per Suche wählen und Text eintragen. Im PDF gilt die Sprache des Reports (Gateway-Parameter `language`), in der Vorschau die Sprache unter „Vorschau-Optionen“.
6f. Datenquelle in IFS geändert: „Vorschau-Optionen → Datenquelle: Neu aus IFS laden“ liest Schema und Layout neu; das Design bleibt.
7. Der Designer-Tab zeigt das Layout als HTML neben dem IFS-PDF. Element anklicken zeigt XPath, Wert, Bedingung. Unter „Vorschau-Optionen“: IFS-Daten / + Beispielzeilen (leere Listen aus dem Schema füllen) / Nur Beispiel, Bedingungen anwenden oder Ausgeblendete zeigen, erste Seite / Folgeseite, Zahlenformat.

Grenzen der Vorschau: kein echter Seitenumbruch (Hilfslinie bei Seitenhöhe), Logos aus IFS „Report Logos/Images“, Bilder aus der Media Library nur als Platzhalter, IFS-Erweiterungsfunktionen nur `strCase`, `pageNumber`, `totalPages`.

## Schritt 2: Bearbeiten (Stand 0.5)

Der Designer arbeitet jetzt mit einem **eigenen Design-Modell als JSON** (`rd-design/1`, [docs/design-format.md](docs/design-format.md), Schema: [schema/rd-design-1.schema.json](schema/rd-design-1.schema.json)). Die .rdl bleibt unverändert die Quelle für den Import.

- **Daten als JSON:** Das IFS-XML wird anhand des .xsd in JSON umgewandelt (`data`, `labels`, `info`, `variables`); Listen werden Arrays. Diese Umwandlung macht später auch Flow.
- **Ausdrücke statt XPath:** `data.ORDER_NO`, `concat(labels.REPORT_TEXTS.TITLE, ' ', data.ORDER_NO)`, `count(data.ORDER_LINES) > 0`. Der Import setzt die XPath-Ausdrücke des Layouts automatisch um (CUSTOMER_ORDER_CONF_REP: 849 von 849).
- **Editor (ohne KI):** Element anklicken, Eigenschaften (Wert, Format, „Sichtbar wenn“, Position, Schrift) ändern, im Kopf/Fuß ziehen und Größe ändern, Text/Feld/Linie hinzufügen, löschen, Rückgängig/Wiederholen (Strg+Z/Y, Entf, Pfeiltasten). Tab „Felder“ bindet Datenfelder per Klick.
- **Felder ziehen (0.4):** Feld aus dem Tab „Felder“ ins Layout ziehen. Eine blaue Linie zeigt, wo es landet (oben/unten/links/rechts an einem Element, frei im Kopf/Fuß mit Ausrichtungslinien, vor/nach einem Element im Inhalt, in eine Tabellenzelle – dort mit dem Pfad der Zeile, also je Zeile wiederholt).
- **Automatisch anordnen / Ausrichtungslinien (0.4):** Schalter in der Werkzeugleiste. Beim Einfügen rücken Elemente darunter bzw. rechts daneben nach (Kopf/Fuß wächst bei Bedarf); orange markiert, was sich verschiebt. Alles mit Strg+Z rückgängig.
- **Format übertragen (0.4):** Rechtsklick auf ein Element → „Format kopieren“ (oder Knopf 🖌). Danach übernimmt jedes angeklickte Element und jedes neu hineingezogene Feld Schrift, Ausrichtung, Rahmen, Zahlenformat und Größe. Esc beendet.
- **Wert-Assistent (0.4):** „Wenn … dann“ (mehrere Varianten mit Bedingungen wie „ist leer“, „ist gleich“, „größer als“; die erste zutreffende wird gedruckt) und „Zusammensetzen“ (Felder und Texte mit Trennzeichen, leere Teile fallen weg). Wird im Design als `rule` gespeichert und in einen Ausdruck übersetzt.
- **Ohne Technik (0.5):** Feldliste in Klartext (Namen aus den IFS-Beschriftungen, sonst aus dem Feldnamen) mit Beispielwert, gruppiert nach Kopfdaten und Listen. Werte und Bedingungen werden über Feldauswahl und „Wenn … dann“ gesetzt; Ausdrücke und technische Namen nur im **Profi-Modus**.
- **Direkt auf der Seite (0.5):** Doppelklick tippt festen Text (Enter übernimmt, Esc verwirft) bzw. tauscht bei Feldern das Feld. Mini-Leiste am gewählten Element: fett, kursiv, Schriftgröße, Ausrichtung, Wert, Sichtbarkeit, Format kopieren, löschen.
- **Bausteine (0.5):** Strg+Klick wählt mehrere Felder, die zusammen gezogen werden (z. B. Adresse, Kopfdaten), wahlweise mit Beschriftung daneben. Die Überschrift einer Liste ins Layout ziehen legt eine Tabelle an: Kopfzeile mit Beschriftungen, eine Zeile je Eintrag, Summenzeile für Beträge. Datum und Beträge bekommen automatisch ein Format.
- **Speichern:** automatische Arbeitskopie; benannte Designs lokal; Export/Import als JSON-Datei; Prüfung gegen das JSON-Schema.
- **Connector-HTML:** Aus Design + Daten entsteht das HTML für den Flow-Connector (`FileSystem.convertHtmlToPdf`): HTML 4.01 mit Tabellen-Layout, CSS 2 getrennt (`options.css`), Bilder als data:-URL, plus der passende FlowScript-Aufruf (Seitenformat, Ränder). „Connector-HTML“ über der Vorschau zeigt genau dieses HTML, eine CSS-2-Prüfung meldet Verstöße.
- „Original .rdl“ zeigt zum Vergleich das Layout direkt aus der .rdl (XPath-Inspektor).

Noch offen: Kopf/Fuß nur auf Seite 1 bzw. am Ende (der Connector kennt keine Kopf-/Fußzeilen), FlowScript-Modul pro Report (XML→JSON + HTML-Aufbau zur Laufzeit), KI-Hilfe auf demselben JSON.

## Aufbau

| Datei | Zweck |
|---|---|
| `src/lib/crypto.js`, `store.js` | Master-Passwort, verschlüsseltes Secret, Token-Cache (Muster NovacuraBuddy) |
| `src/lib/ifs-auth.js`, `ifs-client.js` | Token (Client Credentials), Realm-Erkennung, REST-Client |
| `src/lib/ifs-api.js`, `odata-metadata.js` | alle IFS-Aufrufe, Parameter aus `$metadata` ([docs/ifs-endpoints.md](docs/ifs-endpoints.md)) |
| `src/lib/xml-utils.js` | XML vereinheitlichen (_REQUEST-Hülle, Namespace), XPath 1.0 + IFS-Erweiterungen |
| `src/lib/xsd-sample.js` | Beispieldaten aus dem Schema, leere Listen füllen, fehlende Beschriftungen |
| `src/lib/rdl-render.js`, `format.js` | generischer Renderer .rdl → HTML, Zahlen-/Datumsformate |
| `src/lib/data-json.js` | IFS-XML → Daten-JSON (Form aus dem .xsd) |
| `src/lib/expr.js` | Ausdruckssprache der Designs (Pfade, Bedingungen, Funktionen), ohne eval |
| `src/lib/xpath-convert.js`, `rdl-import.js` | XPath → Ausdruck, .rdl → Design-JSON |
| `src/lib/design-schema.js`, `design-render.js` | JSON-Schema + Prüfung, Renderer Design → HTML |
| `src/lib/html-export.js` | Connector-HTML (CSS 2, Tabellen-Layout), FlowScript-Aufruf |
| `src/lib/arrange.js`, `snap.js` | Einfügen mit automatischem Anordnen, Ausrichtungslinien |
| `src/lib/field-names.js` | Feldnamen in Klartext, Gruppen, Format raten |
| `src/lib/value-rules.js` | Wert-Assistent: Regeln/Zusammensetzen → Ausdruck |
| `src/lib/design-store.js` | Designs und Arbeitskopie lokal speichern |
| `src/sidepanel/`, `src/designer/`, `src/ui/` | Oberfläche |

## Entwicklung und Tests

`npm test` (Playwright-Chromium muss vorhanden sein). Details: [tests/README.md](tests/README.md).

## Doku

- [docs/research/IFS-External-Reports-Gateway.md](docs/research/IFS-External-Reports-Gateway.md)
- [docs/research/IFS-Bestehende-Reports-als-Startpunkt.md](docs/research/IFS-Bestehende-Reports-als-Startpunkt.md)
- IFS-Aufrufe: [docs/ifs-endpoints.md](docs/ifs-endpoints.md)
- Design-Format und Ausdrücke: [docs/design-format.md](docs/design-format.md)
- Referenz für Code und Konventionen: [Brasijoe/NovacuraBuddy](https://github.com/Brasijoe/NovacuraBuddy)
