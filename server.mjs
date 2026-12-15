import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, RUNNING_MODE_NAMES, statePath } from './lib/config.mjs';
import { loadStatic, serveStatic } from './lib/static.mjs';
import { createApi } from './lib/routes.mjs';
import { sendJson } from './lib/http.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const config = loadConfig();

// ---- Seguridad ----
// klawMo puede escribir en una sesion de Claude que ejecuta comandos sin pedir permiso, asi que:
// - solo escucha en esta maquina (127.0.0.1 y ::1): nadie de la red llega. Las dos, porque
//   "localhost" prueba primero ::1 y, si no hay nadie, cada peticion tarda ~200 ms mas
// - solo responde si el Host es localhost/127.0.0.1/[::1] con su puerto: una web que apunte un
//   dominio suyo a 127.0.0.1 (DNS rebinding) no puede leer la pagina ni el token
// - las peticiones que cambian algo (POST/DELETE) tienen que venir de la propia pagina (Origin) y
//   llevar el token secreto que va dentro del index.html. Se genera una vez y se guarda en
//   .klawmo/token: si cambiara en cada arranque, una pestaña abierta antes de reiniciar el
//   servidor dejaria de poder enviar nada hasta recargarla
const HOSTS = config.host ? [config.host] : ['127.0.0.1', '::1'];
const TOKEN = loadToken();
const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'].map((h) => `${h}:${config.port}`));

function loadToken() {
  const file = statePath('token', '.klawmo-token');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{48}$/.test(saved)) return saved;
  } catch {
    // primera vez: se crea
  }
  const token = crypto.randomBytes(24).toString('hex');
  try { fs.writeFileSync(file, token); } catch { /* sin disco: vale solo para este arranque */ }
  return token;
}

function isTrustedRequest(req) {
  if (!ALLOWED_HOSTS.has(req.headers.host)) return false;
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  if (!origin || !ALLOWED_HOSTS.has(origin.replace(/^http:\/\//, ''))) return false;
  const token = String(req.headers['x-klawmo-token'] || '');
  return token.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(TOKEN));
}

const pageFiles = loadStatic(path.join(ROOT, 'public'), { token: TOKEN });
const handleApi = createApi(config);

// Cada peticion: primero los cerrojos, luego la pagina (public/) y si no, la API
async function handleRequest(req, res) {
  if (!isTrustedRequest(req)) {
    sendJson(res, 403, { error: 'petición no permitida' });
    return;
  }
  const url = new URL(req.url, 'http://localhost');
  if (serveStatic(pageFiles, req, res, url.pathname)) return;
  await handleApi(req, res, url);
}

for (const host of HOSTS) {
  const server = http.createServer(handleRequest);
  // sin IPv6 (::1) basta con 127.0.0.1: solo se avisa
  server.on('error', (err) => console.warn(`[klawMo] no se puede escuchar en ${host}: ${err.message}`));
  server.listen(config.port, host);
}
console.log(`[klawMo] escuchando en http://localhost:${config.port} (solo en ${HOSTS.join(' y ')})`);
console.log(`[klawMo] modo de trabajo ${config.runningMode}: ${RUNNING_MODE_NAMES[config.runningMode]}`);
for (const source of config.sources) {
  console.log(`[klawMo] fuente "${source.label}": ${source.path}`);
}

// ---- Ctrl+C ----
// wsl.exe (git y gh en WSL) comparte la consola con klawMo y la deja en modo "crudo": Ctrl+C deja
// de ser una interrupcion y llega como el caracter \x03 por la entrada, asi que el servidor no se
// paraba. Se lee la entrada en crudo nosotros mismos (siempre igual, toque quien toque la consola)
// y \x03 cierra; la señal normal tambien, por si llega.
function stop() {
  console.log('\n[klawMo] parado');
  process.exit(0);
}
process.on('SIGINT', stop);
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.on('data', (data) => {
    if (data.includes(0x03)) stop();
  });
}
