import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PRICES } from './pricing.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CONFIG_PATH = path.join(ROOT, 'config.json');

// ---- Valores por defecto ----
// config.json solo tiene que decir lo que cambia en tu maquina: todo lo demas sale de aqui. Asi la
// config minima de alguien nuevo es la lista de sus repos, y los precios o la lista de bots se
// actualizan con un "git pull" en vez de copiandolos a mano.
const DEFAULTS = {
  // donde guarda Claude Code las sesiones en esta maquina (Windows, Mac y Linux: el mismo sitio)
  sources: [{ label: 'local', path: '~/.claude/projects' }],
  repos: [],
  port: 7878,
  activeThresholdSeconds: 14400,
  orca: {
    // null = buscarlo en la ruta tipica de cada sistema y, si no, "orca" en el PATH
    cli: null,
    // entorno de Orca donde viven los repos de WSL ("orca environment list"). Desde que Orca mueve
    // WSL a un servidor aparte, sus carpetas y terminales solo existen con --environment <nombre>.
    // null = no pasarlo (Orca antiguo, que veia WSL como un repo mas)
    wslEnvironment: 'wsl',
  },
  review: {
    // lo que se ejecuta en la pestaña de Orca al pulsar "Revisar": <command> <args...> "<prompt>"
    // --dangerously-skip-permissions: Claude ejecuta comandos sin pedir permiso (si no, la review
    // se queda parada en el primero). Enviar la review sigue necesitando tu OK: lo exige la skill
    command: 'claude',
    args: ['--dangerously-skip-permissions'],
    // {pr} es el numero de la PR. Con "/algo" se lanza esa skill/comando de Claude
    prompt: '/review {pr}',
  },
  // Otros botones que abren a Claude en Orca (ver EXTRA_PROMPTS). En config.json cada uno es un
  // texto (el prompt) o un objeto como "review"; lo que no pongas (command, args) sale de "review"
  selfReview: {
    // la 🔍 de "Mis PRs"
    prompt: 'Haz una autorrevisión de mi PR {pr}: busca bugs y lo que mejorarías antes de pedir review, y proponme los cambios. No publiques nada en GitHub sin mi OK.',
  },
  reviewComments: {
    // "Revisar Comentarios" (en el worktree de la rama): explica y opina, no toca nada hasta tu OK
    prompt: 'Lee todos los comentarios y reviews de la PR {pr} con gh, incluidos los hilos en el código. Para cada uno explícame qué pide y por qué, y dime si aplicarías el cambio o no y por qué. No toques el código todavía: espera a que te diga qué cambios aplicar. Cuando te lo diga, aplícalos en este worktree y haz commit. Antes del push, explícame en el chat qué has cambiado en cada punto; después haz push a la rama de la PR. Después del push, responde en GitHub a cada comentario en línea del código que hayas aplicado, en su propio hilo: explica en una o dos frases qué has cambiado e incluye el hash corto del commit. No respondas a los que no hayas aplicado.',
  },
  applyComments: {
    // "Aplicar Cambios" (en el worktree de la rama): lo mismo sin preguntar, y lo sube
    prompt: 'Lee todos los comentarios y reviews de la PR {pr} con gh, incluidos los hilos en el código. Aplica en este worktree los cambios que piden y haz commit. Antes del push, resúmeme en el chat qué has cambiado y qué has dejado sin aplicar y por qué; después haz push a la rama de la PR. Después del push, responde en GitHub a cada comentario en línea del código que hayas aplicado, en su propio hilo: explica en una o dos frases qué has cambiado e incluye el hash corto del commit. No respondas a los que no hayas aplicado.',
  },
  resolveTask: {
    // ▶ de las issues asignadas a mi (no use cases) que aun no tienen worktree: empezar a hacerla
    prompt: '/resolve-task {pr}',
  },
  agent: {
    // 🤖 Abrir agente (ventana de una PR mia con review): Claude libre, en el worktree de la rama,
    // que se pone en contexto y espera a que le digas que hacer
    prompt: 'Ponte en contexto con la PR {pr} usando gh: descripción, cambios, comentarios y reviews. Resúmemelo en pocas líneas y espera a que te diga qué hacer. No toques código ni publiques nada en GitHub hasta entonces.',
  },
  resolveTaskNoPr: {
    // "Sin PR" junto al ▶: lo mismo, pero para antes del push y de crear la PR
    prompt: '/resolve-task {pr} con un cambio: haz la implementación y todas las verificaciones como siempre, pero PARA justo antes de subir nada. No hagas push ni crees la PR. Puedes dejar el trabajo en commits locales en el worktree. Al terminar, resúmeme qué has hecho, cómo lo has verificado y qué faltaría para abrir la PR.',
  },
  github: {
    // autores que no cuentan como personas (comentarios, color de la PR, avisos): un login que
    // termine en "[bot]" o que contenga alguno de estos textos (sin distinguir mayusculas)
    bots: ['copilot', 'dependabot', 'github-actions'],
    // campo del tablero de GitHub Projects con el estado de la issue, y los valores que bloquean
    statusField: 'Status',
    blockedStatuses: ['Blocked'],
  },
};

