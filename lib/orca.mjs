import fs from 'node:fs';
import path from 'node:path';
import { branchWorktreePath, issueWorktree, worktreePaths } from './branches.mjs';
import { execFileAsync, parseWslPath } from './exec.mjs';
import { reviewConfigs, reviewPrompt, reviewTextRe, statePath } from './config.mjs';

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
function reviewCommand(review, pr, note = '') {
  const { command, args } = review;
  return [command, ...args, `"${reviewPrompt(review, pr)}${note}"`].join(' ');
}

// Se añade al prompt cuando un boton que toca codigo cae en la carpeta principal por no haber
// worktree de la rama (texto fijo: va dentro de las comillas del comando, sin " ` $ ni \)
const NO_WORKTREE_NOTE = ' OJO: no hay worktree local de la rama de la PR y estás en la carpeta principal del repo. '
  + 'No hagas commits ni cambios en la rama actual: antes de tocar código, avísame y pregúntame si creo el worktree de la rama.';

// Que se lanza con cada boton: prompt de config.json, titulo de la pestaña y donde se abre.
// inBranch: en el worktree de la rama de la PR si lo tienes (asi aparece en su espacio de Orca), y
// si no en la carpeta principal del repo; los que tocan codigo (writes) avisan a Claude de ello
const MODES = {
  review: { key: 'review', title: 'review' },
  self: { key: 'selfReview', title: 'self-review', inBranch: true },
  comments: { key: 'reviewComments', title: 'comentarios', inBranch: true, writes: true },
  apply: { key: 'applyComments', title: 'aplicar', inBranch: true, writes: true },
  // agente libre sobre la PR: no es una review (no ocupa el chat de la review de la PR)
  agent: { key: 'agent', title: 'agente', inBranch: true, writes: true, untracked: true },
  // empezar una issue: en la carpeta principal, y solo si aun no tiene worktree propio
  resolve: { key: 'resolveTask', title: 'resolve-task', noWorktree: true },
  resolveNoPr: { key: 'resolveTaskNoPr', title: 'resolve-task sin PR', noWorktree: true },
};

