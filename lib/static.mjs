import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// La pagina (public/): index.html, css/ y js/. Se lee entera al arrancar y se sirve desde memoria,
// asi que solo se puede pedir lo que habia en public/ (nada de rutas con ../ ni otros ficheros
// del disco). Cada fichero lleva su huella (ETag): al recargar, el navegador pregunta "¿ha
// cambiado?" y si no, el servidor contesta 304 sin volver a mandarlo. Al tocar algo de public/ hay
// que reiniciar el servidor (como antes con index.html).

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

function listFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full, base);
    return TYPES[path.extname(entry.name)] ? [path.relative(base, full).split(path.sep).join('/')] : [];
  });
}

// token: va dentro de index.html (ver "Seguridad" en server.mjs)
export function loadStatic(dir, { token }) {
  const files = new Map();
  const names = listFiles(dir);
  // un <link rel="modulepreload"> por modulo: el navegador los pide todos a la vez
  const preload = names.filter((n) => n.startsWith('js/'))
    .map((n) => `<link rel="modulepreload" href="${n}" />`).join('\n');
  for (const name of names) {
    let body = fs.readFileSync(path.join(dir, name), 'utf8');
    if (name === 'index.html') {
      body = body.replace('__KLAWMO_TOKEN__', token).replace('<!-- klawmo:modulepreload -->', preload);
    }
    const buf = Buffer.from(body);
    files.set(`/${name}`, {
      body: buf,
      type: TYPES[path.extname(name)],
      etag: `"${crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 16)}"`,
    });
  }
  files.set('/', files.get('/index.html'));
  return files;
}

// true si era un fichero de la pagina (y ya esta respondido)
export function serveStatic(files, req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const file = files.get(pathname);
  if (!file) return false;
  const headers = { 'Content-Type': file.type, 'Cache-Control': 'no-cache', ETag: file.etag };
  if (req.headers['if-none-match'] === file.etag) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  res.writeHead(200, { ...headers, 'Content-Length': file.body.length });
  res.end(req.method === 'HEAD' ? undefined : file.body);
  return true;
}
