import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { execFileAsync, parseWslPath, runGit, runGh } from './exec.mjs';

function linesOf(output) {
  return output.split('\n').map((l) => l.trim()).filter(Boolean);
}

function currentBranch(repoPath) {
  try {
    return runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  } catch {
    return null;
  }
}

function defaultBranch(repoPath) {
  try {
    const ref = runGit(repoPath, ['symbolic-ref', 'refs/remotes/origin/HEAD']).trim();
    return ref.split('/').pop();
  } catch {
    for (const candidate of ['main', 'master']) {
      try {
        runGit(repoPath, ['rev-parse', '--verify', '--quiet', candidate]);
        return candidate;
      } catch {
        // no existe esa candidata, se prueba la siguiente
      }
    }
    return null;
  }
}

// Los issues que cierra una PR salen de las palabras clave de GitHub ("Fixes #123",
// "Closes #123", "Resolves #123"...) en su descripcion. "pr list --json" no expone un
// campo de issues vinculados en esta version de gh, asi que se parsea el body a mano.
const CLOSING_KEYWORD_RE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi;

function extractIssueNumbers(body) {
  if (!body) return [];
  const numbers = new Set();
  for (const match of body.matchAll(CLOSING_KEYWORD_RE)) numbers.add(Number(match[1]));
  return [...numbers];
}

// Un solo "gh pr list" por repo (en vez de uno por rama) y se cruza en local. gh lista de
// mas reciente a mas antigua: ante varias PRs con la misma rama de origen se queda la mas
// reciente.
async function loadPrs(repoPath) {
  const byHead = new Map();
  const byNumber = new Map();
  const out = await runGh(repoPath, ['pr', 'list', '--state', 'all', '--limit', '1000', '--json', 'number,headRefName,state,body,url']);
  for (const pr of JSON.parse(out)) {
    if (!byHead.has(pr.headRefName)) byHead.set(pr.headRefName, pr);
    byNumber.set(pr.number, pr);
  }
  return { byHead, byNumber };
}

// Ramas locales creadas para revisar una PR ("review/4475", "pr-4312", "pr-4380-review")
// llevan el numero de la PR en el nombre y no siguen a la rama remota de esa PR.
const PR_NUMBER_IN_NAME_RE = /^(?:review\/|pr-)(\d+)\b/;

function findPr(prs, name, upstream) {
  const upstreamBranch = upstream ? upstream.split('/').slice(1).join('/') : null;
  if (upstreamBranch && prs.byHead.has(upstreamBranch)) return prs.byHead.get(upstreamBranch);
  if (prs.byHead.has(name)) return prs.byHead.get(name);
  const m = name.match(PR_NUMBER_IN_NAME_RE);
  return m ? prs.byNumber.get(Number(m[1])) || null : null;
}

// Se lee directamente el reflog del ref (.git/logs/refs/heads/<rama>) en vez de invocar
// "git reflog": es un fichero de texto normal, tambien accesible via UNC en rutas WSL, y
// evita un spawn de proceso por cada rama. La primera linea es la mas antigua (fichero
// append-only) y de ahi sacamos cuando se creo/trajo la rama en local. Si el reflog ha
// expirado (gc.reflogExpire, 90 dias por defecto) no hay fichero y se devuelve null.
function broughtAtMs(repoPath, branch) {
  const logPath = path.join(repoPath, '.git', 'logs', 'refs', 'heads', ...branch.split('/'));
  try {
    const content = fs.readFileSync(logPath, 'utf8').trim();
    if (!content) return null;
    const firstLine = content.split('\n')[0];
    const match = firstLine.match(/\s(\d{9,})\s[+-]\d{4}\t/);
    if (!match) return null;
    return Number(match[1]) * 1000;
  } catch {
    return null;
  }
}

