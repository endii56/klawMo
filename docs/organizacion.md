# 🗂️ Cómo está organizado el repo

klawMo son dos mitades que hablan por HTTP en tu máquina:

- **El servidor** (`server.mjs` + `lib/`) lee los `.jsonl` de Claude Code, ejecuta
  `git`/`gh`/`orca` y contesta JSON en `/api/...`.
- **La página** (`public/`) es HTML, CSS y JavaScript sin compilar. El
  navegador la carga tal cual, sin Vite, ni webpack, ni `npm install`.

```
 NAVEGADOR                                   SERVIDOR (node server.mjs)
 ═════════                                   ══════════════════════════

 public/index.html ──── GET / , /css, /js ──► lib/static.mjs   (public/ desde memoria)
        │
        └─ js/main.js                         lib/routes.mjs   (la API)
             ├─ sessions/  ── GET /api/sessions ───────► lib/sessions-worker.mjs ⇢ sessions.mjs ──► ~/.claude/projects/*.jsonl
             ├─ branches/  ── GET /api/branches… ──────► lib/branches.mjs ──► git (local o en WSL)
             └─ repo/      ── GET /api/github ─────────► lib/github.mjs   ──► gh api graphql
                  │        ── GET /api/reviews ────────► lib/sessions-worker.mjs (reviews en curso)
                  └─ chat  ── /api/repo/…/review/N/* ──► lib/chat.mjs + lib/orca.mjs ──► Orca
```

