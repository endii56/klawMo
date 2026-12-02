import fs from 'node:fs';
import path from 'node:path';
import { execFileAsync, parseWslPath } from './exec.mjs';
import { reviewPrompt, reviewTextRe, statePath } from './config.mjs';

// Lanzar una review desde klawMo: abre una pestaña de terminal en Orca, en el checkout
// principal del repo, con Claude y el prompt de review ("review" en config.json, por defecto
// "/review <PR>") como primer mensaje. A partir de ahi la skill de review del repo hace lo suyo
// (worktree, analisis...) y se para a esperar tu aprobacion antes de enviar nada: el ultimo paso
// lo das tu en esa pestaña (o desde el chat de klawMo).

// Donde deja Orca su CLI en cada sistema. La de Mac no esta comprobada: si no esta ahi se prueba
// "orca" en el PATH, y si tampoco, hay que ponerla en "orca.cli" en config.json
const ORCA_CANDIDATES = {
  win32: () => path.join(process.env.LOCALAPPDATA || '', 'Programs', 'orca', 'resources', 'bin', 'orca.exe'),
  darwin: () => '/Applications/Orca.app/Contents/Resources/bin/orca',
};

export function orcaCliPath(config) {
  if (config.orca.cli) return config.orca.cli;
  const candidate = ORCA_CANDIDATES[process.platform]?.();
  return candidate && fs.existsSync(candidate) ? candidate : 'orca';
}

const ORCA_NOT_FOUND = 'no encuentro Orca; pon la ruta de su CLI en "orca.cli" en config.json';

// Ruta del repo tal como la conoce Orca: en WSL la ruta Linux, en Windows con barras "/"
function orcaRepoPath(repo) {
  return parseWslPath(repo.path)?.linuxPath || repo.path.replace(/\\/g, '/');
}

// Los repos de WSL estan en otro entorno de Orca: todo lo suyo (carpeta, terminales, handles) va
// con --environment, o Orca contesta "selector_not_found"
function envArgs(config, repo) {
  const env = config.orca.wslEnvironment;
  return env && parseWslPath(repo.path) ? ['--environment', env] : [];
}