// Worktree donde esta abierta cada rama. Una rama que no esta en ningun worktree solo existe
// dentro de .git y no tiene carpeta propia. Por cada worktree:
//   gitPath: la ruta tal como la conoce git (Linux en WSL), para "git worktree remove"
//   winPath: la misma ruta usable desde esta maquina (abrir carpeta, fs, runGit -C); en WSL, la UNC
//   isMain:  el primero de la lista es siempre la carpeta principal del repo, que no se puede quitar
//   locked:  bloqueado con "git worktree lock"; quitarlo exigiria doble --force, no se ofrece
//   branch:  su rama, o null si esta en un commit suelto (detached)
function listWorktrees(repoPath) {
  const wsl = parseWslPath(repoPath);
  const result = [];
  let entry = null;
  let index = 0;
  for (const line of linesOf(runGit(repoPath, ['worktree', 'list', '--porcelain']))) {
    if (line.startsWith('worktree ')) {
      const gitPath = line.slice('worktree '.length);
      const winPath = wsl
        ? `\\\\wsl.localhost\\${wsl.distro}${gitPath.replace(/\//g, '\\')}`
        : path.normalize(gitPath);
      entry = { gitPath, winPath, isMain: index === 0, locked: false, branch: null };
      result.push(entry);
      index++;
    } else if (entry && (line === 'locked' || line.startsWith('locked '))) {
      entry.locked = true;
    } else if (entry && line.startsWith('branch refs/heads/')) {
      entry.branch = line.slice('branch refs/heads/'.length);
    }
  }
  return result;
}

function worktreeByBranch(repoPath) {
  return new Map(listWorktrees(repoPath).filter((wt) => wt.branch).map((wt) => [wt.branch, wt]));
}

// ---- De que repo es una carpeta, y en cual esta la rama de una PR ----
// Los worktrees pueden estar en cualquier sitio del disco y su rama local puede no llamarse como la
// de GitHub: manda lo que dice git (la lista de worktrees y el upstream de cada rama), no los nombres.
//   folders: carpetas de todos los worktrees
//   paths:   rama -> carpeta. Vale el nombre local y, si no hay ninguna que se llame asi, el de su
//            upstream (la rama de la PR). Si varios worktrees siguen a la misma, no se elige ninguno
//   remotes: rama local -> nombre de su upstream, sin el remoto
function readWorktrees(repo) {
  const worktrees = listWorktrees(repo.path);
  const remotes = new Map();
  for (const line of linesOf(runGit(repo.path, ['for-each-ref', '--format=%(refname:lstrip=2)%09%(upstream)', 'refs/heads/']))) {
    const [name, upstream = ''] = line.split('\t');
    const remote = upstream.match(/^refs\/remotes\/[^/]+\/(.+)$/)?.[1];
    if (remote) remotes.set(name, remote);
  }
  const paths = new Map(worktrees.filter((wt) => wt.branch).map((wt) => [wt.branch, wt.gitPath]));
  const byRemote = new Map(); // upstream -> carpeta, o null si hay mas de una
  for (const wt of worktrees) {
    const remote = remotes.get(wt.branch);
    // review/<pr>: worktrees de reviews, no donde se trabaja en la rama
    if (!remote || wt.branch.startsWith('review/')) continue;
    byRemote.set(remote, byRemote.has(remote) ? null : wt.gitPath);
  }
  for (const [remote, folder] of byRemote) if (folder && !paths.has(remote)) paths.set(remote, folder);
  return { folders: worktrees.map((wt) => wt.gitPath), paths, remotes };
}

// Se pregunta en cada sondeo (cada pocos segundos) y git es sincrono (~0,5 s en WSL): se guarda un minuto
const WORKTREES_TTL_MS = 60 * 1000;
const worktreesCache = new Map(); // repo.path -> { at, data }

function cachedWorktrees(repo) {
  const cached = worktreesCache.get(repo.path);
  if (cached && Date.now() - cached.at < WORKTREES_TTL_MS) return cached.data;
  let data;
  try { data = readWorktrees(repo); } catch { data = cached?.data || { folders: [], paths: new Map(), remotes: new Map() }; }
  worktreesCache.set(repo.path, { at: Date.now(), data });
  return data;
}

// Carpeta (ruta de git: Linux en WSL) donde esta abierta la rama de una PR, o null si no tiene
// worktree. Al momento, sin cache: decide donde se abre Claude
export function branchWorktreePath(repo, branch) {
  return readWorktrees(repo).paths.get(branch) || null;
}

// Lo mismo para todas las ramas a la vez: rama -> carpeta
export function worktreePaths(repo) {
  return cachedWorktrees(repo).paths;
}

// Nombre en GitHub de una rama local (el de su upstream, o el mismo si no tiene)
export function remoteBranchName(repo, branch) {
  return cachedWorktrees(repo).remotes.get(branch) || branch;
}

// Ruta del repo como sale en las sesiones y en Orca: Linux en WSL, y con "/" en Windows
export function repoBase(repo) {
  return (parseWslPath(repo.path)?.linuxPath || repo.path.replace(/\\/g, '/')).replace(/\/+$/, '');
}

