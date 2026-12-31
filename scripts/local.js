// Servidor para probar en tu máquina: npm run local. Las salas viven en memoria.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { networkInterfaces } from 'node:os';

if (!process.env.KV_REST_API_URL) process.env.LOCAL_MEMORY = '1';
const api = { '/api/room': (await import('../api/room.js')).default, '/api/search': (await import('../api/search.js')).default };
const root = new URL('../public/', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const port = Number(process.env.PORT) || 3000;

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (api[url.pathname]) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    try { req.body = raw ? JSON.parse(raw) : undefined; } catch { req.body = undefined; }
    req.query = Object.fromEntries(url.searchParams);
    res.status = (n) => { res.statusCode = n; return res; };
    res.json = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    return api[url.pathname](req, res);
  }
  try {
    const path = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = await readFile(join(root, path));
    res.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream');
    res.end(file);
  } catch { res.statusCode = 404; res.end('No existe'); }
}).listen(port, () => {
  const lan = Object.values(networkInterfaces()).flat().find((n) => n.family === 'IPv4' && !n.internal);
  console.log(`En esta compu: http://localhost:${port}`);
  if (lan) console.log(`Desde el celu, en el mismo wifi: http://${lan.address}:${port}`);
});
