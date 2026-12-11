import fs from 'node:fs';
import path from 'node:path';
import { readNewLines, parseLine, CONTROL_TYPES } from './parser.mjs';
import { costForUsage } from './pricing.mjs';
import { parseWslPath } from './exec.mjs';
import { reviewConfigsByKind, reviewMatcher } from './config.mjs';

const READ_TOOLS = new Set(['Read']);
const TEXT_PREVIEW_LEN = 160;

// filePath -> { offset, summary }
const fileStates = new Map();
const warnedSources = new Set();

function listSessionFiles(sources) {
  const files = [];
  for (const source of sources) {
    let projectDirs;
    try {
      projectDirs = fs.readdirSync(source.path, { withFileTypes: true });
    } catch (err) {
      if (!warnedSources.has(source.label)) {
        console.warn(`[klawMo] no se puede leer la fuente "${source.label}" (${source.path}): ${err.message}`);
        warnedSources.add(source.label);
      }
      continue;
    }
    warnedSources.delete(source.label);

    for (const dirent of projectDirs) {
      if (!dirent.isDirectory()) continue;
      const projectPath = path.join(source.path, dirent.name);
      let sessionFiles;
      try {
        sessionFiles = fs.readdirSync(projectPath);
      } catch {
        continue;
      }
      for (const fname of sessionFiles) {
        if (!fname.endsWith('.jsonl')) continue;
        files.push({
          filePath: path.join(projectPath, fname),
          sourceLabel: source.label,
          projectFolder: dirent.name,
          sessionId: fname.slice(0, -'.jsonl'.length),
        });
      }
    }
  }
  return files;
}

function createEmptySummary(info) {
  return {
    sessionId: info.sessionId,
    sourceLabel: info.sourceLabel,
    projectFolder: info.projectFolder,
    title: null,
    cwd: null,
    gitBranch: null,
    models: new Set(),
    usage: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, thinkingTokens: 0 },
    subagentUsage: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, thinkingTokens: 0 },
    costUsd: 0,
    subagentCostUsd: 0,
    costByModelKnown: true,
    sidechainCount: 0,
    toolCounts: {},
    toolErrors: 0,
    fileReads: new Map(),
    timeline: [],
    lastAction: null,
    firstTimestamp: null,
    lastTimestamp: null,
    mtimeMs: 0,
    // /review lanzados en esta sesion ({ pr, at, headless }) y carpetas de las skills cargadas:
    // con eso la pestaña Repo sabe que reviews estan en curso y de que repo son
    reviewCommands: [],
    skillDirs: new Set(),
    // de quien es el turno, como lo ve el chat (chat.mjs): busy = Claude trabajando, idle = ha
    // terminado y te toca (o te ha hecho una pregunta). null = aun no se sabe
    turn: null,
    // git push en marcha ahora mismo: { id de la herramienta, at, rama } hasta que llega su resultado
    push: null,
  };
}

const COMMAND_RE = /<command-name>([^<]*)<\/command-name>\s*(?:<command-args>([^<]*)<\/command-args>)?/;
const SKILL_DIR_RE = /Base directory for this skill: (\S+)/;

function messageText(message) {
  if (typeof message?.content === 'string') return message.content;
  if (Array.isArray(message?.content)) {
    return message.content.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
  }
  return '';
}

// Los prompts de review de config.json ("review.prompt" y "self-review"): un "/comando" se busca en
// las etiquetas de comando; un texto normal, en el mensaje tal cual
let matchers = null;

function matchReview(matcher, text, cmd) {
  let args = null;
  if (matcher.command) {
    if (cmd && cmd[1] === matcher.command) args = cmd[2] || '';
  } else if (!cmd) {
    args = text;
  }
  const pr = args?.match(matcher.argsRe);
  return pr ? { pr: Number(pr[1]), args, kind: matcher.kind } : null;
}

function trackReviewCommands(entry, summary) {
  const text = messageText(entry.message);
  if (!text) return;
  const cmd = text.match(COMMAND_RE);
  const found = matchers.map((m) => matchReview(m, text, cmd)).find(Boolean);
  if (found && entry.timestamp) {
    summary.reviewCommands.push({ pr: found.pr, at: Date.parse(entry.timestamp), headless: /--headless\b/.test(found.args), kind: found.kind });
  }
  const dir = text.match(SKILL_DIR_RE);
  if (dir) summary.skillDirs.add(dir[1]);
}

