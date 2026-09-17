import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.mjs';
import { getSessionSummaries, getSessionDetail, deleteSession } from './lib/sessions.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const config = loadConfig();
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'));

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(indexHtml);
    return;
  }

  if (url.pathname === '/api/sessions' && req.method === 'GET') {
    try {
      sendJson(res, 200, getSessionSummaries(config));
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  const detailMatch = url.pathname.match(/^\/api\/session\/(.+)$/);
  if (detailMatch && req.method === 'GET') {
    const detail = getSessionDetail(decodeURIComponent(detailMatch[1]), config);
    if (!detail) {
      sendJson(res, 404, { error: 'sesion no encontrada' });
    } else {
      sendJson(res, 200, detail);
    }
    return;
  }

  if (detailMatch && req.method === 'DELETE') {
    try {
      const deleted = deleteSession(decodeURIComponent(detailMatch[1]), config);
      if (!deleted) {
        sendJson(res, 404, { error: 'sesion no encontrada' });
      } else {
        sendJson(res, 200, { ok: true });
      }
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  sendJson(res, 404, { error: 'not found' });
});

server.listen(config.port, () => {
  console.log(`[klawMo] escuchando en http://localhost:${config.port}`);
  for (const source of config.sources) {
    console.log(`[klawMo] fuente "${source.label}": ${source.path}`);
  }
});
