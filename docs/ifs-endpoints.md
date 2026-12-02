# IFS-Aufrufe des Prototyps (IFS Cloud 26R1)

Quelle: HAR-Mitschnitte des IFS-Web-Clients und live geprüftes `$metadata` der Test-Instanz (2026-12-02).
Basis: `https://<instanz>/main/ifsapplications/projection/v1/`. Alle Aufrufe mit `Authorization: Bearer <token>`.

## Anmeldung
| Zweck | Aufruf |
|---|---|
| Realm erkennen | `GET /main/ifsapplications/web/` ohne Cookies; die Weiterleitung landet auf `/auth/realms/<realm>/protocol/openid-connect/auth` |
| Token | `POST /auth/realms/<realm>/protocol/openid-connect/token` mit `grant_type=client_credentials`, `client_id`, `client_secret` |

Neuere IAM-Versionen lehnen `Origin: chrome-extension://…` mit 403 ab; die Extension entfernt den Header für Token-Aufrufe per `declarativeNetRequest`-Sitzungsregel (wie NovacuraBuddy).

## Report, Layout, Schema
| Zweck | Aufruf |
|---|---|
| Reports suchen | `GET ReportDefinitionsHandling.svc/ReportDefinitions?$select=ReportId,ReportTitle,ModuleName,ReportMode&$filter=contains(ReportId,'…') or contains(tolower(ReportTitle),'…')&$top=50&$count=true` |
| Layouts | `GET ReportDefinitionsHandling.svc/ReportDefinitions(ReportId='…')/ReportLayoutDefinitionArray` |
| Layout (.rdl) | `GET ReportDefinitionsHandling.svc/ReportLayoutDefinitions(ReportId='…',LayoutName='…')/Layout` |
| Schema (.xsd) | `GET ReportDefinitionsHandling.svc/ReportDefinitions(ReportId='…')/ExportSchema` |

## Parameter und Bestellung (pro Report eigene Projection)
Projection-Name = Report-ID in PascalCase ohne `_` (`CUSTOMER_ORDER_CONF_REP` → `CustomerOrderConfRep.svc`), im Side Panel änderbar.

Aus `$metadata` liest die Extension generisch: die gebundene Action `…_OrderReport`, deren Entity-Typ und EntitySet, die Function `…_Default` und alle Properties `Param<Name>` (die Eingabefelder; Enum-Typen werden Auswahllisten). `Parameter1..30` sind Reservefelder und werden ignoriert.

1. `GET <Proj>.svc/VirtualOrderReports/IfsApp.<Proj>.VirtualOrderReport_Default(GlobalCompanyId='…')` → Vorgabewerte
2. `POST <Proj>.svc/VirtualOrderReports` (Vorgaben + `ReportId`, `LangCode`, `GlobalCompanyId`) → `Objkey`, ETag
3. `PATCH <Proj>.svc/VirtualOrderReports(Objkey='…')` `{ "Param…": "…" }` mit `If-Match`
4. `POST <Proj>.svc/VirtualOrderReports(Objkey='…')/IfsApp.<Proj>.VirtualOrderReport_OrderReport` → `ReportResult { ResultKey }`
5. `GET ReportArchive.svc/ArchiveSet?$filter=ResultKey eq N` bis der Eintrag da ist

## Druck (immer NO_PRINTOUT), XML, PDF
| Zweck | Aufruf |
|---|---|
| Dummy-Drucker | `GET PrintDialog.svc/NoPrintoutSet` → `{ PrinterId: "NO_PRINTOUT", Description: "No Printout" }`. Fehlt er, druckt die Extension nicht. |
| Drucken | `POST PrintDialog.svc/ReportPrintRequest` `{ ResultKey, LayoutName, LanguageCode, NumberFormatting, LogicalPrinter: "No Printout", Copies: "1" }` (Wert aus NoPrintoutSet, wie der Web-Client) |
| Druckauftrag | `GET ReportArchive.svc/PrintJobSet?$filter=ResultKey eq N&$orderby=PrintJobId desc&$top=1` bis `Status` = Complete |
| Volles XML | `POST ReportArchive.svc/GetFullXml { PrintJobId }` → Objkey → `GET ReportArchive.svc/XmlVirtualset(Objkey='…')/FileData` |
| Nur Daten-XML | `POST ReportArchive.svc/GetXml { ResultKey }` → Objkey → `…/FileData` |
| PDF | `GET ReportArchive.svc/MultipleDocuments(ResultKey=N)` → Dokument-Id → `GET ReportArchive.svc/ArchiveDocumentSet(ResultKey=N,Id='…')/Pdf` |

**Beschriftungen/Übersetzungen:** Das Layout liest sie aus `<REPORT>_REQUEST/<REPORT>_TRANSLATIONS`. Diese Sektion (und die `_REQUEST`-Hülle mit Namespace `urn:ifsworld-com:<report_id>`) liefert nur `GetFullXml` eines Druckauftrags. „Save XML Data“ (`GetXml`) enthält nur die Daten. Ohne Druck setzt die Vorschau Platzhalter aus den Elementnamen des Schemas ein.

## Bilder und Logos
Das `.rdl` beschreibt ein Bild (`external-graphic`) mit drei Quellen, in dieser Reihenfolge:
1. `runtime_path`: XPath, z. B. auf `…_ARCHIVE_VARIABLES/VARIABLE[NAME='rhSysLogo']/VALUE` (Firmenlogo, falls gesetzt)
2. `fallback_path`: XPath auf `PROCESSING_INFO/PROCESSING_ATTRIBUTES/DEFAULT_LOGOTYPE` (z. B. `IFSlogbw.gif`)
3. `src`: Datei zur Entwurfszeit (z. B. `order/customer_order_conf_rep/ifslogbw.gif`)

Im XML steht also nur der **Dateiname**, nicht das Bild. Die Dateien liegen in IFS unter `ReportImagesHandling.svc`:
| Zweck | Aufruf |
|---|---|
| Logos | `GET ReportImagesHandling.svc/ReportLogoSet?$select=ImageName` → `ReportLogoSet(ImageName='…')/FileData` |
| Bilder eines Reports | `GET ReportImagesHandling.svc/ReportImageSet?$filter=ReportId eq '…'` → `ReportImageSet(ReportId='…',ImageName='…')/FileData` |

Der Designer nimmt den ersten Namen, der dort existiert (Groß-/Kleinschreibung egal). Bilder mit `dynamic_image_on_DB` (SQL auf die Media Library, z. B. Artikelbilder) bleiben in der Vorschau Platzhalter. Der IAM-Client braucht dafür zusätzlich `ReportImagesHandling`.