// Turno de la sesion principal (no subagentes), con las mismas reglas que el chat:
//   idle: fin de turno (stop_reason end_turn, turn_duration), interrumpido, o pregunta con opciones
//   busy: mensaje tuyo, resultado de una herramienta, o Claude a mitad (herramienta en marcha)
const INTERRUPTED_RE = /^\[Request interrupted by user/;
function trackTurn(entry, summary) {
  if (entry.isSidechain || entry.isMeta) return;
  // un push en primer plano acaba con el turno; uno en segundo plano (run_in_background) sigue
  // corriendo aunque Claude termine de hablar, hasta que llega el aviso de su tarea
  const endForeground = () => { if (summary.push && !summary.push.taskId) summary.push = null; };
  if (entry.type === 'system') {
    if (entry.subtype === 'turn_duration') { summary.turn = 'idle'; endForeground(); }
    return;
  }
  const content = entry.message?.content;
  if (entry.type === 'user') {
    const texts = typeof content === 'string' ? [content]
      : Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text || '') : [];
    const toolResult = Array.isArray(content) && content.some((b) => b.type === 'tool_result');
    const push = summary.push;
    if (push && Array.isArray(content) && content.some((b) => b.type === 'tool_result' && b.tool_use_id === push.id)) {
      // "Command running in background with ID: x": el push sigue; si no, ya ha terminado
      const taskId = entry.toolUseResult?.backgroundTaskId;
      if (taskId) push.taskId = String(taskId);
      else summary.push = null;
    }
    // aviso de tarea en segundo plano terminada: <task-notification><task-id>x</task-id>...
    if (push?.taskId && texts.some((t) => t.includes('<task-id>' + push.taskId + '</task-id>'))) summary.push = null;
    if (texts.some((t) => INTERRUPTED_RE.test(t))) { summary.turn = 'idle'; endForeground(); }
    else if (texts.length || toolResult) summary.turn = 'busy';
    return;
  }
  if (entry.type !== 'assistant') return;
  const blocks = Array.isArray(content) ? content : [];
  const asks = blocks.some((b) => b.type === 'tool_use' && b.name === 'AskUserQuestion');
  for (const b of blocks) {
    const command = b.type === 'tool_use' && b.name === 'Bash' ? String(b.input?.command || '') : '';
    if (PUSH_RE.test(command)) {
      summary.push = { id: b.id, at: entry.timestamp ? Date.parse(entry.timestamp) : Date.now(), branch: pushedBranch(command), taskId: null };
    }
  }
  summary.turn = asks || entry.message?.stop_reason === 'end_turn' ? 'idle' : 'busy';
  if (summary.turn === 'idle') endForeground();
}

