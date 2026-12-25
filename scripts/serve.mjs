import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';

const [directory = '.', port = '4173', host = '127.0.0.1'] = process.argv.slice(2);
const root = resolve(directory);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json' };

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    const file = resolve(root, '.' + decodeURIComponent(pathname));
    if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) {
      res.writeHead(404).end();
      return;
    }
    const headers = { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' };
    if (url.searchParams.has('isolated')) {
      headers['Cross-Origin-Opener-Policy'] = 'same-origin';
      headers['Cross-Origin-Embedder-Policy'] = 'require-corp';
    }
    if (url.searchParams.has('restrict')) {
      headers['Content-Security-Policy'] = "default-src 'self'; worker-src 'none'; script-src 'self' 'wasm-unsafe-eval'";
    }
    res.writeHead(200, headers);
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch {
    res.writeHead(404).end();
  }
}).listen(Number(port), host, () => console.log(`Listening on http://${host}:${port}/`));
