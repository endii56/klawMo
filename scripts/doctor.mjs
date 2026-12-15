import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, PROMPT_KEYS, RUNNING_MODE_NAMES } from '../lib/config.mjs';
import { execFileAsync, parseWslPath, runGit, runGh, shellEscape } from '../lib/exec.mjs';
import { orcaCliPath, runOrca } from '../lib/orca.mjs';

// "npm run doctor": repasa lo que klawMo necesita en esta maquina y dice que falta, sin tocar nada.
// Pensado para la primera vez que alguien lo instala (o cuando algo deja de ir).

let errors = 0;
const ok = (msg) => console.log(`  ✅ ${msg}`);
const warn = (msg) => console.log(`  ⚠️  ${msg}`);
const bad = (msg) => { errors++; console.log(`  ❌ ${msg}`); };
const firstLine = (err) => String(err.stderr || err.message || err).trim().split('\n')[0];

// ¿Existe este comando en el entorno del repo? (en WSL, dentro de la distro, con el mismo perfil
// que una terminal: ahi es donde Orca lanza Claude)
async function hasCommand(repoPath, cmd) {
  const wsl = parseWslPath(repoPath);
  try {
    if (wsl) await execFileAsync('wsl.exe', ['-d', wsl.distro, '--', 'bash', '-lic', `command -v ${shellEscape(cmd)}`]);
    else if (process.platform === 'win32') await execFileAsync('where', [cmd]);
    else await execFileAsync('sh', ['-lc', `command -v ${shellEscape(cmd)}`]);
    return true;
  } catch {
    return false;
  }
}

// Una skill o comando "/nombre" del repo (o de tu usuario, en esta maquina)
function findSkill(repoPath, name) {
  const places = [
    path.join(repoPath, '.claude', 'skills', name, 'SKILL.md'),
    path.join(repoPath, '.claude', 'commands', `${name}.md`),
  ];
  if (!parseWslPath(repoPath)) {
    places.push(path.join(os.homedir(), '.claude', 'skills', name, 'SKILL.md'), path.join(os.homedir(), '.claude', 'commands', `${name}.md`));
  }
  return places.find((p) => fs.existsSync(p)) || null;
}

const config = loadConfig();

console.log('\n🩺 klawMo doctor\n');

console.log('General');
const major = Number(process.versions.node.split('.')[0]);
if (major >= 18) ok(`Node ${process.versions.node}`);
else bad(`Node ${process.versions.node}: hace falta la 18 o más`);
const configFile = new URL('../config.json', import.meta.url);
if (fs.existsSync(configFile)) ok('config.json encontrado');
else warn('no hay config.json: se usan los valores por defecto (copia config.example.json)');
const fromEnv = process.env.KLAWMO_RUNNING_MODE !== undefined ? ', de KLAWMO_RUNNING_MODE' : '';
ok(`modo de trabajo ${config.runningMode}: ${RUNNING_MODE_NAMES[config.runningMode]}${fromEnv}`);
// prompts puestos fuera de "running_modes": valen en todos los modos y tapan los de serie del modo
if (config.runningMode !== 1 && fs.existsSync(configFile)) {
  try {
    const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    const inMode = raw.running_modes?.[config.runningMode] || {};
    const shadowing = PROMPT_KEYS.filter((k) => raw[k] !== undefined && inMode[k] === undefined && k !== 'agent');
    if (shadowing.length) {
      warn(`en config.json tienes ${shadowing.map((k) => `"${k}"`).join(', ')} fuera de "running_modes": mandan sobre los prompts del modo ${config.runningMode}. Si son de otro modo, muévelos a "running_modes"."1"`);
    }
  } catch {
    // config.json roto: loadConfig ya habria parado
  }
}

console.log('\nSesiones de Claude Code ("sources")');
for (const source of config.sources) {
  try {
    const projects = fs.readdirSync(source.path, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
    ok(`${source.label}: ${source.path} (${projects} proyectos)`);
  } catch {
    bad(`${source.label}: no puedo leer ${source.path}`);
  }
}

console.log('\nOrca');
const cli = orcaCliPath(config);
try {
  await runOrca(config, ['status', '--json'], 'Orca no responde');
  ok(`Orca abierto (${cli})`);
} catch (err) {
  if (/no está abierto/.test(err.message)) warn(`Orca encontrado (${cli}) pero no está abierto: ábrelo para lanzar reviews`);
  else bad(`${err.message}: sin Orca no se pueden lanzar reviews ni usar su chat`);
}

const { command } = config.review;
// las skills "/nombre" que usan los prompts de los botones (al principio o sueltas en el texto)
const PROMPTS = ['review', 'selfReview', 'reviewComments', 'applyComments', 'resolveTask', 'resolveTaskNoPr', 'agent'];
const skills = [...new Set(PROMPTS.flatMap((k) => [...config[k].prompt.matchAll(/(?:^|\s)\/([a-z][\w-]*)/gi)].map((m) => m[1])))];

if (config.repos.length === 0) {
  console.log('\nRepos');
  warn('no hay "repos" en config.json: las pestañas Ramas y Repo saldrán vacías');
}
for (const repo of config.repos) {
  console.log(`\nRepo "${repo.label}" (${repo.path})`);
  if (!fs.existsSync(repo.path)) {
    bad('la carpeta no existe');
    continue;
  }
  try {
    runGit(repo.path, ['rev-parse', '--show-toplevel']);
    ok('git');
  } catch (err) {
    bad(`git no funciona aquí: ${firstLine(err)}`);
    continue;
  }
  try {
    const login = (await runGh(repo.path, ['api', 'user', '--jq', '.login'])).trim();
    ok(`gh con sesión de @${login}`);
    // con sesion no basta: esa cuenta tiene que poder ver el repo (p. ej. uno de una organizacion)
    try {
      const nwo = (await runGh(repo.path, ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'])).trim();
      ok(`@${login} puede ver ${nwo} en GitHub`);
      // el Status del tablero de Projects pide "read:project": sin el, GitHub rechaza la consulta del
      // detalle entera (descripciones, conversacion, issues enlazadas). Los tokens finos no traen
      // la cabecera de scopes: entonces no se puede saber
      const head = await runGh(repo.path, ['api', '-i', 'user']).catch(() => '');
      const scopes = head.match(/^x-oauth-scopes:(.*)$/im)?.[1];
      if (scopes !== undefined && !/\b(read:)?project\b/.test(scopes)) {
        bad(`a la sesión de gh le falta el permiso "read:project" (para el Status del tablero): gh auth refresh -s read:project${parseWslPath(repo.path) ? ' (dentro de WSL)' : ''}`);
      }
    } catch (err) {
      bad(`@${login} no puede ver este repo en GitHub (¿falta acceso a la organización o es otra cuenta?): ${firstLine(err)}`);
    }
  } catch (err) {
    bad(`gh no está instalado o sin sesión (prueba "gh auth login"${parseWslPath(repo.path) ? ' dentro de WSL' : ''}): ${firstLine(err)}`);
  }
  if (await hasCommand(repo.path, command)) ok(`"${command}" disponible para las reviews`);
  else bad(`no encuentro "${command}" (review.command) en el entorno de este repo`);
  for (const skill of skills) {
    const found = findSkill(repo.path, skill);
    if (found) ok(`skill /${skill}: ${found}`);
    else warn(`no veo la skill /${skill} en el repo; si es tuya (global) o de un plugin, ignora este aviso`);
  }
}

console.log(errors ? `\n${errors} cosa(s) por arreglar.\n` : '\nTodo en orden 🎉\n');
process.exit(errors ? 1 : 0);