// "git push" dentro de un comando de Bash (tambien "git -C x push", "... && git push -u origin rama")
const PUSH_RE = /\bgit\b(?:\s+-C\s+\S+)?\s+push\b/;
// Rama que se sube, si el comando la dice ("git push -u origin feat/x", "origin HEAD:feat/x");
// si no ("git push" a secas), null y se usa la rama de la sesion
function pushedBranch(command) {
  const after = command.slice(command.search(PUSH_RE)).replace(/^.*?\bpush\b/, '').split(/&&|\|\||[;|\n]/)[0];
  const args = after.trim().split(/\s+/).filter((a) => a && !a.startsWith('-'));
  const ref = args[1]?.replace(/^\+/, '').split(':').pop();
  return ref && ref !== 'HEAD' && /^[\w./-]+$/.test(ref) ? ref.replace(/^refs\/heads\//, '') : null;
}

function truncate(text) {
  if (!text) return '';
  return text.length > TEXT_PREVIEW_LEN ? `${text.slice(0, TEXT_PREVIEW_LEN)}…` : text;
}

export function summarizeToolInput(block) {
  const input = block.input || {};
  if (typeof input.command === 'string') return truncate(input.command);
  if (typeof input.file_path === 'string') return input.file_path;
  if (typeof input.path === 'string') return input.path;
  if (typeof input.prompt === 'string') return truncate(input.prompt);
  return '';
}

function processLine(entry, summary, prices) {
  if (!entry || typeof entry.type !== 'string') return;
  if (entry.type === 'ai-title') {
    if (entry.aiTitle) summary.title = entry.aiTitle;
    return;
  }
  if (CONTROL_TYPES.has(entry.type)) return;
  if (entry.type !== 'assistant' && entry.type !== 'user' && entry.type !== 'system') return;

  if (entry.timestamp) {
    const ts = new Date(entry.timestamp);
    if (!summary.firstTimestamp || ts < summary.firstTimestamp) summary.firstTimestamp = ts;
    if (!summary.lastTimestamp || ts > summary.lastTimestamp) summary.lastTimestamp = ts;
  }
  if (entry.cwd) summary.cwd = entry.cwd;
  if (entry.gitBranch) summary.gitBranch = entry.gitBranch;

  const isSidechain = !!entry.isSidechain;
  if (isSidechain) summary.sidechainCount++;
  if (entry.type === 'user' && !isSidechain) trackReviewCommands(entry, summary);
  trackTurn(entry, summary);

  const message = entry.message;
  if (entry.type === 'assistant' && message?.model && message?.usage) {
    summary.models.add(message.model);
    const usage = message.usage;
    const cost = costForUsage(message.model, usage, prices);
    const target = isSidechain ? summary.subagentUsage : summary.usage;
    target.input += usage.input_tokens || 0;
    target.output += usage.output_tokens || 0;
    target.cacheWrite += usage.cache_creation_input_tokens || 0;
    target.cacheRead += usage.cache_read_input_tokens || 0;
    target.thinkingTokens += usage.output_tokens_details?.thinking_tokens || 0;

    if (cost === null) {
      summary.costByModelKnown = false;
    } else if (isSidechain) {
      summary.subagentCostUsd += cost;
    } else {
      summary.costUsd += cost;
    }
  }

  if (!Array.isArray(message?.content)) return;

  for (const block of message.content) {
    if (block.type === 'tool_use') {
      summary.toolCounts[block.name] = (summary.toolCounts[block.name] || 0) + 1;
      if (READ_TOOLS.has(block.name)) {
        const filePathArg = block.input?.file_path || block.input?.path;
        if (filePathArg) {
          summary.fileReads.set(filePathArg, (summary.fileReads.get(filePathArg) || 0) + 1);
        }
      }
      summary.timeline.push({
        ts: entry.timestamp,
        kind: isSidechain ? 'subagent-tool' : 'tool',
        name: block.name,
        detail: summarizeToolInput(block),
      });
      summary.lastAction = `${isSidechain ? 'subagente: ' : ''}tool ${block.name}`;
    } else if (block.type === 'tool_result') {
      if (block.is_error) summary.toolErrors++;
    } else if (block.type === 'thinking') {
      summary.timeline.push({ ts: entry.timestamp, kind: isSidechain ? 'subagent-thinking' : 'thinking', detail: '' });
      summary.lastAction = isSidechain ? 'subagente pensando' : 'pensando';
    } else if (block.type === 'text' && typeof block.text === 'string') {
      summary.timeline.push({
        ts: entry.timestamp,
        kind: isSidechain ? 'subagent-text' : 'text',
        detail: truncate(block.text),
      });
      if (!isSidechain) summary.lastAction = 'respuesta';
    }
  }
}

// Recorrer las sesiones por la ruta de red de WSL cuesta ~1 s y bloquea el servidor; la lista
// de sesiones (cada 2 s) y las reviews en curso (cada 5 s) comparten la ultima lectura si es de
// hace menos de esto, en vez de repetirla.
const REFRESH_REUSE_MS = 1500;
let lastRefreshAt = 0;

function refreshSessions(config) {
  if (Date.now() - lastRefreshAt < REFRESH_REUSE_MS) return;
  lastRefreshAt = Date.now();
  matchers ??= reviewConfigsByKind(config).map(({ kind, review }) => ({ kind, ...reviewMatcher(review) }));
  const discovered = listSessionFiles(config.sources);
  for (const info of discovered) {
    let state = fileStates.get(info.filePath);
    if (!state) {
      state = { offset: 0, summary: createEmptySummary(info) };
      fileStates.set(info.filePath, state);
    }

    const { lines, newOffset } = readNewLines(info.filePath, state.offset);
    state.offset = newOffset;
    for (const line of lines) {
      const entry = parseLine(line);
      if (entry) processLine(entry, state.summary, config.prices);
    }

    try {
      state.summary.mtimeMs = fs.statSync(info.filePath).mtimeMs;
    } catch {
      // el fichero pudo desaparecer entre el listado y el stat; se reintenta en el proximo ciclo
    }
  }
}

function reReadFileCount(summary) {
  let repeated = 0;
  for (const count of summary.fileReads.values()) {
    if (count > 1) repeated++;
  }
  return repeated;
}

function toApiSummary(summary, now, activeThresholdSeconds) {
  const totalCostUsd = summary.costUsd + summary.subagentCostUsd;
  // El mtime del fichero puede ir desincronizado en montajes WSL (9p via wsl.localhost
  // cachea/retoca mtime sin relacion con el ultimo mensaje real). El timestamp del
  // ultimo evento parseado del propio .jsonl es la fuente de verdad para "ultima actividad".
  const lastActivityMs = summary.lastTimestamp ? summary.lastTimestamp.getTime() : summary.mtimeMs;
  const openedAtMs = summary.firstTimestamp ? summary.firstTimestamp.getTime() : null;
  return {
    id: summary.sessionId,
    sourceLabel: summary.sourceLabel,
    projectFolder: summary.projectFolder,
    title: summary.title,
    cwd: summary.cwd,
    gitBranch: summary.gitBranch,
    state: now - lastActivityMs < activeThresholdSeconds * 1000 ? 'active' : 'idle',
    models: [...summary.models],
    costUsd: summary.costUsd,
    subagentCostUsd: summary.subagentCostUsd,
    totalCostUsd,
    costByModelKnown: summary.costByModelKnown,
    tokens: summary.usage,
    subagentTokens: summary.subagentUsage,
    sidechainCount: summary.sidechainCount,
    toolCounts: summary.toolCounts,
    toolErrors: summary.toolErrors,
    repeatedFileReads: reReadFileCount(summary),
    lastAction: summary.lastAction,
    openedAtMs,
    lastActivityMs,
  };
}

export function getSessionSummaries(config) {
  refreshSessions(config);
  const now = Date.now();
  const list = [];
  for (const state of fileStates.values()) {
    list.push(toApiSummary(state.summary, now, config.activeThresholdSeconds));
  }
  list.sort((a, b) => b.lastActivityMs - a.lastActivityMs);
  return list;
}

// Sesion de una pestaña de Orca: la mas reciente con ese titulo en esa carpeta. Primero mira lo ya
// leido (instantaneo: las reviews releen cada 5 s); solo si no esta vuelve a recorrer las sesiones
export function findSessionByTitle(title, where, config) {
  const find = () => {
    let best = null;
    for (const state of fileStates.values()) {
      const s = state.summary;
      const cwd = String(s.cwd || '').replace(/\\/g, '/');
      if (s.title !== title || !(cwd === where || cwd.startsWith(`${where}/`))) continue;
      const last = Math.max(s.lastTimestamp?.getTime() || 0, s.mtimeMs || 0);
      if (!best || last > best.last) best = { id: s.sessionId, last };
    }
    return best?.id || null;
  };
  const found = find();
  if (found) return found;
  refreshSessions(config);
  return find();
}

export function getSessionDetail(sessionId, config) {
  refreshSessions(config);
  const now = Date.now();
  for (const state of fileStates.values()) {
    if (state.summary.sessionId === sessionId) {
      return {
        ...toApiSummary(state.summary, now, config.activeThresholdSeconds),
        timeline: state.summary.timeline,
      };
    }
  }
  return null;
}

// Borra el .jsonl de la sesion en disco. Solo borra si el fichero cae dentro de una de
// las fuentes configuradas (defensa contra un id manipulado que apunte fuera).
export function deleteSession(sessionId, config) {
  refreshSessions(config);
  for (const [filePath, state] of fileStates.entries()) {
    if (state.summary.sessionId !== sessionId) continue;

    const resolvedFile = path.resolve(filePath).toLowerCase();
    const isUnderSource = config.sources.some((source) => {
      const resolvedSource = path.resolve(source.path).toLowerCase();
      return resolvedFile.startsWith(resolvedSource + path.sep) || resolvedFile === resolvedSource;
    });
    if (!isUnderSource) {
      throw new Error('la ruta de la sesion no cae dentro de las fuentes configuradas');
    }

    fs.unlinkSync(filePath);
    fileStates.delete(filePath);
    return true;
  }
  return false;
}

// ---- Reviews en curso (pestaña Repo) ----
// Una review esta "en curso" si una sesion de Claude lanzo el prompt de review ("review.prompt" en
// config.json, por defecto "/review <PR>") (no --headless: esas
// son del vigilante automatico, otra historia) y no se ha abandonado. Fases:
//   analyzing: el workflow de review (motor multi-agente) sigue trabajando, o la sesion ha
//              escrito hace muy poco
//   waiting:   el analisis ha terminado y la sesion esta parada: te espera para aprobar
// Si la sesion se ha cerrado (su proceso ya no existe), deja de estar en curso.
// Que ya la has enviado lo decide el navegador (ve tu review en GitHub, posterior al /review).

const ACTIVE_MS = 3 * 60 * 1000;          // sin saber de quien es el turno: ha escrito hace menos de esto = trabajando
const BUSY_STALE_MS = 30 * 60 * 1000;     // "trabajando" sin escribir nada en 30 min: algo se colgo, te espera
const ABANDONED_MS = 60 * 60 * 1000;      // sin moverse mas de esto (y sin workflow vivo): abandonada
const WORKFLOW_STALE_MS = 3 * 60 * 60 * 1000; // un workflow "en marcha" sin tocarse en 3 h: muerto
const FINISHED_WORKFLOW = /^(completed|failed|cancell?ed|killed|error|aborted)$/i;

// Ruta de cada repo tal como aparece en las sesiones (Linux en WSL), para saber de que repo es
// cada review: por el cwd de la sesion o por la carpeta de la skill que se cargo
function repoBases(config) {
  return (config.repos || []).map((repo) => ({
    label: repo.label,
    base: (parseWslPath(repo.path)?.linuxPath || repo.path.replace(/\\/g, '/')).replace(/\/+$/, ''),
  }));
}

// Estado del workflow mas reciente lanzado desde la sesion tras el /review: el fichero
// <sesion>/workflows/wf_*.json lleva "status" (completed/failed al acabar) y se toca al avanzar
function workflowState(sessionFile, since) {
  const dir = path.join(sessionFile.slice(0, -'.jsonl'.length), 'workflows');
  let newest = null;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const full = path.join(dir, name);
      const mtimeMs = fs.statSync(full).mtimeMs;
      if (mtimeMs < since - 60 * 1000) continue;
      if (!newest || mtimeMs > newest.mtimeMs) newest = { full, mtimeMs };
    }
  } catch {
    return null; // sin carpeta de workflows: todavia no se ha lanzado
  }
  if (!newest) return null;
  let status = null;
  try {
    status = fs.readFileSync(newest.full, 'utf8').match(/"status":"([a-z_]+)"/)?.[1] || null;
  } catch {
    // a medio escribir: se vuelve a mirar en la siguiente consulta
  }
  return { running: !status || !FINISHED_WORKFLOW.test(status), mtimeMs: newest.mtimeMs };
}

