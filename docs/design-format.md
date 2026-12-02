# Design-Format `rd-design/1`

Ein Design beschreibt einen Report vollständig als JSON: Seite, Bereiche, Elemente, Datenbindungen. Es ist die gemeinsame Schnittstelle für den Editor, den .rdl-Import, eine spätere KI-Hilfe und die Ausgabe für Novacura Flow. Das JSON-Schema liegt in [`schema/rd-design-1.schema.json`](../schema/rd-design-1.schema.json) (Quelle: `src/lib/design-schema.js`).

## Aufbau

```json
{
  "format": "rd-design/1",
  "report": { "id": "CUSTOMER_ORDER_CONF_REP", "title": "Portrait" },
  "source": { "layout": "CustomerOrderConfRep.rdl", "importedAt": "…" },
  "page": { "width": "21cm", "height": "27.94cm", "margin": { "top": "1cm", "left": "1.5cm" }, "fontFamily": "Arial", "fontSize": "12pt" },
  "pages": { "first": ["first-page-head", "page-body", "footer"], "repeating": ["page-head", "page-body", "footer"] },
  "areas": { "first-page-head": { "height": "13cm", "elements": [ … ] } },
  "body": { "elements": [ … ] }
}
```

- `areas`: Kopf-/Fußbereiche, Elemente darin **absolut** positioniert (`box.left/top/width/height`).
- `body`: Fließbereich; Elemente untereinander, `box.left` = Einzug.
- `pages`: pro Seitentyp die Reihenfolge der Bereiche; `page-body` = Fließbereich.
- Längen immer als CSS-Text mit Einheit (`2.5cm`, `9pt`).

## Elemente

| type | Felder |
|---|---|
| `text` | `value` (Ausdruck), `format`, `style`, `box`, `visibleIf` |
| `image` | `file` (IFS Report Logos/Images), `sources` (Ausdrücke für den Bildnamen), `fromDatabase`, `box` |
| `line` | `box` (left/top/width), `style.borderTop` |
| `box` | Rahmen mit eigenen, absolut positionierten `elements` |
| `table` | `columns` (Breiten), `header.rows`, `rows`, `footer.rows`, `repeat { source, as }`, `showWhenEmpty` |

Zeilen: `{ height, style, visibleIf, pageBreak, cells: [{ span, style, visibleIf, elements | value, format }] }`.
`style` = CSS-Eigenschaften in camelCase (`fontSize`, `fontWeight`, `textAlign`, `borderTop`, …).
`format`: `{ "type": "number", "minFrac": "2", "maxFrac": "2", "groupSize": "3", "negNumFormat": "(1.1)" }` oder `{ "type": "datetime", "dateFormat": "short", "timeFormat": "none" }`.

### Wert-Assistent (`rule`)

Ein Textelement kann statt eines handgeschriebenen Ausdrucks eine Regel tragen. `value` wird daraus erzeugt, der Renderer nutzt nur `value`.

```json
{ "kind": "cases", "cases": [ { "match": "all", "when": [ { "field": "data.DELIVERY_NAME", "op": "notEmpty" } ], "then": { "t": "field", "v": "data.DELIVERY_NAME" } } ], "else": { "t": "field", "v": "data.CUSTOMER_NAME" } }
{ "kind": "join", "parts": [ { "t": "field", "v": "data.ZIP" }, { "t": "field", "v": "data.CITY" } ], "sep": " ", "skipEmpty": true }
```

Für die Sichtbarkeit gibt es ebenso `visibleRule: { match: 'all'|'any', when: [...] }`, daraus entsteht `visibleIf`.

Bedingungen (`op`): `empty`, `notEmpty`, `eq`, `ne`, `gt`, `lt`, `contains`, `starts`. Bei `cases` gilt die erste zutreffende Regel, sonst `else`. `join` überspringt leere Teile samt Trennzeichen (Funktion `join(sep, …)`).

## Daten-JSON

Das IFS-XML (`<REPORT>_REQUEST`) wird zu:

```json
{ "report": "CUSTOMER_ORDER_CONF_REP",
  "data":      { "ORDER_NO": "*1007", "ORDER_LINES": [ { "LINE_NO": "1", … } ] },
  "labels":    { "REPORT_TEXTS": { … }, "ATTRIBUTE_DISPLAY_TEXTS": { … } },
  "info":      { "PROCESSING_ATTRIBUTES": { … }, "STANDARD_TRANSLATIONS": { … } },
  "variables": { "rhSysLogo": "…" } }
```

Blätter sind Texte (leer/nil = `null`). Wiederholte Elemente (laut .xsd) werden Arrays; ein Behälter mit nur einer Liste (`<ORDER_LINES><ORDER_LINE/>…`) wird direkt zum Array.

## Ausdrücke

- Pfade: `data.ORDER_NO`, `labels.REPORT_TEXTS.TITLE`, `variables.rhSysLogo`, Index `data.ORDER_LINES[0].LINE_NO`, Filter `data.ORDER_LINES[QTY > 1]`.
- In einer Wiederholung (`repeat.as = "ORDER_LINE"`): Felder der Zeile direkt (`LINE_NO`), äußere Zeilen über ihren Namen (`ORDER_LINE.LINE_NO`), `$this` = aktuelle Zeile.
- Literale `'Text'` (Hochkomma verdoppeln: `'it''s'`), Zahlen, `true`, `false`, `null`.
- Operatoren `== != < <= > >= && || !` (auch `and`, `or`, `not`), `+ - * / %`.
- Funktionen: `concat len count sum upper lower trim substring contains startsWith number string item(liste, n) split coalesce join(trenner, …) if(bed, a, b) empty not pageNumber totalPages`.
- Ein Pfad über eine Liste liefert eine Liste: `count(data.ORDER_LINES)`, `sum(data.ORDER_LINES.AMOUNT)`. Als Text zählt das erste Element; ein Vergleich mit einer Liste ist wahr, wenn ein Element passt (wie XPath).

## Import aus .rdl

`importRdl(layoutDoc, { shape })` setzt jede XPath-Bindung um (`xpath-convert.js`): absolute und relative Pfade (Kontext = Tabellenwiederholung), Filter, `count`, `concat`, `string-length`, IFS-Erweiterungen (`vldtstr:strCase` → `item`, `pageNumber`, `totalPages`). Was nicht umsetzbar ist, bleibt als `xpath`/`xpathVisible` am Element und erscheint als Hinweis.

## Ausgabe für Flow (Connector-HTML)

`exportConnect(design, data)` liefert `{ html, css, options }` für `FileSystem.convertHtmlToPdf(name, html, { css, layout, margin })`. Regeln (Connector kann nur HTML 4.01/CSS 2): Tabellen-Layout statt absoluter Positionen, keine Flexbox/`calc`/`position`, CSS getrennt, Bilder als data:-URL, Ränder/Seitenformat als Optionen in pt. Kopf nur auf Seite 1, Fuß am Ende (MVP).
