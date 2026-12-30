# ✨ Qué hace klawMo, pestaña a pestaña

El detalle de cada pestaña. Para instalarlo y configurarlo, ver el [README](../README.md).

## Pestaña Sesiones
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

## Pestaña Ramas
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
- **Abrir carpeta** (📂) abre en el explorador de archivos el worktree donde
  está abierta la rama (sacado de `git worktree list`; el servidor nunca acepta
  una ruta enviada por el navegador). Las ramas que no están en ningún worktree
  solo existen dentro de `.git`, así que no tienen carpeta y el botón sale
  deshabilitado.
- La rama por defecto sale siempre la primera, luego la activa, y el resto de
  más reciente a más antigua.
- Pensada para detectar y limpiar ramas de review/backup que se van quedando
  colgadas.

## Pestaña Repo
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
pedido tú; si los ha pedido otra persona la tarjeta sigue roja, pero sin la
etiqueta. Tu última review va en una etiqueta con su color: **Tú ✓** verde,
**Tú ✗** rojo y **Tú 💬** amarillo.

**CI de tus PRs**: en las PRs que has abierto tú, justo después del número,
un punto con los checks del último commit: 🟠 naranja latiendo (en marcha),
🔴 rojo (ha fallado), 🟢 verde (ha pasado) o ⚪ gris (ese commit no tiene CI).
Sale de la carga completa de GitHub, así que puede tardar hasta ~5 min en
cambiar (que acabe el CI no cambia la fecha de la PR).