// ---- Que sesiones siguen vivas ----
// Claude Code mantiene en ~/.claude/sessions/<pid>.json un registro de cada sesion: pid,
// sessionId y procStart (cuando arranco el proceso). Si ese proceso ya no existe, la sesion se
// cerro: sin esto, una sesion cerrada y una parada esperando tu OK se ven igual (ninguna escribe).
// Quedan ficheros de procesos muertos, por eso se compara procStart con /proc/<pid>/stat (un pid
// reutilizado por otro proceso tendria otro arranque). Los ficheros no cambian: se cachean.
const registryCache = new Map(); // ruta del fichero -> { pid, sessionId, procStart } | null

function readRegistry(sessionsDir) {
  let names;
  try {
    names = fs.readdirSync(sessionsDir).filter((n) => n.endsWith('.json'));
  } catch {
    return null; // sin registro (otra version de Claude, o fuente de Windows): no se sabe
  }
  const bySession = new Map();
  const present = new Set();
  for (const name of names) {
    const full = path.join(sessionsDir, name);
    present.add(full);
    if (!registryCache.has(full)) {
      try {
        const reg = JSON.parse(fs.readFileSync(full, 'utf8'));
        registryCache.set(full, reg.sessionId && reg.pid ? { pid: reg.pid, sessionId: reg.sessionId, procStart: String(reg.procStart ?? '') } : null);
      } catch {
        continue; // a medio escribir: se reintenta en la siguiente consulta
      }
    }
    const reg = registryCache.get(full);
    if (reg) bySession.set(reg.sessionId, reg);
  }
  for (const key of registryCache.keys()) if (key.startsWith(sessionsDir) && !present.has(key)) registryCache.delete(key);
  return bySession;
}