export async function launchReview(config, repo, pr, { mode = 'review', branch = null } = {}) {
  // solo un numero: es lo unico que llega del navegador y va dentro de un comando
  if (!/^\d{1,7}$/.test(String(pr))) throw new Error('número de PR no válido');
  const m = Object.hasOwn(MODES, mode) ? MODES[mode] : null;
  if (!m) throw new Error('modo no válido');
  let folder = orcaRepoPath(repo);
  let note = '';
  let wt = null;
  if (m.inBranch) {
    // la rama solo se usa para buscarla entre los worktrees de git, nunca va a un comando
    wt = typeof branch === 'string' && branch ? branchWorktreePath(repo, branch) : null;
    if (wt) folder = wt;
    else if (m.writes) note = NO_WORKTREE_NOTE;
  }
  if (m.noWorktree && issueWorktree(repo, pr)) {
    throw new Error(`la issue #${pr} ya tiene worktree local: sigue ahí en vez de empezarla de nuevo`);
  }
  const args = [
    'terminal', 'create',
    '--worktree', `path:${folder}`,
    '--title', `${m.title} #${pr}`,
    '--command', reviewCommand(config[m.key], pr, note),
    '--focus',
    '--json',
    ...envArgs(config, repo),
  ];
  const result = await runOrca(config, args, 'Orca no pudo abrir la terminal');
  // la terminal recien abierta es la de esta review: el chat de klawMo solo escribe ahi
  const handle = result?.result?.terminal?.handle;
  if (handle && !m.untracked) rememberTerminal(repo, pr, handle);
  // para el aviso: donde se ha abierto (worktree de la rama o carpeta principal)
  return m.inBranch ? { ...result, inWorktree: !!wt } : result;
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

// ---- Pestañas de Claude abiertas que tienen que ver con una PR/issue ----
// Para saltar a ellas desde la ventana de la PR. Dos pistas, de mas a menos segura:
//   worktree: la pestaña esta en el worktree de la rama de la PR (o en esa rama)
//   pr/issue: el titulo que Claude pone a la conversacion menciona su numero (o el de una issue
//             que cierra la PR): "#5420", "PR 5420", "issue 5346"... o el numero suelto si tiene
//             3+ cifras (con 1-2 cifras saldria en cualquier titulo: "3 tareas")
const TITLE_WORDS = '(?:pr|pull|issue|tarea|task|use\\s?case|usecase|[eé]pica|epic|review|revisi[oó]n)';

function titleMentions(title, n) {
  const num = String(Number(n));
  const re = num.length >= 3
    ? new RegExp(`(?<!\\d)${num}(?!\\d)`)
    : new RegExp(`(?:#|${TITLE_WORDS}\\s*#?)${num}(?!\\d)`, 'i');
  return re.test(title);
}

// Pestañas de Claude conectadas de ese repo (una llamada a Orca, ~0,5 s)
async function claudeTabs(config, repo) {
  const list = await runOrca(config, ['terminal', 'list', '--json', ...envArgs(config, repo)], 'Orca no pudo listar las terminales');
  const base = orcaRepoPath(repo).replace(/\/+$/, '');
  return (list?.result?.terminals || []).filter((t) =>
    t.connected && !t.orphaned && t.agentIdentity === 'claude' && inRepo(String(t.worktreePath || ''), base));
}

// Una pestaña concreta, solo si es de Claude, esta conectada y es de ese repo (si no, null)
export async function findClaudeTab(config, repo, handle) {
  const tab = (await claudeTabs(config, repo)).find((t) => t.handle === handle);
  return tab ? { handle: tab.handle, title: String(tab.title || ''), worktreePath: String(tab.worktreePath || '') } : null;
}

// Worktree de cada rama (git worktree list). Es sincrono y en WSL tarda ~0,5 s (para el servidor):
// el 🤖 de las tarjetas pregunta cada 20 s, asi que se guarda un minuto
const WORKTREES_TTL_MS = 60 * 1000;
const worktreesCache = new Map(); // repo.label -> { map, at }

function worktreesOf(repo) {
  const cached = worktreesCache.get(repo.label);
  if (cached && Date.now() - cached.at < WORKTREES_TTL_MS) return cached.map;
  let map;
  try { map = worktreePaths(repo); } catch { map = new Map(); }
  worktreesCache.set(repo.label, { map, at: Date.now() });
  return map;
}

export async function findPrTabs(config, repo, query) {
  return matchTabs(repo, await claudeTabs(config, repo), worktreesOf(repo), query);
}

// Para las tarjetas del tablero: { numero: [{ handle, title }] } de las que tienen alguna
export async function findTabsForItems(config, repo, items) {
  const tabs = await claudeTabs(config, repo);
  const worktrees = worktreesOf(repo);
  const out = {};
  for (const item of items) {
    const found = matchTabs(repo, tabs, worktrees, item);
    if (found.length) out[item.number] = found.map(({ handle, title }) => ({ handle, title }));
  }
  return out;
}

function matchTabs(repo, terminals, worktrees, { number, branch = null, issues = [] }) {
  const base = orcaRepoPath(repo).replace(/\/+$/, '');
  const wt = branch ? worktrees.get(branch) || null : null;
  const tabs = [];
  for (const t of terminals) {
    const where = String(t.worktreePath || '');
    const title = String(t.title || '');
    let reason = null;
    // en la carpeta principal no cuenta: ahi se abre de todo, este en la rama que este
    if (where !== base && ((wt && where === wt) || (branch && t.branch === `refs/heads/${branch}`))) reason = 'worktree';
    else if (titleMentions(title, number)) reason = 'pr';
    else {
      const issue = issues.find((i) => titleMentions(title, i));
      if (issue) reason = `issue #${issue}`;
    }
    if (!reason) continue;
    tabs.push({ handle: t.handle, title: title || '(sin título)', path: where, reason, worktree: where === base ? null : where.split('/').pop(), lastOutputAt: t.lastOutputAt || 0 });
  }
  const rank = (r) => (r === 'worktree' ? 0 : r === 'pr' ? 1 : 2);
  return tabs.sort((a, b) => rank(a.reason) - rank(b.reason) || b.lastOutputAt - a.lastOutputAt);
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
  const reviewCmds = reviewConfigs(config).map((r) => reviewTextRe(r, pr));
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