**Lanzar una review (🔍 Revisar)**: las tarjetas de "Me piden review" y las
re-reviews ("↻ Te toca revisar") tienen un botón que abre en **Orca** una
pestaña nueva en el checkout principal del repo con
`claude --dangerously-skip-permissions "/review <PR>"` (sin pedir permiso para
cada comando, como el resto de tus sesiones: si no, la review se queda parada
en el primero)
(vía `orca terminal create`). El comando y el prompt salen de `"review"` en
`config.json`, y la ruta de Orca de `"orca.cli"` (ver
[Configuración](../README.md#️-configuración)). La skill de review del repo hace el resto
(worktree, análisis…) y **no envía nada sin tu OK**: el último paso lo das en
esa pestaña. En el [modo 2](../README.md#-modos-de-trabajo) la skill revisa la
rama en la que está, así que el prompt de serie le pide a Claude que traiga
antes la rama de la PR a un worktree aparte (`review/<PR>`). El navegador solo manda el número de la PR; el servidor lo valida
y llama a Orca sin pasar por una shell.

**Review en curso**: mientras hay una review de una PR en marcha (lanzada con
el botón o a mano en cualquier sesión de Claude de ese repo; no las
`--headless` del vigilante automático), su tarjeta lleva el **borde girando** y
una franja con la fase: "🔄 Analizando la review" (el workflow de review está
trabajando o la sesión escribe) o "⏳ Review lista · esperando tu OK" (más
lento). Sale de las sesiones de Claude (el mensaje `/review <PR>` o el
`review.prompt` que hayas configurado, la carpeta
de la skill para saber el repo) y del estado del workflow
(`<sesión>/workflows/*.json`). Deja de girar en cuanto GitHub tiene una review
tuya posterior al `/review`, o en cuanto **cierras la sesión**: Claude Code
lleva un registro de sesiones vivas en `~/.claude/sessions/<pid>.json` y se
comprueba que ese proceso siga existiendo en WSL o Linux (`/proc/<pid>`, comparando
su arranque para no confundirlo con otro proceso que reutilice el pid). Una
sesión viva y parada sí te está esperando. En Windows y Mac nativos no hay
`/proc`: ahí la review se da por abandonada tras 1 h sin moverse. Para verlo sin lanzar nada:
`?demo=reviewing`.

La fase sigue **de quién es el turno**, lo mismo que ve el chat: en cuanto
Claude termina de contestar (o te pregunta algo) pasa a "lista", aunque acabe
de escribir. Si está trabajando de verdad (una herramienta larga, un push)
sigue girando aunque no escriba nada, hasta 30 min sin moverse.

**Tipos y colores**: las reviews de PRs de compañeros van como siempre; el
trabajo sobre **tus** PRs tiene su texto y su color: 🔍 autorrevisión (cian),
💬 revisión de comentarios (violeta) y 🛠️ aplicar cambios (naranja). Estos
tres se abren en el espacio de Orca del **worktree de la rama** si lo tienes,
y si no en la carpeta principal (al lanzarlo, el aviso te dice dónde).

**Qué worktree es**: da igual en qué carpeta del disco esté, vale cualquiera de
`git worktree list`. Si tu rama local no se llama como la de la PR (p. ej.
`mi-rama.copia` que sigue a `origin/mi-rama`), se reconoce por su upstream; si
varios worktrees siguen a la misma rama, no se elige ninguno. Con la misma regla
se sabe qué pestañas de Orca y qué sesiones de Claude son del repo. La lista se
guarda un minuto: un worktree recién creado puede tardar eso en contar.

**✓ Terminar**: la franja y el chat llevan un ✓ para dar por terminada
cualquier review desde klawMo sin cerrar su pestaña de Orca (p. ej. ya
aplicaste los cambios y no quieres verla más como "lista"). Se guarda en
`.klawmo/finished-reviews.json`; si en esa sesión vuelves a lanzar el prompt,
vuelve a contar.

**Push en marcha**: cuando cualquier sesión de Claude del repo está haciendo
`git push` (también en segundo plano), la tarjeta de la PR de esa rama (o la
de la review o pestaña fijada de esa sesión) lleva el borde en lima y la
franja "⬆ Subiendo cambios a la PR". Un push de más de 10 min (30 si va en
segundo plano) se da por colgado.

**Pestañas fijadas (📌)**: en una PR o issue sin review en curso, si eliges
una pestaña en "🗂️ Ya abiertas en Orca" se queda fijada y se comporta como
una review: borde y franja en rosa (🤖 Agente trabajando / 📌 Agente
esperando) y su chat sale al abrir la tarjeta. Se guarda en
`.klawmo/pinned-tabs.json`. Una review de verdad manda sobre ella. Se suelta
con **✕ Soltar** (en el chat o en la franja) o sola al cerrar la pestaña. Al
abrir una tarjeta, el servidor ya busca la conversación de cada pestaña de la
lista, así que al pulsarla el chat sale al momento.

**Chat con Claude de la review** (explicado con esquemas en
[`chat-de-review.md`](chat-de-review.md)): al abrir una PR con review en curso, la
ventana se parte en dos: la PR a la izquierda y la conversación de la sesión
de la review a la derecha, cada mitad con su scroll. La conversación se lee
del `.jsonl` de la sesión (solo la cadena principal; las herramientas
seguidas se agrupan en una línea plegable) y se actualiza cada segundo. Lo que
escribes se manda a **la pestaña de Orca de esa review y a ninguna otra**
(`orca terminal send`: Orca pega el mensaje entero, con sus saltos de línea,
y pulsa Enter). La pestaña se conoce por el handle que devuelve
`terminal create` al lanzar la review (guardado en `.klawmo/review-terminals.json`);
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

### Seguridad

Como esa sesión ejecuta comandos sin pedir permiso, el
servidor solo escucha en `127.0.0.1` y `::1` (nadie de la red llega; las
dos porque `localhost` prueba primero `::1` y, sin nadie ahí, cada petición
tardaba ~200 ms más), solo atiende peticiones con `Host`
`localhost`/`127.0.0.1`/`[::1]` y su puerto (contra *DNS rebinding*: una web
que apunte un dominio suyo a tu máquina), y todo lo que cambia algo
(POST/DELETE) tiene que venir de la propia página (`Origin`) y llevar un
token secreto que va dentro del `index.html` (lo mete el servidor al servirlo). El token se genera una vez y se
guarda en `.klawmo/token` (ignorado por git), así que reiniciar el servidor
no deja colgada una pestaña ya abierta.

**Commits en la conversación**: en la ventana de una PR, los commits van
intercalados por fecha con los comentarios y las reviews, como en GitHub: los
seguidos se juntan en un bloque ("ana subió 2 commits") y cada uno lleva
el resultado de sus checks (✓ verde, ✗ rojo, punto amarillo si siguen en
marcha, gris si no tiene) y enlace al commit. Así se ve de un vistazo si
después de pedir cambios se ha subido algo. Salen en la misma consulta GraphQL
del detalle (`commits(last: 30)` con `statusCheckRollup`). Ojo: un check que
termina no cambia la fecha de la PR, así que su resultado se ve en la
siguiente carga completa (como mucho 5 min).

**PRs bloqueadas**: si una PR cierra alguna issue (task, concern, bug, use
case… las enlazadas con "Fixes #N", "Resolves #N"…) cuyo **Status en el
tablero de Projects es "Blocked"**, o cuyo **padre** lo está (p. ej. el use
case de la task), la tarjeta lleva arriba una franja roja con rayas: "⛔
Bloqueada · #N" (al pasar el ratón dice qué issue es, por qué y si es el
padre). En la ventana de detalle, la fila "Issue enlazada" muestra cada issue
con su tipo y su Status, y debajo su padre.

Con `github.blockedByDependencies` (de serie en el [modo 2](../README.md#-modos-de-trabajo))
también cuentan las **dependencias de GitHub**: una issue *bloqueada por* otra
que sigue abierta bloquea la PR igual (las que bloquean y ya están cerradas no
cuentan). En la ventana sale "⛔ bloqueada por #M" junto a la issue. Y las
issues de "Asignado a mí" bloqueadas así llevan su propia franja ("⛔
Bloqueada · por #M") y la fila "Bloqueada por" en su ventana, para no empezar
algo que todavía no se puede hacer.

**Review automática** (`github.reviewBots`, de serie en el modo 2): si un bot
revisa las PRs en la CI, su último veredicto sale aparte en la tarjeta, sin
mezclarse con las reviews de personas: **🤖 ✓** verde (aprobó), **🤖 ✗** rojo
(pidió cambios) o **🤖 💬** amarillo (comentó). Si es de un commit anterior al
último, sale en gris y cursiva: el bot todavía no ha mirado lo nuevo. En la
ventana va en la fila "Review automática" (quién y cuándo), en 🆕 Novedades
sale si ha cambiado ("Review automática: comentada → cambios pedidos") y en
**tus** PRs avisa cuando da un veredicto nuevo sobre el último commit. También
basta con su review para que salgan 💬 Revisar Comentarios, 🛠️ Aplicar Cambios
y 🤖 Abrir agente; el color de la tarjeta sigue siendo solo de las personas.

**Riesgo** (`github.riskLabelPrefix`, de serie en el modo 2): las etiquetas de
riesgo como `risk:high` salen en la tarjeta y en la ventana: **⚠ low** verde,
**⚠ medium** amarillo, **⚠ high** rojo.

**PRs apiladas**: si la rama base de una PR es la de otra PR abierta, la tarjeta
lleva **↳ sobre #N**, y la de debajo **↑ 1 encima** (al pasar el ratón, sus
títulos). En la ventana, la fila "Pila" enseña la pila entera desde la rama de la
que sale, con todas sus ramificaciones, el autor y el estado de cada PR, y la
que estás viendo resaltada. Al pulsar una se abre en la misma ventana si está
en el tablero, y si no en GitHub. Cuentan todas las PRs abiertas del repo,
también las de otros (menos las ramas de forks, que pueden llamarse igual sin
ser la misma). Un cambio en una PR ajena puede tardar hasta 5 min en verse.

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

En repos sin tipos de issue (`github.hierarchy: "parent"`, de serie en el
modo 2) se apila igual cada **sub-issue bajo su padre**, sea épica, sub-épica
o lo que sea, y el padre lleva cuántas de sus sub-issues están hechas. En ese
caso ▶ Resolver no sale en las issues que tienen sub-issues: se resuelven sus
hijas.

**Árbol de issues** (en los dos modos): la columna solo apila un nivel, así que el icono de árbol de la cabecera de
"Asignado a mí" abre una ventana con las épicas **enteras** de lo que tienes
asignado, a cualquier profundidad y con las issues de otros y las cerradas:

- Dos vistas (se recuerda la última): **Esquema**, cajas de izquierda a derecha
  con cada nivel en su columna y los padres siempre a la vista al bajar; y
  **Lista**, una fila por issue con todas sus etiquetas. En el esquema, al
  pasar por una caja sale el resto del detalle y se resaltan en rojo las issues
  que la bloquean.
- **Estado** de cada issue: hecha, con PR, en marcha (worktree local o Status
  del tablero "In progress"), bloqueada o se puede empezar. Arriba, cuántas hay
  de cada (sin contar las que agrupan a otras). Los padres llevan un anillo con
  sus sub-issues hechas.
- **⛔ #N**: qué issue abierta la bloquea, aunque ya tenga PR. Al pulsarlo te
  lleva a ella dentro del árbol. En el modo 1 las dependencias de GitHub no
  cuentan como bloqueo (`github.blockedByDependencies`), solo el Status.
- **PR**: abierta, en borrador, aprobada, con cambios pedidos o mergeada.
  También las apiladas sobre la rama de otra PR, que GitHub no enlaza con su
  issue: se leen del "Resolves #N" de su descripción.
- Al pulsar una issue se abre su ventana encima; Escape vuelve al árbol. La
  flecha pliega y despliega su rama (las cerradas salen plegadas).

Se prepara por detrás cada vez que se recarga el tablero, junto con el detalle
de las issues que no están en él, así que al abrirlo (o al pulsar una issue)
sale al momento. Si tiene más de un minuto se actualiza solo (~1 s) mientras lo
ves; **↻ Actualizar** lo recarga ya. El último se guarda en
`.klawmo/issue-tree.json`.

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

**Si GitHub falla**: un fallo pasajero (502, 503, 504 o la conexión cortada)
se reintenta una vez a los 2 s. Si vuelve a fallar, esa columna enseña lo de
la carga anterior con el aviso "No se pudo cargar del todo: … (se ve lo de la
carga anterior)", y la siguiente vuelta lo pide todo de nuevo.

**Sin esperas al abrir**: cada carga completa se guarda en `.klawmo/github-cache.json`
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

## Temas
El botón **Tema** de la cabecera cambia al momento (fondo incluido) entre
**Classic** (azul) y **540** (negro y amarillo), y se recuerda en el navegador.
Solo cambian los colores decorativos: los que significan algo (tipos de issue,
círculo rojo de avisos, estados de review y checks) son iguales en los dos.

