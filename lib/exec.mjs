import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const execFileAsync = promisify(execFile);

// Rutas tipo "\\wsl.localhost\<Distro>\home\..." o "\\wsl$\<Distro>\home\...": hay que
// ejecutar git/gh DENTRO de esa distro (via wsl.exe): git.exe de Windows contra un repo de
// WSL dispara el check de "dubious ownership", y gh tiene su propia sesion en cada lado.
const WSL_UNC_RE = /^\\\\wsl(?:\$|\.localhost)\\([^\\]+)\\(.*)$/i;

export function parseWslPath(repoPath) {
  const m = repoPath.match(WSL_UNC_RE);
  if (!m) return null;
  return { distro: m[1], linuxPath: '/' + m[2].replace(/\\/g, '/') };
}

// wsl.exe junta los argumentos tras "--" en un unico string y lo pasa a "bash -c", asi
// que hay que quotear nosotros mismos (si no, cosas como %(refname:short) rompen bash).
export function shellEscape(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

// stderr se captura (va en err.stderr para los mensajes de error) en vez de heredarse: si no,
// cada comprobacion que falla a proposito ("no upstream", "not a symbolic ref") ensucia la consola.
const GIT_OPTS = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

export function runGit(repoPath, args) {
  const wsl = parseWslPath(repoPath);
  if (wsl) {
    const cmd = ['git', '-C', wsl.linuxPath, ...args].map(shellEscape).join(' ');
    return execFileSync('wsl.exe', ['-d', wsl.distro, '--', 'bash', '-lc', cmd], GIT_OPTS);
  }
  return execFileSync('git', ['-C', repoPath, ...args], GIT_OPTS);
}

// "gh" no tiene equivalente a "git -C", asi que en WSL hay que "cd" antes de llamarlo.
// El JSON de cientos de PRs con su body supera el maxBuffer por defecto (1 MB).
// Es asincrono a proposito: tarda segundos (red) y no debe bloquear el servidor.
const GH_MAX_BUFFER = 128 * 1024 * 1024;

export async function runGh(repoPath, args) {
  const wsl = parseWslPath(repoPath);
  const opts = { encoding: 'utf8', maxBuffer: GH_MAX_BUFFER };
  if (wsl) {
    const cmd = `cd ${shellEscape(wsl.linuxPath)} && ${['gh', ...args].map(shellEscape).join(' ')}`;
    return (await execFileAsync('wsl.exe', ['-d', wsl.distro, '--', 'bash', '-lc', cmd], opts)).stdout;
  }
  return (await execFileAsync('gh', args, { ...opts, cwd: repoPath })).stdout;
}