// ¿Esta carpeta es del repo? La principal, una hermana "<repo>-algo" o cualquiera de sus worktrees
// (o algo dentro de ellas)
export function inRepo(repo, folder) {
  const where = String(folder || '').replace(/\\/g, '/');
  const base = repoBase(repo);
  const within = (dir) => where === dir || where.startsWith(`${dir}/`);
  return !!where && (within(base) || where.startsWith(`${base}-`) || cachedWorktrees(repo).folders.some(within));
}

// Worktree de la implementacion de una issue: las ramas se llaman "<tipo>/<issue>-slug"
// (feat/123-mi-cambio), "<issue>-slug" o "<algo>/issue-<issue>-..." (las que crean algunos
// agentes). null si no hay ninguno
export function issueWorktree(repo, number) {
  return issueWorktreeFinder(repo)(number);
}

// Lo mismo para muchas issues seguidas, preguntando a git una sola vez
export function issueWorktreeFinder(repo) {
  const worktrees = [...worktreeByBranch(repo.path)];
  return (number) => {
    const re = new RegExp(`(^|/)(issue-)?${Number(number)}(-|$)`);
    // review/<pr>: worktrees de reviews de PRs, no de implementar una issue
    const found = worktrees.find(([branch, wt]) => !wt.isMain && !branch.startsWith('review/') && re.test(branch));
    return found ? found[1].gitPath : null;
  };
}

function removableReason(wt) {
  if (!wt) return 'no tiene worktree';
  if (wt.isMain) return 'es la carpeta principal del repo';
  if (wt.locked) return 'el worktree está bloqueado (git worktree lock)';
  return null;
}

export function openBranchFolder(repo, branch) {
  const wt = worktreeByBranch(repo.path).get(branch);
  if (!wt) throw new Error('esa rama no está abierta en ninguna carpeta (no tiene worktree)');
  // explorer.exe devuelve codigo 1 aunque abra bien la ventana: no se espera su resultado
  spawn(FOLDER_OPENER[process.platform] || 'xdg-open', [wt.winPath], { detached: true, stdio: 'ignore' })
    .on('error', () => { /* sin explorador de archivos (p. ej. un Linux sin escritorio) */ })
    .unref();
}

// Con que se abre una carpeta en cada sistema (Linux: xdg-open)
const FOLDER_OPENER = { win32: 'explorer.exe', darwin: 'open' };

// "git branch -d" exige que la rama este fusionada en su upstream, o en HEAD si no tiene.
// Se replica esa misma regla para poder avisar ANTES de quitar el worktree, y no dejar el
// trabajo a medias (worktree borrado, rama no) si luego se cancela la confirmacion.
function isFullyMerged(repoPath, branch) {
  let target = 'HEAD';
  try {
    target = runGit(repoPath, ['rev-parse', '--abbrev-ref', `${branch}@{upstream}`]).trim();
  } catch {
    // sin upstream: git compara con HEAD
  }
  try {
    runGit(repoPath, ['merge-base', '--is-ancestor', branch, target]);
    return true;
  } catch {
    return false;
  }
}

// Quita el worktree de una rama y despues la rama. Sin force, primero comprueba los dos
// riesgos (ficheros sin commitear en el worktree, rama no fusionada) y si hay alguno no
// toca nada y los devuelve para que el usuario confirme. Con force, quita el worktree con
// --force y la rama con -D. Al final, "worktree prune" limpia metadatos colgados.
export function removeWorktreeAndBranch(repo, branch, force) {
  const wt = worktreeByBranch(repo.path).get(branch);
  const reason = removableReason(wt);
  if (reason) throw new Error(`no se puede quitar el worktree: ${reason}`);

  const dirtyFiles = linesOf(runGit(wt.winPath, ['status', '--porcelain']));
  const notMerged = !isFullyMerged(repo.path, branch);
  if (!force && (dirtyFiles.length > 0 || notMerged)) {
    return { ok: false, needsConfirm: true, dirtyFiles, notMerged };
  }

  runGit(repo.path, ['worktree', 'remove', ...(force ? ['--force'] : []), wt.gitPath]);
  try {
    runGit(repo.path, ['worktree', 'prune']);
  } catch {
    // limpieza oportunista: si falla no afecta a lo ya borrado
  }
  try {
    runGit(repo.path, ['branch', force ? '-D' : '-d', branch]);
  } catch (err) {
    const detail = String(err.stderr || err.message || '').trim().split('\n')[0];
    throw new Error(`el worktree se ha quitado, pero la rama no se ha podido borrar (${detail}). Puedes borrarla ahora con la papelera.`);
  }
  return { ok: true };
}