// /proc/<pid>/stat: el campo 22 es el arranque del proceso; el nombre va entre parentesis
function processAlive(procRoot, reg) {
  try {
    const stat = fs.readFileSync(path.join(procRoot, 'proc', String(reg.pid), 'stat'), 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] === reg.procStart;
  } catch {
    return false;
  }
}

// Listar el registro por la ruta de red cuesta (cientos de ficheros): se reutiliza el ultimo
// listado hasta 30 s, salvo que se busque una sesion que no esta en el (recien abierta).
const REGISTRY_TTL_MS = 30 * 1000;
const registryBySource = new Map(); // source.label -> { registry, readAt }

function sourceRegistry(source, force) {
  const sessionsDir = path.join(path.dirname(source.path), 'sessions');
  const cached = registryBySource.get(source.label);
  if (cached && !force && Date.now() - cached.readAt < REGISTRY_TTL_MS) return cached.registry;
  const registry = readRegistry(sessionsDir);
  registryBySource.set(source.label, { registry, readAt: Date.now() });
  return registry;
}

// Por fuente de sesiones (WSL o Linux nativo): su registro y la raiz de su /proc. Devuelve una
// funcion que, para una sesion, dice true (viva) / false (cerrada) / null (no se puede saber)
function livenessChecker(config) {
  const sources = new Map();
  for (const source of config.sources) {
    const wsl = parseWslPath(source.path);
    if (wsl) sources.set(source.label, { source, procRoot: `\\\\wsl.localhost\\${wsl.distro}` });
    else if (process.platform === 'linux') sources.set(source.label, { source, procRoot: '/' });
    // Windows y Mac nativos: sin /proc que mirar -> null
  }
  return (summary) => {
    const src = sources.get(summary.sourceLabel);
    if (!src) return null;
    let registry = sourceRegistry(src.source, false);
    if (!registry) return null; // sin registro (otra version de Claude): no se sabe
    if (!registry.has(summary.sessionId)) registry = sourceRegistry(src.source, true) || registry;
    const reg = registry.get(summary.sessionId);
    return reg ? processAlive(src.procRoot, reg) : false;
  };
}