export async function runOrca(config, args, fallbackError) {
  const cli = orcaCliPath(config);
  if (path.isAbsolute(cli) && !fs.existsSync(cli)) throw new Error(`${ORCA_NOT_FOUND} (probado: ${cli})`);
  // sin shell de por medio: los argumentos van tal cual a orca
  try {
    const { stdout } = await execFileAsync(cli, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
    try { return JSON.parse(stdout); } catch { return { ok: true, output: stdout.trim() }; }
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(ORCA_NOT_FOUND);
    const msg = String(err.stderr || err.stdout || err.message || err).trim().split('\n')[0];
    if (/runtime|not running|reachable|ECONNREFUSED/i.test(msg)) throw new Error('Orca no está abierto (ábrelo y vuelve a probar)');
    throw new Error(msg || fallbackError);
  }
}

// <command> <args...> "<prompt>". config.json ya comprueba que nada de eso lleve caracteres que la
// shell interprete, y el numero de la PR se valida antes de llegar aqui
function reviewCommand(review, pr) {
  const { command, args } = review;
  return [command, ...args, `"${reviewPrompt(review, pr)}"`].join(' ');
}

// self: autorrevision de una PR tuya (prompt de "self-review" en config.json)
export async function launchReview(config, repo, pr, { self = false } = {}) {
  // solo un numero: es lo unico que llega del navegador y va dentro de un comando
  if (!/^\d{1,7}$/.test(String(pr))) throw new Error('número de PR no válido');
  const args = [
    'terminal', 'create',
    '--worktree', `path:${orcaRepoPath(repo)}`,
    '--title', `${self ? 'self-review' : 'review'} #${pr}`,
    '--command', reviewCommand(self ? config.selfReview : config.review, pr),
    '--focus',
    '--json',
    ...envArgs(config, repo),
  ];
  const result = await runOrca(config, args, 'Orca no pudo abrir la terminal');
  // la terminal recien abierta es la de esta review: el chat de klawMo solo escribe ahi
  const handle = result?.result?.terminal?.handle;
  if (handle) rememberTerminal(repo, pr, handle);
  return result;
}

// ---- Chat de la review: escribir en SU pestaña de Orca y en ninguna otra ----
// La terminal de cada review se conoce por el handle que devuelve "terminal create" (guardado en
// disco para sobrevivir a un reinicio de klawMo). Si la review se lanzo a mano, se busca entre las
// terminales de Claude del repo la que arranco con el prompt de review de esa PR o retomo esa sesion.

const terminalsFile = () => statePath('review-terminals.json', 'review-terminals.json');
const LOOKUP_TTL_MS = 15 * 1000;
const lookups = new Map(); // "repo#pr" -> { handle, at }

function loadTerminals() {
  try { return JSON.parse(fs.readFileSync(terminalsFile(), 'utf8')); } catch { return {}; }
}

function rememberTerminal(repo, pr, handle) {
  const key = `${repo.label}#${pr}`;
  const all = loadTerminals();
  all[key] = handle;
  try { fs.writeFileSync(terminalsFile(), JSON.stringify(all, null, 2)); } catch { /* solo se pierde el atajo */ }
  lookups.delete(key);
}

function inRepo(worktreePath, base) {
  return worktreePath === base || worktreePath.startsWith(`${base}/`) || worktreePath.startsWith(`${base}-`);
}

const inflight = new Map(); // "repo#pr" -> busqueda en marcha (para no lanzar dos a la vez)

// Handle de la terminal de la review, o null si no esta abierta en Orca
export async function findReviewTerminal(config, repo, pr, sessionId) {
  const key = `${repo.label}#${pr}`;
  const cached = lookups.get(key);
  if (cached && Date.now() - cached.at < LOOKUP_TTL_MS) return cached.handle;
  if (!inflight.has(key)) {
    inflight.set(key, lookupReviewTerminal(config, repo, pr, sessionId).finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}

// Lo ultimo que se sabe, sin esperar a Orca (~0,5 s): true/false, o null si aun no se ha buscado.
// Si el dato es viejo se vuelve a buscar en segundo plano, para la siguiente consulta
export function knownReviewTerminal(config, repo, pr, sessionId) {
  const key = `${repo.label}#${pr}`;
  const cached = lookups.get(key);
  if (!cached || Date.now() - cached.at >= LOOKUP_TTL_MS) {
    // Orca cerrado: se apunta como "no esta" (solo lectura) y se reintenta pasado el TTL
    findReviewTerminal(config, repo, pr, sessionId).catch(() => lookups.set(key, { handle: null, at: Date.now() }));
  }
  return cached ? !!cached.handle : null;
}

async function lookupReviewTerminal(config, repo, pr, sessionId) {
  const key = `${repo.label}#${pr}`;
  const list = await runOrca(config, ['terminal', 'list', '--json', ...envArgs(config, repo)],'Orca no pudo listar las terminales');
  const base = orcaRepoPath(repo).replace(/\/+$/, '');
  const candidates = (list?.result?.terminals || []).filter((t) =>
    t.connected && t.writable && !t.orphaned && t.agentIdentity === 'claude' && inRepo(String(t.worktreePath || ''), base));

  const known = loadTerminals()[key];
  const reviewCmds = [config.review, config.selfReview].map((r) => reviewTextRe(r, pr));
  const match = candidates.find((t) => t.handle === known)
    || candidates
      .filter((t) => reviewCmds.some((re) => re.test(t.preview || '')) || (sessionId && (t.preview || '').includes(sessionId)))
      .sort((a, b) => (b.lastOutputAt || 0) - (a.lastOutputAt || 0))[0];
  const handle = match?.handle || null;
  lookups.set(key, { handle, at: Date.now() });
  return handle;
}

// Teclas que se pueden mandar sueltas (menus de Claude, parar): estas y ninguna mas
const KEYS = {
  esc: '\x1b', up: '\x1b[A', down: '\x1b[B', space: ' ',
  ...Object.fromEntries(['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => [n, n])),
};
const MAX_TEXT = 10000;

// Mensaje para Claude. Orca sabe que la terminal es de un agente: lo pega entero (los saltos de
// linea no lo envian a medias) y pulsa Enter. No se espera a ver que Claude empieza el turno
// (--wait-submit, ~2 s): el mensaje aparece en el chat en cuanto llega a la conversacion
export async function sendToReview(config, repo, handle, text) {
  // sin caracteres de control: solo texto, saltos de linea y tabuladores
  const clean = String(text || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
  if (!clean) throw new Error('mensaje vacío');
  if (clean.length > MAX_TEXT) throw new Error(`mensaje demasiado largo (máx. ${MAX_TEXT} caracteres)`);
  // "--text=..." pegado: un mensaje que empiece por "-" no se confunde con una opcion
  return runOrca(config, ['terminal', 'send', '--terminal', handle, `--text=${clean}`, '--enter', '--json', ...envArgs(config, repo)], 'Orca no pudo enviar el mensaje');
}

export async function sendKeyToReview(config, repo, handle, key) {
  const env = envArgs(config, repo);
  if (key === 'enter') return runOrca(config, ['terminal', 'send', '--terminal', handle, '--enter', '--json', ...env], 'Orca no pudo enviar la tecla');
  if (!Object.hasOwn(KEYS, key)) throw new Error('tecla no permitida');
  return runOrca(config, ['terminal', 'send', '--terminal', handle, `--text=${KEYS[key]}`, '--json', ...env], 'Orca no pudo enviar la tecla');
}

export async function focusReview(config, repo, handle) {
  return runOrca(config, ['terminal', 'switch', '--terminal', handle, '--json', ...envArgs(config, repo)], 'Orca no pudo mostrar la terminal');
}
