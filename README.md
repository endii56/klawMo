# 🦉 klawMo

Panel local para trabajar con Claude Code y GitHub desde el navegador. Lee los
`.jsonl` que Claude Code escribe en `~/.claude/projects` y tira de `git` y `gh`:
no hay base de datos, ni dependencias, ni nada que salga de tu máquina.

- **Sesiones**: todas tus sesiones de Claude Code en vivo, con fechas, coste,
  buscador, copiar `claude --resume` y borrado.
- **Ramas**: las ramas locales de tus repos con su PR, cuánto ocupa cada
  worktree y borrado seguro (de una en una o en lote).
- **Repo**: tablero de GitHub (me piden review, mis PRs, revisadas por mí,
  asignado a mí) con avisos de novedades, línea de tiempo de cada PR y el
  botón **🔍 Revisar**, que lanza una review con Claude en Orca y te deja
  hablar con ella desde la propia PR.

Funciona en Windows (también con repos en WSL), Mac y Linux, y se adapta a
dos formas de organizar el trabajo en GitHub ([modos de trabajo](#-modos-de-trabajo)).

## 🚀 Instalación

**Necesitas**: Node 18 o más, `git` y [`gh`](https://cli.github.com/) con
sesión iniciada (`gh auth login`). Para lanzar reviews, además, Orca y Claude
Code. `git`, `gh` y `claude` tienen que estar **en el mismo entorno que el
repo**: si el repo vive en WSL, instalados dentro de WSL.

1. Copia la config de ejemplo y pon tus repos:
   ```bash
   cp config.example.json config.json
   ```
   Según dónde tengas el repo:
   - **Mac / Linux**: `"~/proyectos/mi-repo"`
   - **Windows**: `"C:\\Users\\yo\\proyectos\\mi-repo"` (o `"~/proyectos/mi-repo"`)
   - **Windows con el repo en WSL**: `"\\\\wsl.localhost\\Ubuntu\\home\\yo\\proyectos\\mi-repo"`.
     Añade también las sesiones de Claude de WSL a `sources`:
     `{ "label": "wsl", "path": "\\\\wsl.localhost\\Ubuntu\\home\\yo\\.claude\\projects" }`
2. Comprueba que está todo en su sitio:
   ```bash
   npm run doctor
   ```
   Repasa Node, el modo de trabajo, las sesiones, Orca y, por cada repo, git,
   la sesión de `gh` (que pueda ver el repo y tenga el permiso `read:project`
   para el tablero de Projects), `claude` y las skills que usan los botones.
   No cambia nada: solo dice qué falta (❌) o qué conviene mirar (⚠️).
3. Arranca:
   ```bash
   npm start
   ```
   y abre `http://localhost:7878`. Para pararlo, **Ctrl+C**.

## 🔀 Modos de trabajo

No todos los repos se organizan igual, así que klawMo tiene dos modos. El modo
cambia los **valores por defecto** de los botones y cómo se leen las issues;
todo lo que pongas en `config.json` sigue mandando.

Se elige con `"running_mode"` en `config.json` (`1` si no se pone) o con la
variable de entorno `KLAWMO_RUNNING_MODE`, que manda sobre el fichero:

```bash
KLAWMO_RUNNING_MODE=2 npm start           # Mac / Linux / Git Bash
$env:KLAWMO_RUNNING_MODE=2; npm start     # PowerShell
```

| | Modo 1: épicas → use cases → tasks | Modo 2: épicas → tareas con sub-issues |
|---|---|---|
| **Jerarquía** | Tipos de issue de GitHub: las tasks se apilan bajo su **use case** | Sin tipos: cada sub-issue se apila bajo su **padre**, sea lo que sea |
| **Bloqueos** | Status `Blocked` en el tablero de Projects | Además, las dependencias de GitHub: una issue **bloqueada por** otra abierta |
| **🔍 Revisar** | `/review <PR>`: la skill prepara su worktree | Trae la rama de la PR a un worktree y aplica `/review` (que revisa la rama actual contra la base) |
| **Autorrevisión** | Prompt libre | `/review` en el worktree de tu rama |
| **💬 Comentarios / 🛠️ Aplicar** | Prompts libres que explican o aplican y contestan en los hilos | `/pr-comments <PR>` y `/pr-comments --auto <PR>` |
| **▶ Resolver** | `/resolve-task <issue>` | `/implement <issue>` (para antes de `/commit-push` con ▶ Sin PR) |
| **Review automática** | — | La review que deja un bot en la CI sale aparte en cada PR (🤖 ✓ / ✗ / 💬) y avisa cuando cambia |
| **Riesgo** | — | Etiquetas `risk:low` / `risk:medium` / `risk:high` en la tarjeta |

En el modo 2, las ramas `<issue>-algo` y `<algo>/issue-<issue>-…` cuentan como
el worktree de esa issue, y una PR que cierra su issue con `Resolves #N` se
enlaza igual que con `Fixes #N`.

**Ajustes de cada modo**: lo que pongas dentro de `"running_modes"` solo vale
en ese modo y manda sobre lo de fuera. Útil si usas los dos modos con prompts
propios:

```json
"running_modes": {
  "1": { "review": { "prompt": "/review {pr}" } },
  "2": { "resolve-task": "/implement {pr}" }
}
```

Ojo: un prompt puesto **fuera** de `running_modes` vale en todos los modos y
tapa el del modo. `npm run doctor` avisa si pasa.

## ⚙️ Configuración

Solo hace falta poner lo que cambia en tu máquina: lo demás tiene valores por
defecto (`lib/config.mjs`). Las rutas admiten `~` (tu carpeta de usuario) y
variables de entorno (`${HOME}`, `%LOCALAPPDATA%`).

| Campo | Por defecto | Qué es |
|---|---|---|
| `running_mode` | `1` | [Modo de trabajo](#-modos-de-trabajo): `1` o `2`. La variable de entorno `KLAWMO_RUNNING_MODE` manda sobre él. |
| `running_modes` | — | Ajustes que solo valen en un modo: `{ "1": { … }, "2": { … } }`, con las mismas claves que el resto de esta tabla. |
| `repos` | `[]` | Repos que salen en Ramas y Repo: `[{ "label", "path" }]`. Con una ruta de WSL, git y gh se ejecutan dentro de la distro. |
| `sources` | `~/.claude/projects` | Dónde están las sesiones de Claude Code. Una entrada por sitio (p. ej. Windows y WSL). |
| `port` | `7878` | Puerto del servidor. |
| `host` | `127.0.0.1` y `::1` | Dirección en la que escucha (solo tu máquina). |
| `activeThresholdSeconds` | `14400` | Hasta cuántos segundos sin actividad una sesión sale como reciente (punto verde). |
| `orca.cli` | se busca solo | Ruta del CLI de Orca. Si no se pone, se busca donde lo instala Orca en Windows y Mac, y si no, `orca` del PATH. |
| `review.command` | `"claude"` | Lo que se abre en la pestaña de Orca al pulsar 🔍 Revisar. |
| `review.args` | `["--dangerously-skip-permissions"]` | Sus argumentos. ⚠️ Con esta opción Claude ejecuta comandos **sin pedirte permiso** (si no, la review se para en el primero). Enviar la review sigue necesitando tu OK. Quítala si prefieres aprobar cada paso. |
| `review.prompt` | `"/review {pr}"` (modo 2: trae la rama a un worktree y aplica `/review`) | Primer mensaje para Claude; `{pr}` es el número de la PR. Vale cualquier texto: klawMo lo usa también para reconocer las reviews en curso. Sin comillas dobles, `` ` ``, `$` ni `\`. |
| `self-review` | autorrevisión que busca bugs y mejoras | Primer mensaje para Claude al pulsar la 🔍 de una PR tuya (columna Mis PRs). Se abre en el espacio de Orca del **worktree de la rama** si lo tienes, y si no en la carpeta principal. Lleva `{pr}` y las mismas reglas que `review.prompt`. Puede ser solo el texto o un objeto `{ "command", "args", "prompt" }`; lo que falte sale de `review`. |
| `review-comments` | explica cada comentario y espera tu OK | Botón **💬 Revisar Comentarios** de la ventana de una PR tuya con review (comentada, aprobada o con cambios pedidos), de una persona o de un bot de `github.reviewBots`. Se abre en el **worktree de la rama** si lo tienes; si no, en la carpeta principal y klawMo le añade al prompt que te pregunte antes de tocar código. Mismo formato y reglas que `self-review`. |
| `apply-comments` | aplica los comentarios, los sube y responde en sus hilos | Botón **🛠️ Aplicar Cambios**: igual, pero sin pasar por la explicación. |
| `agent` | se pone en contexto con la PR y espera tus órdenes | Botón **🤖 Abrir agente** de la ventana de una PR tuya con review, para pedirle algo que no es de la review. Se abre en el **worktree de la rama** si lo tienes (si no, en la carpeta principal, con el mismo aviso). No cuenta como review: no ocupa el chat ni bloquea los otros botones. |
| `resolve-task` | `/resolve-task {pr}` (modo 2: `/implement {pr}`; `{pr}` es el número de la issue) | Botón **▶ Resolver** en las issues de "Asignado a mí" que no agrupan a otras (use cases, o padres con sub-issues en el modo 2) y aún no tienen worktree local (rama `tipo/<issue>-algo`, `<issue>-algo` o `algo/issue-<issue>-…`). Se abre en la carpeta principal del repo. |
| `resolve-task-no-pr` | lo mismo, pero parando antes del push y de crear la PR | Botón **▶ Sin PR**, al lado del anterior: implementa y verifica, y te deja el trabajo en local. |
| `github.bots` | `["copilot", "dependabot", "github-actions"]` | Autores que no cuentan como personas, además de los que GitHub marca como bot. |
| `github.statusField` | `"Status"` | Campo del tablero de GitHub Projects con el estado de las issues. |
| `github.blockedStatuses` | `["Blocked"]` | Valores de ese campo que marcan una PR como bloqueada. |
| `github.hierarchy` | `"useCase"` (modo 2: `"parent"`) | Cómo se apilan las issues: las tasks bajo su use case, o cada sub-issue bajo su padre. |
| `github.blockedByDependencies` | `false` (modo 2: `true`) | Si una issue **bloqueada por** otra abierta (dependencias de GitHub) bloquea también. |
| `github.reviewBots` | `[]` (modo 2: `["github-actions"]`) | Bots que revisan las PRs en la CI: su veredicto sale aparte en la tarjeta (🤖), avisa cuando cambia en tus PRs y activa los botones de comentarios. |
| `github.riskLabelPrefix` | `null` (modo 2: `"risk:"`) | Prefijo de las etiquetas de riesgo que salen en la tarjeta (`risk:high` → ⚠ high en rojo). |
| `prices` | precios de la API | Precio por modelo en USD por millón de tokens. Los actuales vienen de serie (`lib/pricing.mjs`); lo que pongas aquí manda. |

`config.json` no se sube a git. Lo que klawMo guarda para sí (token, caché de
GitHub, pestañas de Orca) va en `.klawmo/`, que tampoco.

## 🔒 Seguridad

klawMo puede escribir en una sesión de Claude que ejecuta comandos, así que
solo escucha en tu máquina (`127.0.0.1` y `::1`), rechaza peticiones con otro
`Host` y todo lo que cambia algo tiene que venir de la propia página con un
token secreto. Más detalle en [docs/funcionalidades.md](docs/funcionalidades.md#seguridad).

## 📚 Más documentación

- [Qué hace cada pestaña, en detalle](docs/funcionalidades.md)
- [Cómo está organizado el código](docs/organizacion.md): servidor en
  `server.mjs` + `lib/`, página en `public/` sin paso de compilación
- [Cómo funciona el chat de la review](docs/chat-de-review.md)
- [Detalles técnicos](docs/detalles-tecnicos.md): formato de los `.jsonl` y
  cómo se calcula la pestaña Ramas

## 📄 Licencia

© 2026 Endika. Todos los derechos reservados. Puedes descargarlo y usarlo
para ti o dentro de tu equipo, pero no redistribuirlo, publicar versiones
modificadas ni venderlo sin permiso. Ver [LICENSE](LICENSE).
