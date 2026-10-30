# 🔧 Detalles técnicos

Notas sobre cómo se leen las sesiones y cómo calcula sus datos la pestaña Ramas.

## 🗂️ Esquema real de los `.jsonl` (confirmado por spike, no asumido)

Cada línea es un JSON con un campo `type`. La mayoría de líneas NO son turnos de
conversación — son metadatos de la sesión de Claude Code y hay que ignorarlas al
construir la timeline: `last-prompt`, `mode`, `permission-mode`, `atis-latch`,
`attachment`, `file-history-snapshot`, `ai-title`, `cost-state`. Solo
`assistant` / `user` / `system` importan para el parser.

Campos usados de `assistant`/`user`:
- `timestamp`, `isSidechain`, `cwd`, `gitBranch`.
- `message.model`, `message.usage` (`input_tokens`, `output_tokens`,
  `cache_creation_input_tokens`, `cache_read_input_tokens`,
  `output_tokens_details.thinking_tokens`).
- `message.content[]`: bloques `text`, `thinking`, `tool_use` (`name`,
  `input`), `tool_result` (`is_error`).

El **nombre** de sesión se saca de `ai-title` cuando existe; si no, se muestra
la ruta del proyecto. Las **fechas** (apertura / última actividad) salen del
primer y último `timestamp` vistos en el fichero — **no** del `mtime` del
fichero en disco: en montajes WSL vía `\\wsl.localhost\...` el `mtime` puede
desincronizarse del contenido real (se ha observado hasta ~1 día de diferencia),
así que no es fiable para saber cuándo fue la última interacción real.

Encoding de carpeta de proyecto (Windows): `:`, `\`, `/` y `.` se sustituyen por
`-`. Ejemplo real: `C:\Users\x\...\klawMo` → `C--Users-x-...-klawMo`.

**Subagentes (riesgo abierto):** en esta máquina no había, al escribir este
README, ninguna sesión con `isSidechain: true` ni con `agentId`, así que la
atribución fina de coste por subagente concreto sigue sin verificar. Hoy se
agregan todas las líneas `isSidechain: true` al coste total de subagentes de la
sesión padre. En cuanto exista una sesión real con subagentes, revisar
`lib/sessions.mjs` para refinar el agrupamiento.

## 🌿 Cómo calcula la pestaña Ramas (`lib/branches.mjs`)

- La fecha de "traída" sale de leer directamente
  `.git/logs/refs/heads/<rama>` (el reflog del ref) en vez de invocar
  `git reflog`: es un fichero de texto normal, también accesible por UNC en
  rutas WSL, y evita lanzar un proceso por cada rama. Se usa la primera línea
  (la más antigua, el fichero es append-only). Si el reflog ha expirado
  (`gc.reflogExpire`, 90 días por defecto) no hay fichero y se muestra `-`.
- Las PRs salen de **un solo** `gh pr list --state all --limit 1000` por repo
  (no una llamada por rama), y se cruzan en local con cada rama, en este orden:
  1. la rama remota que sigue la rama local (`origin/feat/x` → PR con head
     `feat/x`);
  2. el propio nombre de la rama local;
  3. el número en el nombre, para ramas de revisión: `review/4475`, `pr-4312`,
     `pr-4380-review` → PR #4475, #4312, #4380.
  La rama por defecto nunca se asocia a una PR. Las PRs más antiguas que las
  1000 más recientes no se ven.
- Carga en dos fases: `/api/branches` (solo git local, ~0,3 s) pinta la tabla
  al momento, y `/api/branch-prs` (GitHub, varios segundos) rellena después
  las columnas PR/Issue, que mientras tanto muestran "cargando…". `gh` se
  ejecuta de forma asíncrona para no bloquear el servidor (el refresco de
  sesiones sigue respondiendo). Las PRs se piden al abrir la pestaña; tras
  borrar una rama se reutilizan las que ya se tenían.
- El issue sale de las palabras clave de cierre de GitHub en la descripción de
  la PR (`Fixes #123`, `Closes #123`, `Resolves #123`…). `gh pr list` no expone
  los issues vinculados como campo en la versión probada (2.46), así que se
  parsea el texto.
- La salida de `gh` con los bodies de cientos de PRs supera el `maxBuffer` por
  defecto de Node (1 MB); se sube a 128 MB. Si `gh` falla, se avisa por consola
  del servidor y las ramas salen "sin PR".
- La rama por defecto se detecta vía `origin/HEAD`, con fallback a `main` o
  `master` si no existe.
- El borrado nunca es ciego: `deleteBranch()` distingue el error "not fully
  merged" de git de cualquier otro fallo (p. ej. intentar borrar la rama
  activa), para saber cuándo pedir la segunda confirmación y cuándo mostrar
  el error de git tal cual.
