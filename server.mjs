import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.mjs';
import { getSessionSummaries, getSessionDetail, deleteSession, getReviewActivity, sessionFilePath } from './lib/sessions.mjs';
import { readChat } from './lib/chat.mjs';
import {
  getAllBranches, getAllBranchPrs, getAllWorktreeSizes, deleteBranch, openBranchFolder, removeWorktreeAndBranch, findRepo,
} from './lib/branches.mjs';
import { getGithubOverview } from './lib/github.mjs';
import {
  launchReview, findReviewTerminal, knownReviewTerminal, sendToReview, sendKeyToReview, focusReview,
} from './lib/orca.mjs';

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
//   .klawmo-token: si cambiara en cada arranque, una pestaña abierta antes de reiniciar el
//   servidor dejaria de poder enviar nada hasta recargarla
const HOSTS = config.host ? [config.host] : ['127.0.0.1', '::1'];
const TOKEN = loadToken();
const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'].map((h) => `${h}:${config.port}`));

function loadToken() {
  const file = path.join(ROOT, '.klawmo-token');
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
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace('__KLAWMO_TOKEN__', TOKEN);

function isTrustedRequest(req) {
  if (!ALLOWED_HOSTS.has(req.headers.host)) return false;
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  if (!origin || !ALLOWED_HOSTS.has(origin.replace(/^http:\/\//, ''))) return false;
  const token = String(req.headers['x-klawmo-token'] || '');
  return token.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(TOKEN));
}

// Reviews en curso: calcularlas recorre las sesiones por la ruta de WSL (~2 s, bloqueando el
// servidor). La pagina ya las pide cada 5 s (/api/reviews), asi que el chat reutiliza ese calculo
// mientras tenga menos de un minuto; solo recalcula si la review no esta (recien lanzada)
const REVIEWS_STALE_MS = 60 * 1000;
const REVIEWS_RECALC_MS = 5000;
let reviewsCache = { at: 0, list: [] };

function computeReviews() {
  reviewsCache = { at: Date.now(), list: getReviewActivity(config) };
  return reviewsCache.list;
}

function findActiveReview(repoLabel, pr) {
  const find = () => reviewsCache.list.find((r) => r.repoLabel === repoLabel && r.pr === pr);
  const age = Date.now() - reviewsCache.at;
  if (age < REVIEWS_STALE_MS && find()) return find();
  if (age > REVIEWS_RECALC_MS) computeReviews();
  return find();
}

// Precalentar el chat de las reviews en curso (su .jsonl ya leido y su pestaña de Orca ya
// localizada): al abrir la ventana responde al momento
function warmReviewChats(list) {
  for (const review of list) {
    const repo = findRepo(config, review.repoLabel);
    const file = sessionFilePath(review.sessionId, config);
    if (!repo || !file) continue;
    try { readChat(file); } catch { /* se reintenta al abrirla */ }
    knownReviewTerminal(config, repo, review.pr, review.sessionId);
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

async function handleRequest(req, res) {
  if (!isTrustedRequest(req)) {
    sendJson(res, 403, { error: 'petición no permitida' });
    return;
  }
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

  if (url.pathname === '/api/branches' && req.method === 'GET') {
    try {
      sendJson(res, 200, getAllBranches(config));
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  if (url.pathname === '/api/branch-prs' && req.method === 'GET') {
    try {
      sendJson(res, 200, await getAllBranchPrs(config));
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  if (url.pathname === '/api/github' && req.method === 'GET') {
    try {
      // ?force=1 (boton Actualizar) se salta la cache y lo recarga todo
      sendJson(res, 200, await getGithubOverview(config, { force: url.searchParams.get('force') === '1' }));
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  if (url.pathname === '/api/reviews' && req.method === 'GET') {
    try {
      const list = computeReviews();
      sendJson(res, 200, list);
      setImmediate(() => warmReviewChats(list));
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  const reviewMatch = url.pathname.match(/^\/api\/repo\/([^/]+)\/review$/);
  if (reviewMatch && req.method === 'POST') {
    const repo = findRepo(config, decodeURIComponent(reviewMatch[1]));
    if (!repo) {
      sendJson(res, 404, { error: 'repo no encontrado' });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { error: 'JSON invalido' });
      return;
    }
    try {
      sendJson(res, 200, await launchReview(config, repo, body.pr));
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  // Chat de una review en curso: la conversacion de su sesion y escribir en SU pestaña de Orca
  const chatMatch = url.pathname.match(/^\/api\/repo\/([^/]+)\/review\/(\d{1,7})\/(chat|send|key|focus)$/);
  if (chatMatch) {
    const [, repoLabel, prText, action] = chatMatch;
    const pr = Number(prText);
    const isRead = action === 'chat';
    if ((isRead && req.method !== 'GET') || (!isRead && req.method !== 'POST')) {
      sendJson(res, 405, { error: 'método no permitido' });
      return;
    }
    const repo = findRepo(config, decodeURIComponent(repoLabel));
    if (!repo) {
      sendJson(res, 404, { error: 'repo no encontrado' });
      return;
    }
    // solo reviews en curso (sesion viva): no se habla con cualquier sesion
    const review = findActiveReview(repo.label, pr);
    if (!review) {
      sendJson(res, 404, { error: 'esta PR no tiene una review en curso' });
      return;
    }
    try {
      if (action === 'chat') {
        const file = sessionFilePath(review.sessionId, config);
        if (!file) {
          sendJson(res, 404, { error: 'no encuentro la sesión de la review' });
          return;
        }
        const chat = readChat(file);
        const from = Math.min(Math.max(0, Number(url.searchParams.get('from')) || 0), chat.messages.length);
        // sin esperar a Orca: lo ultimo que se sabe de la pestaña (null = buscandola todavia)
        const terminal = knownReviewTerminal(config, repo, pr, review.sessionId);
        sendJson(res, 200, {
          sessionId: review.sessionId, phase: review.phase, state: chat.state, terminal,
          from, total: chat.messages.length, messages: chat.messages.slice(from),
        });
        return;
      }
      const handle = await findReviewTerminal(config, repo, pr, review.sessionId);
      if (!handle) {
        sendJson(res, 409, { error: 'no encuentro la pestaña de esta review en Orca' });
        return;
      }
      if (action === 'focus') {
        await focusReview(config, handle);
        sendJson(res, 200, { ok: true });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { error: 'JSON invalido' });
        return;
      }
      if (action === 'send') await sendToReview(config, handle, body.text);
      else await sendKeyToReview(config, handle, String(body.key || ''));
      sendJson(res, 200, { ok: true });
    } catch (err) {
      if (!isRead) console.warn(`[klawMo] review #${pr}: ${action} fallido: ${err.message}`);
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  if (url.pathname === '/api/worktree-sizes' && req.method === 'GET') {
    try {
      sendJson(res, 200, await getAllWorktreeSizes(config));
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  const branchActionMatch = url.pathname.match(/^\/api\/repo\/([^/]+)\/(delete-branch|open-branch-folder|remove-worktree)$/);
  if (branchActionMatch && req.method === 'POST') {
    const repo = findRepo(config, decodeURIComponent(branchActionMatch[1]));
    if (!repo) {
      sendJson(res, 404, { error: 'repo no encontrado' });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { error: 'JSON invalido' });
      return;
    }
    if (!body.branch) {
      sendJson(res, 400, { error: 'falta "branch"' });
      return;
    }
    try {
      if (branchActionMatch[2] === 'delete-branch') {
        sendJson(res, 200, deleteBranch(repo.path, body.branch, !!body.force));
      } else if (branchActionMatch[2] === 'remove-worktree') {
        sendJson(res, 200, removeWorktreeAndBranch(repo, body.branch, !!body.force));
      } else {
        openBranchFolder(repo, body.branch);
        sendJson(res, 200, { ok: true });
      }
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  sendJson(res, 404, { error: 'not found' });
}

for (const host of HOSTS) {
  const server = http.createServer(handleRequest);
  // sin IPv6 (::1) basta con 127.0.0.1: solo se avisa
  server.on('error', (err) => console.warn(`[klawMo] no se puede escuchar en ${host}: ${err.message}`));
  server.listen(config.port, host);
}
console.log(`[klawMo] escuchando en http://localhost:${config.port} (solo en ${HOSTS.join(' y ')})`);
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
