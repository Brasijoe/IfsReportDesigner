# Tests

```
npm test                 # Unit-Tests + End-to-End + Extension-Start (Chromium über Playwright)
node tests/run.mjs unit  # nur Unit-Tests
node tests/run.mjs e2e   # nur End-to-End
```

- **Unit** (`tests/unit/*.test.js`) laufen im echten Chromium, weil der Renderer DOMParser, XPath 1.0 und Intl des Browsers nutzt.
- **End-to-End** (`tests/run.mjs`): Side Panel und Designer laufen als Seiten mit nachgebauten `chrome.*`-APIs (`e2e/chrome-mock.js`) gegen eine nachgebaute IFS-Instanz `https://ifs.test` (`e2e/mock-ifs.mjs`). Geprüft werden u. a.: Secret nur verschlüsselt gespeichert, Parameter aus `$metadata`, ETags, Druck ausschließlich auf `No Printout`.
- **Extension-Start** (`tests/extension-smoke.mjs`): lädt die entpackte Extension in Chromium und startet Service Worker, Side Panel und Designer mit echtem `chrome.storage`.
- **Testdaten** in `fixtures/` sind synthetisch (kein IFS-Original).
- **Echte IFS-Beispiele** (Layout, Schema, XML, PDF) liegen nicht im Repo. Mit `RD_SAMPLES=<ordner>` und einer `rd-test.json` darin (Dateinamen + erwartete Texte) laufen zusätzliche Tests gegen das echte Layout.
- Screenshots: `tests/output/`.