// Nombre en config.json -> nombre en config. Con "review", son los prompts que klawMo reconoce
// como "Claude trabajando en esta PR" (borde animado, chat)
const EXTRA_PROMPTS = {
  'self-review': 'selfReview',
  'review-comments': 'reviewComments',
  'apply-comments': 'applyComments',
};

// Prompts que solo lanzan una sesion (no cuentan como "Claude revisando esta PR")
const LAUNCH_PROMPTS = {
  'resolve-task': 'resolveTask',
  'resolve-task-no-pr': 'resolveTaskNoPr',
  agent: 'agent',
};
const ALL_PROMPTS = { ...EXTRA_PROMPTS, ...LAUNCH_PROMPTS };

export const reviewConfigs = (config) => [config.review, ...Object.values(EXTRA_PROMPTS).map((key) => config[key])];

// Lo mismo con el tipo de sesion, para pintarla distinto en la tarjeta: review (PR de otro),
// self (autorrevision), comments (revisar comentarios) y apply (aplicar cambios)
const REVIEW_KINDS = { review: 'review', selfReview: 'self', reviewComments: 'comments', applyComments: 'apply' };
export const reviewConfigsByKind = (config) => ['review', ...Object.values(EXTRA_PROMPTS)]
  .map((key) => ({ kind: REVIEW_KINDS[key] || 'review', review: config[key] }));

function fail(message) {
  console.error(`config.json: ${message}`);
  process.exit(1);
}

// "~", "${VAR}" y "%VAR%" en las rutas: el mismo config.example.json vale en cualquier maquina
export function expandPath(p) {
  return path.normalize(String(p)
    .replace(/^~(?=$|[\\/])/, os.homedir())
    .replace(/\$\{(\w+)\}|%(\w+)%/g, (all, a, b) => process.env[a || b] ?? all));
}

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringList = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s.length > 0);

function checkEntries(list, name) {
  if (!Array.isArray(list)) fail(`"${name}" debe ser un array de { label, path }.`);
  for (const entry of list) {
    if (!entry?.label || !entry?.path) fail(`cada entrada de "${name}" necesita "label" y "path".`);
  }
  return list.map((entry) => ({ ...entry, path: expandPath(entry.path) }));
}

