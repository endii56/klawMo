import fs from 'node:fs';
import path from 'node:path';
import { execFileAsync, parseWslPath } from './exec.mjs';

// Lanzar una review desde klawMo: abre una pestaña de terminal en Orca, en el checkout
// principal del repo, con Claude y "/review <PR>" como primer mensaje. A partir de ahi la skill
// de review del repo hace lo suyo (worktree, analisis...) y se para a esperar tu aprobacion antes
// de enviar nada: el ultimo paso lo das tu en esa pestaña.

function orcaCliPath(config) {
  if (config.orcaCli) return config.orcaCli;
  return path.join(process.env.LOCALAPPDATA || '', 'Programs', 'orca', 'resources', 'bin', 'orca.exe');
}

// Ruta del repo tal como la conoce Orca: en WSL la ruta Linux, en Windows con barras "/"
function orcaRepoPath(repo) {
  return parseWslPath(repo.path)?.linuxPath || repo.path.replace(/\\/g, '/');
}

export async function launchReview(config, repo, pr) {
  // solo un numero: es lo unico que llega del navegador y va dentro de un comando
  if (!/^\d{1,7}$/.test(String(pr))) throw new Error('número de PR no válido');
  const cli = orcaCliPath(config);
  if (!fs.existsSync(cli)) throw new Error(`no encuentro Orca (${cli}); pon su ruta en "orcaCli" en config.json`);

  // sin shell de por medio: los argumentos van tal cual a orca.exe
  const args = [
    'terminal', 'create',
    '--worktree', `path:${orcaRepoPath(repo)}`,
    '--title', `review #${pr}`,
    // sin pedir permiso para cada comando (como el resto de sesiones de Claude en WSL): si no,
    // la review se queda parada en el primer permiso. Enviar la review sigue requiriendo tu OK
    // (lo exige la propia skill)
    '--command', `claude --dangerously-skip-permissions "/review ${pr}"`,
    '--focus',
    '--json',
  ];
  try {
    const { stdout } = await execFileAsync(cli, args, { encoding: 'utf8', timeout: 30000 });
    try { return JSON.parse(stdout); } catch { return { ok: true, output: stdout.trim() }; }
  } catch (err) {
    const msg = String(err.stderr || err.stdout || err.message || err).trim().split('\n')[0];
    if (/runtime|not running|reachable|ECONNREFUSED/i.test(msg)) throw new Error('Orca no está abierto (ábrelo y vuelve a probar)');
    throw new Error(msg || 'Orca no pudo abrir la terminal');
  }
}
