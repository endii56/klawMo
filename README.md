# 🦉 klawMo

Monitor local de sesiones de Claude Code: una lista en vivo de todas las sesiones
almacenadas en tu máquina (Windows y WSL), con fechas, borrado rápido de las que
ya no sirven, y una pestaña para ver qué ramas de git tienes colgadas en local.

Lee directamente los `.jsonl` que Claude Code escribe en `~/.claude/projects` — no
hay base de datos ni proceso intermedio.

## ✨ Qué hace

### Pestaña Sesiones
- **Lista todas las sesiones** encontradas en una o varias rutas (`sources`),
  típicamente la instalación de Windows y la de WSL a la vez.
- **Buscador** por nombre, ruta, rama, fuente o modelo.
- **Fechas de cada sesión**: cuándo se abrió (primer mensaje) y cuándo fue la
  última actividad (último mensaje), ambas leídas del propio `.jsonl`.
- **Estado "reciente"**: punto verde si la última actividad es de menos de
  `activeThresholdSeconds` (4h por defecto); gris si está inactiva.
- **Copiar comando de reanudación** (📋): copia `claude --resume <id>` al
  portapapeles para retomar esa sesión exacta desde la terminal.
- **Borrado**, individual o masivo (selecciona varias filas con los checkboxes
  y bórralas de una vez, con barra de progreso) — elimina el `.jsonl` del
  disco. No tiene deshacer.
- **Auto-refresh** cada 2 segundos, sin recargar la página.

### Pestaña Ramas
- Lista las ramas locales de los repos que configures en `repos`, agrupadas
  por repo: nombre, fecha en la que se trajo/creó en local, la PR de GitHub
  asociada (número enlazado + estado: abierta / mergeada / cerrada), el issue
  que cierra esa PR, y si es la rama actualmente activa. Requiere `gh`
  instalado y autenticado en el mismo entorno que el repo (en WSL, dentro de
  la distro); sin él, las ramas salen igual pero "sin PR".
- **Columna Worktree**: cuánto ocupa en disco la carpeta del worktree de la
  rama (`du`, se calcula en segundo plano), `principal` para la carpeta del
  repo, o `-` si la rama no tiene worktree. Es lo que de verdad ocupa sitio:
  una rama sin worktree es solo un puntero dentro de `.git` (bytes); un
  worktree es una copia de trabajo con su `node_modules` (GB).
- **Eliminar** (🗑) hace una cosa u otra según la rama:
  - **Con worktree**: quita el worktree (`git worktree remove`) y después la
    rama, y limpia metadatos con `git worktree prune`. Antes de tocar nada
    comprueba si el worktree tiene ficheros sin commitear y si la rama no está
    fusionada; si pasa algo de eso, lo enseña y pide una segunda confirmación
    (y entonces usa `--force` / `-D`). Así no se queda a medias si cancelas.
    No se ofrece para la carpeta principal del repo ni para worktrees
    bloqueados (`git worktree lock`).
  - **Sin worktree**: borra solo la rama con `git branch -d`; si no está
    fusionada, segunda confirmación y `-D`. No se puede borrar la rama activa
    ni la rama por defecto.
- **Borrado en lote** de ramas sin worktree: checkbox por rama y "todas las
  sin worktree" en la cabecera de cada repo. Se borran una a una (en paralelo
  git puede fallar por el bloqueo de refs), con barra de progreso. Primero
  con `-d`; las que no estén fusionadas se quedan sin borrar y se piden todas
  juntas en una sola segunda confirmación antes de forzarlas con `-D`.
- **Abrir carpeta** (📂) abre en el Explorador de Windows el worktree donde
  está abierta la rama (sacado de `git worktree list`; el servidor nunca acepta
  una ruta enviada por el navegador). Las ramas que no están en ningún worktree
  solo existen dentro de `.git`, así que no tienen carpeta y el botón sale
  deshabilitado.
- La rama por defecto sale siempre la primera, luego la activa, y el resto de
  más reciente a más antigua.
- Pensada para detectar y limpiar ramas de review/backup que se van quedando
  colgadas.

## 🚀 Uso

1. Copia la config de ejemplo y edita tus rutas reales:
   ```bash
   cp config.example.json config.json
   ```
2. Arranca el servidor:
   ```bash
   npm start
   ```
3. Abre `http://localhost:7878` (o el puerto que hayas puesto en `config.json`).

## ⚙️ Configuración (`config.json`)

| Campo | Qué es |
|---|---|
| `sources` | Array de `{ label, path }`. Una entrada por sitio donde vivan sesiones de Claude Code (p. ej. Windows nativo y una distro WSL vía `\\wsl.localhost\...`). |
| `repos` | Opcional. Array de `{ label, path }` con repos git locales a mostrar en la pestaña Ramas. `path` puede ser una ruta de Windows o una ruta WSL (`\\wsl.localhost\<Distro>\...`); en ese segundo caso, git se ejecuta dentro de la distro vía `wsl.exe` para evitar el aviso de "dubious ownership". |
| `port` | Puerto HTTP del servidor. |
| `activeThresholdSeconds` | Umbral, en segundos, para considerar una sesión "reciente" (punto verde). |
| `prices` | Precio por modelo (`input`/`output`/`cacheWrite`/`cacheRead`, USD por millón de tokens) para calcular el coste. |

`config.json` está en `.gitignore` porque suele contener rutas y nombre de
usuario locales — usa `config.example.json` como plantilla.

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