// Lo que se pasa por la shell de la pestaña de Orca va entre comillas dobles: sin caracteres que
// la shell interprete dentro de ellas, para que lo que escribas sea exactamente lo que llega
const SHELL_UNSAFE = /["`$\\\r\n]/;

function checkReview(review, name = 'review') {
  if (typeof review.command !== 'string' || !review.command.trim()) fail(`"${name}.command" debe ser un texto (p. ej. "claude").`);
  if (!isStringList(review.args)) fail(`"${name}.args" debe ser un array de textos.`);
  if (typeof review.prompt !== 'string' || review.prompt.split('{pr}').length !== 2) {
    fail(`"${name}.prompt" debe ser un texto con {pr} una vez (p. ej. "/review {pr}").`);
  }
  if ([review.command, ...review.args, review.prompt].some((s) => SHELL_UNSAFE.test(s))) {
    fail(`"${name}" no puede llevar comillas dobles, \`, $, \\ ni saltos de línea.`);
  }
}

function checkGithub(github) {
  if (!isStringList(github.bots)) fail('"github.bots" debe ser un array de textos.');
  if (typeof github.statusField !== 'string' || !github.statusField) fail('"github.statusField" debe ser un texto.');
  if (!isStringList(github.blockedStatuses)) fail('"github.blockedStatuses" debe ser un array de textos.');
}

let loaded = null;

export function loadConfig() {
  if (loaded) return loaded;

  let user = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      user = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch (err) {
      fail(`no es JSON válido: ${err.message}`);
    }
    if (!isPlainObject(user)) fail('debe ser un objeto JSON.');
  } else {
    console.warn('[klawMo] no hay config.json: se usan los valores por defecto (sin repos).');
    console.warn('[klawMo] copia config.example.json a config.json para añadir los tuyos.');
  }

  for (const key of ['orca', 'review', 'github', 'prices']) {
    if (user[key] !== undefined && !isPlainObject(user[key])) fail(`"${key}" debe ser un objeto.`);
  }
  const review = { ...DEFAULTS.review, ...user.review };
  const userRest = { ...user };
  const extra = {};
  for (const [jsonKey, key] of Object.entries(ALL_PROMPTS)) {
    const value = user[jsonKey];
    if (value !== undefined && typeof value !== 'string' && !isPlainObject(value)) {
      fail(`"${jsonKey}" debe ser un texto (el prompt, con {pr}) o un objeto como "review".`);
    }
    delete userRest[jsonKey];
    extra[key] = {
      command: review.command,
      args: review.args,
      ...DEFAULTS[key],
      ...(typeof value === 'string' ? { prompt: value } : value),
    };
  }

  const config = {
    ...DEFAULTS,
    ...userRest,
    orca: { ...DEFAULTS.orca, ...user.orca },
    review,
    ...extra,
    github: { ...DEFAULTS.github, ...user.github },
    // los de config.json se suman a los de serie (y mandan si coincide el modelo)
    prices: { ...DEFAULT_PRICES, ...user.prices },
  };
  // "orcaCli" suelto es como se llamaba antes: se sigue aceptando
  if (user.orcaCli && !user.orca?.cli) config.orca.cli = user.orcaCli;
  delete config.orcaCli;
  if (config.orca.cli) config.orca.cli = expandPath(config.orca.cli);
  const wslEnv = config.orca.wslEnvironment;
  if (wslEnv !== null && (typeof wslEnv !== 'string' || !wslEnv.trim())) fail('"orca.wslEnvironment" debe ser un texto (p. ej. "wsl") o null.');

  config.sources = checkEntries(config.sources, 'sources');
  if (config.sources.length === 0) fail('"sources" no puede estar vacío.');
  config.repos = checkEntries(config.repos, 'repos');
  if (typeof config.port !== 'number') fail('"port" debe ser un número.');
  if (typeof config.activeThresholdSeconds !== 'number') fail('"activeThresholdSeconds" debe ser un número.');
  checkReview(config.review);
  for (const [jsonKey, key] of Object.entries(ALL_PROMPTS)) checkReview(config[key], jsonKey);
  checkGithub(config.github);

  loaded = config;
  return config;
}

// ---- Prompt de la review ----
// El mismo texto que se manda a Claude sirve para reconocer despues las reviews en curso (en las
// sesiones y en las pestañas de Orca): si alguien cambia el prompt, la deteccion cambia con el.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// el prompt escapado, con los espacios flexibles y {pr} sustituido por "pr" (que ya es regex)
const promptPattern = (text, pr) => text.trim().split('{pr}').map((part) => escapeRe(part).replace(/\s+/g, '\\s+')).join(pr);

export function reviewPrompt(review, pr) {
  return review.prompt.replace('{pr}', String(pr));
}

// Para leer los .jsonl de las sesiones. Un "/comando args" Claude Code lo guarda como
// <command-name>/comando</command-name><command-args>args</command-args>; un texto normal, tal cual.
//   command: nombre del comando ("/review") o null si el prompt es texto normal
//   argsRe:  los argumentos (o el texto entero) -> numero de PR en el grupo 1
export function reviewMatcher(review) {
  const prompt = review.prompt.trim();
  const slash = prompt.match(/^(\/\S+)\s*(.*)$/s);
  const rest = slash ? slash[2] : prompt;
  return {
    command: slash ? slash[1] : null,
    argsRe: new RegExp(`^\\s*${promptPattern(rest, '#?(\\d+)')}`),
  };
}

// Para reconocer la review de una PR concreta en lo que muestra una terminal de Orca
export function reviewTextRe(review, pr) {
  return new RegExp(`${promptPattern(review.prompt, `#?${Number(pr)}`)}(?!\\d)`);
}

// ---- Ficheros de estado ----
// Lo que klawMo guarda para si (token, cache de GitHub, pestañas de Orca de cada review) va en
// .klawmo/ (ignorada por git), no suelto en la raiz. Si queda un fichero de antes en la raiz, se
// mueve la primera vez.
const STATE_DIR = path.join(ROOT, '.klawmo');

export function statePath(name, legacyName) {
  const file = path.join(STATE_DIR, name);
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const legacy = legacyName && path.join(ROOT, legacyName);
    if (legacy && !fs.existsSync(file) && fs.existsSync(legacy)) fs.renameSync(legacy, file);
  } catch {
    // sin poder escribir: quien lo use ya trata el fallo al leer o guardar
  }
  return file;
}
