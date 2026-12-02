// Kleiner statischer Server für die Browser-Tests (Repo-Wurzel + optional echte Beispieldateien).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.xml': 'application/xml', '.xsd': 'application/xml', '.rdl': 'application/xml', '.pdf': 'application/pdf', '.png': 'image/png', '.svg': 'image/svg+xml' };

export function startServer({ samplesDir } = {}) {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file;
    if (url === '/__samples/index.json') {
      const idx = samplesDir && path.join(samplesDir, 'rd-test.json');
      if (!idx || !fs.existsSync(idx)) { res.writeHead(404); return res.end(); }
      file = idx;
    } else if (url.startsWith('/__samples/') && samplesDir) file = path.join(samplesDir, url.slice('/__samples/'.length));
    else file = path.join(ROOT, url);
    if (!file.startsWith(ROOT) && !(samplesDir && file.startsWith(samplesDir))) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}
