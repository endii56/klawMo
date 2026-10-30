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
- **Auto-refresh** cada 2 segundos mientras estás en la pestaña, sin recargar la
  página (fuera de ella no se pide: leer las sesiones es lo que más le cuesta al
  servidor, y lo hace en un hilo aparte para no frenar lo demás).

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

### Pestaña Repo
Tablero con lo que tienes pendiente en GitHub en cada repo de `repos`, en
cuatro columnas:
- **👀 Me piden review**: PRs nuevas para ti con `review-requested:@me` (las
  re-reviews van a "Revisadas por mí").
- **🚀 Mis PRs** abiertas, con las que tienen *cambios pedidos* arriba.
- **🔎 Revisadas por mí**: PRs abiertas de otros que ya has revisado
  (`reviewed-by:@me`) o en las que has comentado (`commenter:@me`, con "Tú 💬"
  en amarillo;
  salvo que te pidan review y aún no la hayas hecho: esas siguen en "Me piden
  review"), por si te han contestado o han cambiado algo. Tu review se saca
  del historial completo y no de `latestReviews`, porque GitHub te quita de
  ahí cuando te vuelven a pedir review. Si te
  vuelven a pedir review de una que ya revisaste (**re-review**, p. ej. tras
  pedir cambios), se queda aquí pero sube a un tramo propio **"↻ Te toca
  revisar"** (el resto, debajo, en "Esperando a otros") y la tarjeta lleva un
  **↻** junto al número (al pasar el ratón: "Te toca revisarla de nuevo ·
  pediste cambios"). Es un estado, no un
  aviso; el aviso salta una vez cuando llega. Para verlo sin esperar a que
  pase de verdad: `http://localhost:7878/?demo=rereview` lo simula en tu
  navegador sobre una de tus PRs revisadas (solo en tu navegador: no toca
  GitHub).
- **📌 Asignado a mí**: issues y PRs asignadas, sin repetir tus propias PRs.

La etiqueta de tipo de cada tarjeta es **PR** (azul) o el *tipo de issue* de
GitHub (Issue Types): **TASK** en amarillo, **USE CASE** en morado, **CONCERN**
en naranja; otros tipos salen en gris con su nombre, y una issue sin tipo como
ISSUE.

Las de dependabot no salen. Cada tarjeta es mínima (tipo y número, título,
autor, estado, tu última review, comentarios, hilos sin resolver; los checks
están en la ventana de la PR). Las PRs se colorean según sus reviews (de
personas: no cuentan bots como Copilot ni el propio autor): **verde**
aprobada, **amarillo** solo comentarios (o aprobaciones que aún no bastan),
**rojo** cambios pedidos. La etiqueta "cambios pedidos" solo sale si los has
pedido tú (y entonces sobra el "Tú ✗"); si los ha pedido otra persona la
tarjeta sigue roja, pero sin la etiqueta.

**Lanzar una review (🔍 Revisar)**: las tarjetas de "Me piden review" y las
re-reviews ("↻ Te toca revisar") tienen un botón que abre en **Orca** una
pestaña nueva en el checkout principal del repo con
`claude --dangerously-skip-permissions "/review <PR>"` (sin pedir permiso para
cada comando, como el resto de tus sesiones: si no, la review se queda parada
en el primero)
(vía `orca terminal create`; la ruta de `orca.exe` se puede fijar con
`"orcaCli"` en `config.json`). La skill de review del repo hace el resto
(worktree, análisis…) y **no envía nada sin tu OK**: el último paso lo das en
esa pestaña. El navegador solo manda el número de la PR; el servidor lo valida
y llama a Orca sin pasar por una shell.

**Review en curso**: mientras hay una review de una PR en marcha (lanzada con
el botón o a mano en cualquier sesión de Claude en WSL de ese repo; no las
`--headless` del vigilante automático), su tarjeta lleva el **borde girando** y
una franja con la fase: "🔄 Analizando la review" (el workflow de review está
trabajando o la sesión escribe) o "⏳ Review lista · esperando tu OK" (más
lento). Sale de las sesiones de Claude (el mensaje `/review <PR>`, la carpeta
de la skill para saber el repo) y del estado del workflow
(`<sesión>/workflows/*.json`). Deja de girar en cuanto GitHub tiene una review
tuya posterior al `/review`, o en cuanto **cierras la sesión**: Claude Code
lleva un registro de sesiones vivas en `~/.claude/sessions/<pid>.json` y se
comprueba que ese proceso siga existiendo en WSL (`/proc/<pid>`, comparando
su arranque para no confundirlo con otro proceso que reutilice el pid). Una
sesión viva y parada sí te está esperando. Para verlo sin lanzar nada:
`?demo=reviewing`.

**Chat con Claude de la review** (explicado con esquemas en
[`docs/chat-de-review.md`](docs/chat-de-review.md)): al abrir una PR con review en curso, la
ventana se parte en dos: la PR a la izquierda y la conversación de la sesión
de la review a la derecha, cada mitad con su scroll. La conversación se lee
del `.jsonl` de la sesión (solo la cadena principal; las herramientas
seguidas se agrupan en una línea plegable) y se actualiza cada segundo. Lo que
escribes se manda a **la pestaña de Orca de esa review y a ninguna otra**
(`orca terminal send`: Orca pega el mensaje entero, con sus saltos de línea,
y pulsa Enter). La pestaña se conoce por el handle que devuelve
`terminal create` al lanzar la review (guardado en `review-terminals.json`);
si la lanzaste a mano, se busca entre las terminales de Claude del repo la
que arrancó con `/review <PR>` o retomó esa sesión. Si no aparece, el chat es
de solo lectura. Cuando Claude te hace una pregunta con opciones salen
botones `1`–`4`, `↑`/`↓`, `Enter` y `Esc` (solo esas teclas); **⏹ Parar**
manda Esc y **Orca ↗** salta a la pestaña. Si un envío falla, el mensaje se
queda en rojo con el motivo (también en la consola del servidor). Una PR que
ya tiene su sesión de review abierta lleva el botón 🔍 Revisar deshabilitado:
se habla con esa sesión, no se abre otra.

Para que abra al momento: cada vez que la página pide las reviews en curso,
el servidor deja ya leída la conversación de cada una y localizada su pestaña
de Orca. El chat reutiliza esa lista de reviews en vez de recalcularla, que
es lento por la ruta de WSL, y no espera a Orca (si la pestaña aún no está
localizada, deja escribir y activa Enviar en cuanto aparece). El navegador
guarda en `localStorage` la conversación de cada review en curso: al
reabrirla se pinta al instante y solo se pide lo nuevo. Mientras el chat está
abierto, la lista de sesiones se pausa y las reviews se miran cada 15 s, para
que el servidor, que atiende de una en una, quede libre para el chat.

**Seguridad**: como esa sesión ejecuta comandos sin pedir permiso, el
servidor solo escucha en `127.0.0.1` y `::1` (nadie de la red llega; las
dos porque `localhost` prueba primero `::1` y, sin nadie ahí, cada petición
tardaba ~200 ms más), solo atiende peticiones con `Host`
`localhost`/`127.0.0.1`/`[::1]` y su puerto (contra *DNS rebinding*: una web
que apunte un dominio suyo a tu máquina), y todo lo que cambia algo
(POST/DELETE) tiene que venir de la propia página (`Origin`) y llevar un
token secreto que va dentro del `index.html` (lo mete el servidor al servirlo). El token se genera una vez y se
guarda en `.klawmo-token` (ignorado por git), así que reiniciar el servidor
no deja colgada una pestaña ya abierta.

**Commits en la conversación**: en la ventana de una PR, los commits van
intercalados por fecha con los comentarios y las reviews, como en GitHub: los
seguidos se juntan en un bloque ("Manex142 subió 2 commits") y cada uno lleva
el resultado de sus checks (✓ verde, ✗ rojo, punto amarillo si siguen en
marcha, gris si no tiene) y enlace al commit. Así se ve de un vistazo si
después de pedir cambios se ha subido algo. Salen en la misma consulta GraphQL
del detalle (`commits(last: 30)` con `statusCheckRollup`). Ojo: un check que
termina no cambia la fecha de la PR, así que su resultado se ve en la
siguiente carga completa (como mucho 5 min).

**PRs bloqueadas**: si una PR cierra alguna issue (task, concern, bug, use
case… las enlazadas con "Fixes #N") cuyo **Status en el tablero de Projects es
"Blocked"**, o cuyo **padre** lo está (p. ej. el use case de la task), la
tarjeta lleva arriba una franja roja con rayas: "⛔ Bloqueada · #N" (al pasar
el ratón dice qué issue es y si es el padre). En la ventana de detalle, la fila
"Issue enlazada" muestra cada issue con su tipo y su Status, y debajo su padre.

**PRs de issues cerradas**: si la issue que cierra la PR, o su padre, ya está
**cerrada**, la tarjeta lleva una franja neutra ("🔒 Use case cerrado · #N",
"🔒 Task cerrada · #N") y baja **sola** al final de su columna, por debajo
incluso de las que hayas mandado tú al final, pero sin su aspecto (no se
atenúa ni marca el ⤓). Si la fijas arriba, manda lo tuyo. Para verlo sin esperar a que pase:
`?demo=blocked` (se puede combinar: `?demo=rereview,blocked`).

**Use cases y sus tasks**: las tasks que son *sub-issues* de un use case salen
apiladas bajo él, unidas por un hilo morado (soporta varias tasks por use
case). El use case lleva cuántas de sus tasks están hechas (🧩 1/3). Si el use
case de una task no está en tu columna (no es tuyo o está cerrado), sale una
cabecera "fantasma" con borde discontinuo y su enlace, para no perder el
contexto. El grupo se coloca donde toque a su miembro mejor colocado (si
fijas una task arriba, sube con su use case). En la ventana de detalle de una
task sale a qué use case pertenece.

Cada tarjeta tiene dos botones (salen al pasar por encima, o siempre si están
activos): **📌 Fijar arriba** y **⤓ Mandar al final**. Las fijadas van primero
en su columna y con un contorno azul; las mandadas al final, abajo y
atenuadas; el resto, en su orden normal. Pulsar el mismo botón otra vez lo
quita. Se guarda en el navegador, así que sobrevive a recargas y a las
actualizaciones automáticas (que además ya no te mueven el scroll de las
columnas).

Al hacer clic (o Enter), la tarjeta **se convierte en la ventana**: sale de su
posición y tamaño y crece hasta el centro con un pequeño rebote, un brillo del
degradado del tema recorre el borde, el contenido entra en cascada y el chat
de la review, desde la derecha; al cerrar vuelve a encogerse hacia su tarjeta
(sin animaciones si el sistema pide movimiento reducido). Es una **ventana centrada** con el detalle
(ramas, revisores y qué hizo cada uno, checks que fallan, tamaño del cambio,
etiquetas, fechas), la **descripción** y la **conversación** como una sola
**línea de tiempo**: un raíl vertical con el avatar de cada persona como nodo.
Los comentarios generales son tarjetas; las reviews, una línea con su estado
sobre el avatar (✓ aprobó, ✗ pidió cambios, 💬 comentó). Los **comentarios en el
código** cuelgan de la review en la que se hicieron (con hilo y codo, como los
use cases y sus tasks), cada uno con su fichero, línea y el trozo de **diff**
comentado; y las **respuestas** cuelgan del comentario original. Los hilos
resueltos salen plegados. Los bots (detectados porque GitHub los marca como
`Bot`, p. ej. Aikido, además de copilot/dependabot/github-actions) salen
atenuados, no avisan y no cuentan para el color de la PR. Todo sale del HTML
que pinta GitHub, pedido por GraphQL en una sola llamada por repo. Mientras está abierta la página de detrás
no se mueve, aunque llegues al final del scroll. Se cierra con ✕, Esc o clic
fuera. **↗** abre la PR/issue en GitHub.

**Actualización automática y avisos**: se comprueba cada 30 segundos (también
con la pestaña en segundo plano). Para que eso sea barato, el servidor primero
hace **una** consulta ligera a GitHub (1 punto de la API, ~2 s) con el número y
la fecha de actualización de todo lo que te implica; solo si algo ha cambiado,
o la última carga completa tiene más de 5 minutos (el estado de los checks no
cambia la fecha de la PR), rehace la carga completa (~8 llamadas, ~7 s). El
botón ↻ Actualizar fuerza la carga completa. Luego compara con la foto
anterior.

**Sin esperas al abrir**: cada carga completa se guarda en `github-cache.json`
(ignorado por git). Al arrancar el servidor, o al abrir la página, el tablero
se pinta al momento con lo último que había ("↻ Actualizando con GitHub…"
arriba) y a los pocos segundos se sustituye por lo nuevo. Lo que cambió
mientras no mirabas no salta como aviso, igual que en una primera carga. Avisa de:
PR nueva para revisar, algo nuevo asignado, tu PR aprobada o con cambios
pedidos, y comentarios/reviews nuevos **de otra persona** en cualquier cosa en
la que participas (`involves:@me`: autor, asignado, mencionado o has
comentado), aunque no esté en las columnas. No avisa de tus propios
comentarios ni de bots (copilot, dependabot, github-actions). De las PRs de
**Me piden review** solo avisa cuando llegan, no de sus comentarios. Si llega
una que ya habías revisado (p. ej. pediste cambios y el autor vuelve a pedirte
review), es una **re-review**: el aviso dice "te pide que vuelvas a revisar
(habías pedido cambios)" y la tarjeta lleva un **↻** junto al número.

Cada novedad pone un **círculo rojo con el número** en la esquina de su
tarjeta (al pasar el ratón por él se ven los avisos), y el total sale en la
pestaña Repo y en el título del navegador. Al abrir la tarjeta (o su ↗) se
marca como vista y el contador baja.

**Qué ha cambiado exactamente**: cada vez que abres una tarjeta se guarda una
foto (título, descripción, etiquetas, estado de review, checks, borrador,
hilos sin resolver). La siguiente vez, arriba de la ventana sale un recuadro
**🆕 Novedades** con los avisos que te llegaron y la lista concreta de
cambios ("Título cambiado: antes → ahora", "La descripción ha cambiado",
"Review: comentada → aprobada", "Checks: ahora fallan 2"…). En la
conversación, los comentarios y reviews nuevos de otras personas llevan la
etiqueta **NUEVO** (los hilos de código resueltos que tengan algo nuevo se
despliegan), y "↓ Ir al primero" te lleva al primero. Para las tarjetas que
nunca has abierto, la referencia es cuando klawMo las vio por primera vez. Se guardan en
el navegador, así que sobreviven a una recarga; las de cosas que ya no están
en el tablero (mergeadas, cerradas) se descartan solas. Con **🔔 Avisos
activados** además suena un sonido y sale una notificación del sistema (pide
permiso la primera vez); se recuerda entre recargas. El navegador no deja
sonar audio hasta el primer clic en la página tras cargarla.

Usa el `gh` del mismo entorno que el repo (en WSL, el de la distro): `@me` es
esa sesión. Las búsquedas van en paralelo y cada sección puede fallar por su
cuenta (p. ej. un timeout de red) sin tumbar a las demás.

### Temas
El botón **Tema** de la cabecera cambia al momento (fondo incluido) entre
**Classic** (azul) y **540** (negro y amarillo), y se recuerda en el navegador.
Solo cambian los colores decorativos: los que significan algo (tipos de issue,
círculo rojo de avisos, estados de review y checks) son iguales en los dos.

## 🧱 Cómo está hecho

Un servidor de Node sin dependencias (`server.mjs` + `lib/`) que contesta JSON
en `/api/...`, y una página en `public/` hecha con HTML, CSS y módulos de
JavaScript que el navegador carga tal cual (sin paso de compilación). Cada
pestaña tiene su carpeta en `public/js/` y su hoja en `public/css/`.

Mapa completo, quién guarda cada dato y recetas para añadir cosas:
[`docs/organizacion.md`](docs/organizacion.md).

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
   Si cambias algo de `public/`, reinicia el servidor: la página se lee al arrancar.
4. Para pararlo, **Ctrl+C**. `wsl.exe` (git y gh en WSL) comparte la consola y
   la deja en modo "crudo", donde Ctrl+C llega como un carácter más en vez de
   como interrupción: por eso el servidor lee él mismo la entrada y se cierra
   al ver ese carácter.

## ⚙️ Configuración (`config.json`)

| Campo | Qué es |
|---|---|
| `sources` | Array de `{ label, path }`. Una entrada por sitio donde vivan sesiones de Claude Code (p. ej. Windows nativo y una distro WSL vía `\\wsl.localhost\...`). |
| `repos` | Opcional. Array de `{ label, path }` con repos git locales a mostrar en la pestaña Ramas. `path` puede ser una ruta de Windows o una ruta WSL (`\\wsl.localhost\<Distro>\...`); en ese segundo caso, git se ejecuta dentro de la distro vía `wsl.exe` para evitar el aviso de "dubious ownership". |
| `port` | Puerto HTTP del servidor. |
| `host` | Opcional. Dirección en la que escucha (por defecto `127.0.0.1`, solo esta máquina). |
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