// Tamano en disco de los worktrees que se pueden quitar, como { [rama]: bytes }. Lento con
// node_modules dentro (segundos), por eso va aparte y es asincrono, como las PRs.
async function folderBytes(repoPath, wt) {
  const wsl = parseWslPath(repoPath);
  if (wsl) {
    // -k = espacio real ocupado en disco (lo que se libera), no la suma de tamanos de fichero
    const { stdout } = await execFileAsync('wsl.exe', ['-d', wsl.distro, '--exec', 'du', '-sk', wt.gitPath], { encoding: 'utf8' });
    return Number(stdout.split('\t')[0]) * 1024;
  }
  let total = 0;
  const walk = async (dir) => {
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) total += (await fs.promises.stat(full)).size;
    }
  };
  await walk(wt.winPath);
  return total;
}

export async function getAllWorktreeSizes(config) {
  return Promise.all((config.repos || []).map(async (repo) => {
    const sizes = {};
    try {
      const removable = [...worktreeByBranch(repo.path)].filter(([, wt]) => !removableReason(wt));
      await Promise.all(removable.map(async ([branch, wt]) => {
        sizes[branch] = await folderBytes(repo.path, wt).catch(() => null);
      }));
    } catch (err) {
      return { repoLabel: repo.label, sizes, error: err.message };
    }
    return { repoLabel: repo.label, sizes };
  }));
}

function localRefs(repoPath) {
  return linesOf(runGit(repoPath, ['for-each-ref', '--format=%(refname:short)%09%(upstream:short)', 'refs/heads/']))
    .map((line) => line.split('\t'));
}

// Parte rapida (solo git local): se sirve sin esperar a GitHub.
function listRepoBranches(repo) {
  const current = currentBranch(repo.path);
  const base = defaultBranch(repo.path);
  const worktrees = worktreeByBranch(repo.path);
  return localRefs(repo.path).map(([name]) => {
    const wt = worktrees.get(name);
    return {
      name,
      isCurrent: name === current,
      isDefault: name === base,
      broughtAtMs: broughtAtMs(repo.path, name),
      folder: wt ? wt.winPath : null,
      worktreeRemovable: !!wt && !removableReason(wt),
      worktreeBlockedReason: wt ? removableReason(wt) : null,
    };
  });
}

export function getAllBranches(config) {
  return (config.repos || []).map((repo) => {
    try {
      return { repoLabel: repo.label, branches: listRepoBranches(repo) };
    } catch (err) {
      return { repoLabel: repo.label, branches: [], error: err.message };
    }
  });
}

// Parte lenta (GitHub): PR asociada a cada rama, como { [rama]: pr | null }.
async function repoPrs(repo) {
  const refs = localRefs(repo.path);
  const base = defaultBranch(repo.path);
  const prs = await loadPrs(repo.path);
  const result = {};
  for (const [name, upstream] of refs) {
    const pr = name === base ? null : findPr(prs, name, upstream);
    result[name] = pr ? { number: pr.number, state: pr.state, url: pr.url, issueNumbers: extractIssueNumbers(pr.body) } : null;
  }
  return result;
}

export async function getAllBranchPrs(config) {
  return Promise.all((config.repos || []).map(async (repo) => {
    try {
      return { repoLabel: repo.label, prs: await repoPrs(repo) };
    } catch (err) {
      // gh no instalado o sin sesion, sin red, o repo sin remoto de GitHub
      console.warn(`[klawMo] no se pudieron leer las PRs de "${repo.label}": ${err.message.split('\n')[0]}`);
      return { repoLabel: repo.label, prs: {}, error: err.message };
    }
  }));
}

// Borrado normal (-d) salvo que se pida forzado (-D). "-d" se niega solo si la rama no
// esta fusionada; ese caso se distingue del resto de errores para que el llamante pueda
// pedir confirmacion extra antes de reintentar con force, en vez de perder commits sin avisar.
export function deleteBranch(repoPath, branch, force) {
  try {
    runGit(repoPath, ['branch', force ? '-D' : '-d', branch]);
    return { ok: true };
  } catch (err) {
    const stderr = String(err.stderr || err.message || '');
    if (!force && /not fully merged/i.test(stderr)) {
      return { ok: false, notMerged: true };
    }
    throw new Error(stderr.trim() || 'no se pudo borrar la rama');
  }
}

export function findRepo(config, label) {
  return (config.repos || []).find((r) => r.label === label) || null;
}