// Fase de la review. Manda de quien es el turno (lo mismo que ve el chat): si Claude ha terminado
// de contestar, te espera aunque acabe de escribir (antes se esperaban 3 min y seguia girando).
// Trabajando de verdad (una herramienta larga, un push) sigue girando aunque no escriba nada. El
// motor de review (workflow) cuenta como trabajando aunque la sesion este parada.
function reviewPhase(turn, wfAlive, sinceWrite) {
  if (wfAlive) return 'analyzing';
  if (turn === 'idle') return 'waiting';
  if (turn === 'busy') return sinceWrite < BUSY_STALE_MS ? 'analyzing' : 'waiting';
  return sinceWrite < ACTIVE_MS ? 'analyzing' : 'waiting';
}

export function getReviewActivity(config) {
  refreshSessions(config);
  const now = Date.now();
  const bases = repoBases(config);
  const isAlive = livenessChecker(config);
  const latest = new Map(); // "repo#pr" -> la review mas reciente de esa PR

  for (const [filePath, state] of fileStates) {
    const s = state.summary;
    const cmd = [...s.reviewCommands].reverse().find((c) => !c.headless);
    if (!cmd) continue;
    if (now - cmd.at > 24 * 60 * 60 * 1000) continue; // de hace mas de un dia: ni se mira

    const places = [s.cwd || '', ...s.skillDirs].map((p) => p.replace(/\\/g, '/'));
    const repo = bases.find(({ base }) => places.some((p) => p === base || p.startsWith(`${base}/`) || p.startsWith(`${base}-`)));
    if (!repo) continue;

    // sesion cerrada: la review ya no esta en curso (aunque no llegara a enviarse)
    const alive = isAlive(s);
    if (alive === false) continue;

    const sessionLast = Math.max(s.lastTimestamp?.getTime() || 0, s.mtimeMs || 0);
    const wf = workflowState(filePath, cmd.at);
    const wfAlive = wf?.running && now - wf.mtimeMs < WORKFLOW_STALE_MS;
    const lastActivity = Math.max(sessionLast, wf?.mtimeMs || 0);
    // viva y parada = te espera de verdad. Solo si no se puede saber si esta viva se aplica el
    // respaldo de darla por abandonada tras 1 h sin moverse
    if (alive === null && !wfAlive && now - lastActivity > ABANDONED_MS) continue;

    const entry = {
      repoLabel: repo.label,
      pr: cmd.pr,
      kind: cmd.kind || 'review', // review (PR de otro), self, comments o apply (mis PRs)
      sessionId: s.sessionId,
      title: s.title,
      startedAt: cmd.at,
      phase: reviewPhase(s.turn, wfAlive, now - sessionLast),
      lastActivityMs: lastActivity,
    };
    const key = `${repo.label}#${cmd.pr}`;
    if (!latest.has(key) || latest.get(key).startedAt < entry.startedAt) latest.set(key, entry);
  }
  return [...latest.values()];
}