Antes de llegar a cualquiera de los dos lados, `server.mjs` pasa los cerrojos de
seguridad: Host, Origin y token (ver [Seguridad](funcionalidades.md#seguridad) y
[`chat-de-review.md`](chat-de-review.md)).

## Árbol

```
klawMo/
├── server.mjs              arranque: config, seguridad, reparte cada petición, Ctrl+C
├── lib/                    SERVIDOR
│   ├── config.mjs          config.json + valores por defecto, modos de trabajo, prompt de review, .klawmo/
│   ├── http.mjs            sendJson / readJsonBody
│   ├── static.mjs          sirve public/ desde memoria (ETag, modulepreload, token)
│   ├── routes.mjs          la API: cada /api/... llama a su módulo
│   ├── sessions.mjs        sesiones de Claude Code (.jsonl) y reviews en curso
│   ├── sessions-worker.mjs lo anterior, en un hilo aparte (ver Rendimiento)
│   ├── chat.mjs            .jsonl de una sesión → mensajes del chat
│   ├── parser.mjs          lee solo las líneas nuevas de un .jsonl
│   ├── pricing.mjs         precios de serie y coste por modelo
│   ├── branches.mjs        ramas, worktrees y sus PRs
│   ├── github.mjs          tablero de GitHub (GraphQL) + copia en .klawmo/github-cache.json
│   ├── issue-tree.mjs      árbol de issues: épicas enteras de lo que tengo asignado
│   ├── orca.mjs            lanzar review, localizar su pestaña, escribirle
│   └── exec.mjs            ejecutar comandos (en Windows o dentro de WSL)
├── public/                 PÁGINA
│   ├── index.html          solo la estructura (sin estilos ni código)
│   ├── css/                un fichero por zona
│   └── js/                 módulos ES (import/export), ver abajo
├── scripts/
│   └── doctor.mjs          "npm run doctor": revisa el entorno y dice qué falta
├── .klawmo/                estado local (token, caché de GitHub, pestañas de Orca), ignorado
└── docs/                   esto y chat-de-review.md
```

## La página por dentro (`public/js/`)

Cada carpeta es una pestaña y `core/` es lo que comparten todas:

```
js/
├── main.js               ARRANQUE: importa todo y pone en marcha cargas y sondeos
├── core/
│   ├── api.js            token + postRepoAction (todo POST/DELETE pasa por aquí)
│   ├── format.js         fechas, rutas, tamaños, escapeHtml (sin DOM ni estado)
│   └── ui.js             anillo de carga, capa "Borrando…", toasts
├── tabs.js               cambiar de pestaña
├── theme.js              tema Classic / 540
├── background.js         fondo animado (WebGL)
├── sessions/
│   └── sessions.js       pestaña Sesiones entera
├── branches/
│   ├── branches.js       carga, pintado y clics
│   ├── render.js         HTML de las filas
│   ├── actions.js        borrar rama / worktree, abrir carpeta, borrado en lote
│   └── selection.js      ramas marcadas
└── repo/
    ├── data.js           ★ datos de GitHub y su carga cada 30 s
    ├── constants.js      columnas, estados de review, claves "repo#numero"
    ├── board.js          tablero: columnas, issues apiladas bajo su padre, clics en tarjetas
    ├── cards.js          HTML de una tarjeta
    ├── tree.js           árbol de issues (icono junto a "Asignado a mí")
    ├── stacks.js         PRs apiladas: etiquetas de la tarjeta y fila "Pila"
    ├── pins.js           fijar arriba / mandar al final
    ├── seen.js           círculo rojo, contador y foto de "la última vez"
    ├── notify.js         qué ha cambiado y cómo se avisa
    ├── reviews.js        🔍 Revisar y reviews en curso
    ├── demo.js           ?demo=...
    ├── modal.js          ★ ventana de la PR: abrir, refrescar, cerrar
    ├── modal-anim.js     animación tarjeta → ventana
    ├── detail.js         datos, descripción y novedades de la ventana
    ├── conversation.js   línea de tiempo (comentarios, reviews, hilos, commits)
    ├── chat.js           ★ chat con la sesión de la review
    └── chat-markdown.js  Markdown de las respuestas de Claude
```

★ = los módulos con estado principal. Los demás leen de ellos.

### Quién manda sobre qué

Cada dato vive en **un solo módulo** y es el único que lo cambia. Los demás lo
importan y solo lo leen. Un `import` en JavaScript es una referencia viva: si
`data.js` cambia `githubData`, quien lo importa ve el valor nuevo.

| Dato | Vive en | Lo cambia |
|---|---|---|
| `githubData`, `githubItems` (lo que hay en GitHub) | `repo/data.js` | `loadGithub` |
| `reviewActivity` (reviews en curso) | `repo/reviews.js` | `pollReviews` |
| `modalKey`, `modalClosing` (ventana abierta / cerrándose) | `repo/modal.js` | `openModal` / `closeModal` |
| `chat` (chat abierto) | `repo/chat.js` | `startChat` / `stopChat` |
| `unseen`, `snapshots` (novedades sin ver, fotos) | `repo/seen.js` | (`Map`: se modifican, no se reasignan) |
| `pins` | `repo/pins.js` | `togglePin` |
| `branchRepos`, `prsByRepo`, `sizesByRepo` | `branches/branches.js` | sus `load…` |

### Un ciclo de actualización del tablero

```
 main.js ── cada 30 s ──► data.loadGithub()
                            │  GET /api/github
                            ├─► notify.diffGithub(antes, ahora)  → avisos
                            ├─► board.renderGithub()             → columnas y tarjetas (cards.js)
                            ├─► seen.updateRepoBadge()           → contador de la pestaña
                            └─► modal.openModal(…, refresh)      → si la ventana está abierta
                                   └─ guarda/restaura desplegables y scroll
```

### Ciclos entre módulos

Hay `import` que van en los dos sentidos (p. ej. `board.js` pinta con
`cards.js`, y `pins.js` llama a `board.renderGithub` al fijar). En módulos ES
eso no da problemas mientras **nadie use lo importado al cargarse**, solo
dentro de funciones. Por eso la regla:

> Al cargarse, un módulo solo declara funciones, engancha sus botones y lee lo
> que tenga guardado en el navegador. Todo lo que **arranca** algo (cargas,
> `setInterval`) está en `main.js`.

## Estilos (`public/css/`)

Se cargan en este orden desde `index.html`. El orden importa: si dos reglas
pesan lo mismo, gana la última.

| Fichero | Qué lleva |
|---|---|
| `theme.css` | Variables de color de los temas Classic y 540 |
| `base.css` | Página, cabecera, tarjetas, tablas, botones comunes, avisos, capa de borrado |
| `tabs.css` | Pestañas, botón de tema, anillo de carga |
| `sessions.css` | Buscador de sesiones |
| `branches.css` | Tablas de ramas |
| `board.css` | Tablero, tarjetas y sus franjas, borde de review en curso |
| `modal.css` | Ventana de la PR, animación, novedades, datos |
| `tree.css` | Ventana del árbol de issues |
| `chat.css` | Chat de la review |
| `conversation.css` | Línea de tiempo, hilos de código, commits, Markdown de GitHub |

## Rendimiento

### El servidor nunca se queda atascado

Node atiende todo en un solo hilo: si algo lo ocupa, lo demás espera en la cola. Leer las
sesiones por la ruta de red de WSL (`\wsl.localhost...`) son cientos de lecturas
**síncronas** (~1-2 s, y hasta 10 s la primera vez), así que antes cada lectura dejaba en espera
los ficheros de la página, las respuestas de GitHub y el chat.

```
 HILO PRINCIPAL (server.mjs)                     WORKER (sessions-worker.mjs)
 ═══════════════════════════                     ════════════════════════════
 página, GitHub, chat, Orca   ── "dame las reviews" ──►  sessions.mjs + su caché
 (siempre libre)              ◄── lista de reviews ────  lee los .jsonl de WSL
```

- **`lib/sessions-worker.mjs`** mete `sessions.mjs` en otro hilo. El hilo principal pide y
  espera (promesas) y sigue atendiendo mientras tanto. Si el worker se cae, la siguiente
  petición arranca otro.
- **La lista de sesiones solo se pide con su pestaña a la vista** (`main.js`): antes se pedía
  cada 2 s estando en cualquier pestaña.
- **GitHub sin esperas** (`lib/github.mjs`): la última carga se guarda en `.klawmo/github-cache.json`.
  Al arrancar el servidor (o al abrir la página, con `?fast=1`) se contesta al momento con lo
  que haya, marcado `stale`, y se actualiza por detrás. La página vuelve a preguntar a los 2 s.

| Medido en esta máquina | Antes | Ahora |
|---|---|---|
| Página mientras se leen sesiones (servidor recién arrancado) | 13 s | 0,007 s |
| Página mientras se leen sesiones (en marcha) | 2,2 s | 0,003 s |
| Tablero al abrir la página | ~3-4 s | 0,5 s |
| Tablero al reiniciar el servidor | 12-37 s | 0,04 s (y lo nuevo a los ~6 s) |

### Muchos ficheros, sin coste

Que la página esté en ~37 ficheros en vez de uno no la hace más lenta:

- **Todo desde memoria**: el servidor lee `public/` al arrancar y no vuelve a
  tocar el disco.
- **Todos a la vez**: el servidor mete en `index.html` un
  `<link rel="modulepreload">` por cada módulo (`lib/static.mjs`). Así el
  navegador los pide en paralelo nada más empezar, en vez de ir
  descubriéndolos `import` a `import`.
- **Sin volver a mandarlos**: cada fichero lleva su huella (ETag). Al recargar,
  el navegador pregunta "¿ha cambiado?" y el servidor contesta `304` sin
  cuerpo.

## Recetas

- **Cambiar algo de la página** (`public/`): reinicia el servidor (Ctrl+C y
  `npm start`) y recarga. El servidor lee `public/` al arrancar.
- **Añadir un módulo JS**: créalo en su carpeta, `export` lo que vayan a usar
  otros, impórtalo donde haga falta (o en `main.js` si solo engancha botones).
  El precargado (`modulepreload`) lo coge solo.
- **Añadir una hoja CSS**: añade su `<link>` en `public/index.html`, en el
  sitio que le toque según el orden de arriba.
- **Añadir un endpoint**: en `lib/routes.mjs`. Si cambia algo (POST/DELETE),
  la página lo llama con `JSON_HEADERS` o `postRepoAction` de `core/api.js`,
  que ya llevan el token.
- **Pintar algo nuevo con datos de fuera**: pásalo siempre por `escapeHtml`
  (`core/format.js`). El HTML de GitHub, por `sanitizeHtml` (`repo/detail.js`).