// ---- Sesiones fijadas a una PR (pestaña elegida en "Ya abiertas en Orca") ----
// Su fase sale igual que la de una review (de quien es el turno). alive: false = la pestaña se
// cerro (la sesion ya no corre). Se lee de lo ya cargado por getReviewActivity.
export function getSessionStates(ids, config) {
  if (!ids?.length) return [];
  const now = Date.now();
  const isAlive = livenessChecker(config);
  const out = [];
  for (const [filePath, state] of fileStates) {
    const s = state.summary;
    if (!ids.includes(s.sessionId)) continue;
    const sessionLast = Math.max(s.lastTimestamp?.getTime() || 0, s.mtimeMs || 0);
    out.push({
      sessionId: s.sessionId, title: s.title || null, alive: isAlive(s), filePath,
      phase: reviewPhase(s.turn, false, now - sessionLast), lastActivityMs: sessionLast,
    });
  }
  return out;
}

// ---- Pushes en marcha (pestaña Repo) ----
// Cualquier sesion de Claude viva (review o no) que este ejecutando ahora mismo un "git push" en
// un repo configurado: la tarjeta de la PR de esa rama lo enseña. Se lee de lo ya cargado por
// getReviewActivity (no recorre las sesiones otra vez). Un push de mas de 10 min se da por colgado.
const PUSH_STALE_MS = 10 * 60 * 1000;
const BG_PUSH_STALE_MS = 30 * 60 * 1000; // en segundo plano (con pre-push largo): mas margen
export function getPushActivity(config) {
  const now = Date.now();
  const bases = repoBases(config);
  const isAlive = livenessChecker(config);
  const out = [];
  for (const state of fileStates.values()) {
    const s = state.summary;
    if (!s.push || now - s.push.at > (s.push.taskId ? BG_PUSH_STALE_MS : PUSH_STALE_MS)) continue;
    const cwd = (s.cwd || '').replace(/\\/g, '/');
    const repo = bases.find(({ base }) => cwd === base || cwd.startsWith(`${base}/`) || cwd.startsWith(`${base}-`));
    const branch = s.push.branch || s.gitBranch;
    if (!repo || !branch || isAlive(s) === false) continue;
    out.push({ repoLabel: repo.label, branch, startedAt: s.push.at, sessionId: s.sessionId, title: s.title || null });
  }
  return out;
}

// Ruta del .jsonl de una sesion (para el chat de la review), o null si no se conoce
// (sin releer todas las sesiones si ya se conoce: el chat lo pide cada 1,5 s)
export function sessionFilePath(sessionId, config) {
  const find = () => [...fileStates].find(([, state]) => state.summary.sessionId === sessionId)?.[0] || null;
  const known = find();
  if (known) return known;
  refreshSessions(config);
  return find();
}
