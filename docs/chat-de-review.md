# 🤖 Chat con Claude de la review

Cuando una PR tiene una review en curso (lanzada con **🔍 Revisar** o a mano con
`/review <PR>`), al abrirla en la pestaña **Repo** la ventana se parte en dos:

```
┌───────────────────────────────┬────────────────────────────────┐
│  PR #4803                     │  🤖 Claude · sesión de la review│
│                               │                    ⏹ Parar Orca↗│
│  Autor, rama, issue, checks…  │                                 │
│                               │                 /review 4803    │
│  Descripción                  │  ▸ 🔧 Bash ×9 · Workflow ×2     │
│                               │  ┌──────────────────────────┐   │
│  Conversación de GitHub       │  │ Review PR #4803 — …      │   │
│                               │  └──────────────────────────┘   │
│        (scroll propio)        │         (scroll propio)         │
│                               │  ┌──────────────────────┐┌────┐ │
│                               │  │ Pregúntale algo…     ││Env.│ │
│                               │  └──────────────────────┘└────┘ │
└───────────────────────────────┴────────────────────────────────┘
```

- **Izquierda:** la PR (lo mismo que la ventana normal).
- **Derecha:** la conversación de la sesión de Claude que está haciendo la
  review. Puedes escribirle: Enter envía, Shift+Enter hace un salto de línea.
- **⏹ Parar** manda Esc a Claude y **Orca ↗** salta a la pestaña de Orca.
- Si Claude te pregunta algo con opciones, salen botones `1`–`4`, `↑` `↓`,
  `Enter` y `Esc`.
- Si un envío falla, la burbuja se queda en rojo con el motivo (y sale en la
  consola del servidor).
- Una PR que ya tiene su sesión de review abierta lleva **🔍 Revisar**
  deshabilitado: se habla con esa sesión, no se abre otra.
- **Pestañas fijadas (📌):** si la PR no tiene review en curso y eliges una
  pestaña en "Ya abiertas en Orca", se queda fijada en esa PR y se comporta
  como una review: la tarjeta lleva su borde y su franja en rosa (🤖 trabajando
  / 📌 esperando) y al abrirla sale su chat al momento. Se guarda en
  `.klawmo/pinned-tabs.json`, así que sobrevive a un reinicio. Si la PR tiene
  una review de verdad, la review manda. Se suelta con **✕ Soltar** (en el chat
  o en la franja) o sola al cerrar la pestaña en Orca.

## Cómo funciona la conexión

```
 TU NAVEGADOR (klawMo)                 SERVIDOR klawMo (node)                 ORCA + CLAUDE
 ════════════════════                  ══════════════════════                 ═════════════

 ┌──────────────┬────────────┐
 │   PR #4803   │  🤖 Chat   │
 │              │            │
 │  (GitHub)    │ burbujas   │
 │              │            │
 │              │ [escribes] │
 └──────────────┴─────┬──────┘
                      │
   ① LEER (cada 1 s)  │  GET /review/4803/chat?from=N
   ───────────────────┼──────────────────────────►  ┌──────────────────────┐
                      │                             │ ¿4803 tiene review   │
                      │                             │ en curso? (lista en  │
                      │                             │ memoria, sin recorrer│
                      │                             │ WSL)                 │
                      │                             └─────────┬────────────┘
                      │                                       │ lee SOLO lo nuevo
                      │                                       ▼
                      │                             ~/.claude/projects/…/<sesión>.jsonl
                      │                             (Claude va apuntando ahí cada
                      │                              mensaje, herramienta y respuesta)
                      │                                       │
                      │   ◄── mensajes nuevos (~2 ms) ────────┘
                      │
   ② ESCRIBIR         │  POST /review/4803/send  {"text": "…"}
   ───────────────────┼──────────────────────────►  ┌──────────────────────┐
                      │   + token secreto           │ 🔒 ¿viene de la      │
                      │   + Origin: localhost       │ propia página?       │
                      │                             │ 🔒 ¿token correcto?  │
                      │                             │ 🔒 ¿review en curso? │
                      │                             └─────────┬────────────┘
                      │                                       │ busca SU pestaña:
                      │                                       │ .klawmo/review-terminals.json
                      │                                       │ (o "/review 4803")
                      │                                       ▼
                      │                             orca terminal send ────────►  ┌──────────────┐
                      │                               --terminal term_70dc…       │ pestaña Orca │
                      │                               --text "…" --enter          │ "review 4803"│
                      │                                                           │              │
                      │                                                           │ ❯ tu mensaje │
                      │                                                           │ ● Claude…    │
                      │                                                           └──────┬───────┘
                      │                                                                  │
                      │       Claude contesta y lo escribe en el .jsonl ◄────────────────┘
                      │                     │
                      └──── ① lo recoge en el siguiente segundo y aparece en el chat
```

**Las claves:**

1. **No hay un "Claude paralelo".** El chat de klawMo y la pestaña de Orca son
   **la misma sesión**. klawMo lee el historial que Claude ya escribe (el
   `.jsonl`) y teclea en su terminal a través de Orca. Por eso puedes escribir
   desde cualquiera de los dos sitios sin romper nada.
2. **Ida y vuelta por caminos distintos.** Lo que escribes va por Orca
   (`orca terminal send`); la respuesta vuelve leyendo el fichero. No hace
   falta una conexión en tiempo real con la terminal.
3. **Cerrojos 🔒.** El servidor solo escucha en tu máquina, solo acepta envíos
   de la propia página con su token y solo escribe en la terminal de esa
   review, nunca en otra.

### Cómo sabe cuál es "su" terminal

```
 ¿La lanzaste con 🔍 Revisar?
        │
   sí ──┴──► "orca terminal create" devuelve un handle (term_…)
        │     y klawMo lo guarda en .klawmo/review-terminals.json  ──► usa ese
        │
   no ──┴──► busca entre las terminales de Claude del repo
              la que arrancó con "/review <PR>" o retomó esa sesión
                     │
           ┌─────────┴──────────┐
        la encuentra         no aparece
           │                    │
     se puede escribir     chat de solo lectura
```

La búsqueda en Orca tarda ~0,5 s, así que se guarda 15 s y se rehace en
segundo plano: el chat nunca espera por ella.

### De dónde sale cada cosa del chat

| En el chat | En el `.jsonl` |
|---|---|
| `/review 4803` (etiqueta) | mensaje de usuario con `<command-name>` |
| Tus mensajes (burbuja a la derecha) | mensaje de usuario con texto |
| Respuestas de Claude (con formato) | bloques `text` del asistente |
| `▸ 🔧 Bash ×9 · Workflow ×2` (plegable) | bloques `tool_use` seguidos, agrupados |
| ❓ pregunta con opciones | `tool_use` de `AskUserQuestion` sin respuesta aún |
| 🔔 aviso centrado | `<task-notification>` (tarea en segundo plano terminada) |
| "Trabajando…" / "te toca" | último evento: turno en marcha o `end_turn` |

Solo se lee la cadena principal: lo que hacen los subagentes no es la
conversación contigo.

## Por qué va rápido

```
antes:  clic ──► recalcular reviews (2 s) ──► esperar a Orca (0,5 s) ──► +200 ms IPv6 ──► chat
ahora:  clic ──► copia guardada en el navegador (20 ms) ──► servidor con todo preparado (2 ms) ──► chat
```

| Truco | Qué evita |
|---|---|
| El servidor escucha en `127.0.0.1` **y** `::1` | `localhost` probaba primero IPv6, le rechazaban y reintentaba: +200 ms por petición |
| Reutilizar la lista de reviews en curso (la página ya la pide cada 5 s) | Recorrer cientos de sesiones por la ruta de WSL (~2 s) en cada consulta |
| Precalentar: al pedir las reviews, el servidor deja leída cada conversación y localizada su pestaña | Que el primer clic tenga que hacerlo todo |
| No esperar a Orca en la consulta del chat | ~0,5 s de `orca terminal list` |
| Leer el `.jsonl` de forma incremental | Releer el fichero entero (solo se procesan las líneas nuevas) |
| `localStorage` con la conversación de cada review en curso | Esperar al servidor al reabrir: se pinta al instante y luego se pide solo lo nuevo |
| Con el chat abierto, la lista de sesiones se pausa y las reviews se miran cada 15 s | Que el servidor (atiende de una en una) esté ocupado cuando el chat pregunta |
| Enviar sin `--wait-submit` | ~2 s esperando a confirmar que Claude empieza el turno |

Tiempos medidos: abrir el chat la primera vez ~170 ms, reabrirlo ~25 ms, cada
consulta al servidor ~2 ms.

## Seguridad

La sesión de la review corre con `--dangerously-skip-permissions`: escribirle es
como ejecutar comandos en tu máquina. Por eso:

```
 Petición que llega al servidor
        │
        ▼
 ¿Host = localhost / 127.0.0.1 / [::1] con el puerto?  ── no ──► 403
        │ sí                     (contra DNS rebinding: una web que apunte
        ▼                         un dominio suyo a tu máquina)
 ¿Es GET? ── sí ──► se atiende (otra web no puede leer la respuesta: CORS)
        │ no (POST / DELETE)
        ▼
 ¿Origin = la propia página?  ── no ──► 403
        │ sí
        ▼
 ¿Lleva el token correcto?  ── no ──► 403 ("recarga la página")
        │ sí
        ▼
 ¿La PR tiene review en curso y su pestaña de Orca?  ── no ──► 404 / 409
        │ sí
        ▼
 orca terminal send a ESA pestaña (sin shell de por medio)
```

- **Solo tu máquina:** escucha en `127.0.0.1` y `::1`; desde la red no se llega.
- **Token:** se genera una vez y se guarda en `.klawmo/token` (ignorado por
  git). Va dentro del `public/index.html` que sirve el servidor, así que solo lo conoce la propia página.
  Al reiniciar el servidor sigue siendo el mismo: una pestaña ya abierta sigue
  funcionando.
- **Texto:** se quitan los caracteres de control; máximo 10 000 caracteres.
- **Teclas sueltas:** solo `1`–`9`, `↑`, `↓`, espacio, `Enter` y `Esc`.

## Ficheros

| Fichero | Qué hace |
|---|---|
| `lib/chat.mjs` | Convierte el `.jsonl` de la sesión en mensajes del chat (incremental) |
| `lib/orca.mjs` | Lanza la review, localiza su pestaña y le manda texto/teclas |
| `lib/sessions.mjs` | Reviews en curso (`getReviewActivity`) y ruta del `.jsonl` de una sesión (se ejecuta en un hilo aparte: `lib/sessions-worker.mjs`) |
| `server.mjs` | Cerrojos de seguridad (Host, Origin, token) |
| `lib/routes.mjs` | Endpoints `/api/repo/<repo>/review/<PR>/{chat,send,key,focus}` y precalentado |
| `public/js/repo/chat.js` | Chat: sondeo, envío, teclas, copia en `localStorage` |
| `public/js/repo/chat-markdown.js` | Markdown de las respuestas de Claude |
| `public/js/repo/modal.js` | Ventana partida (abre y cierra el chat junto con la PR) |
| `.klawmo/review-terminals.json` | PR → pestaña de Orca de las reviews lanzadas desde klawMo (ignorado por git) |
| `.klawmo/token` | Token secreto (ignorado por git) |

## Si algo no va

| Síntoma | Causa probable |
|---|---|
| Burbuja roja "recarga la página" | La página es de antes de crear `.klawmo/token`: F5 |
| "No encuentro la pestaña de esta review en Orca" | La pestaña se cerró, o la review se lanzó fuera de Orca: chat de solo lectura |
| "Sesión cerrada" | El proceso de Claude de esa review ya no existe |
| No aparece el chat al abrir la PR | No hay review en curso (o la sesión lleva >24 h) |
| Envíos que fallan sin motivo claro | Mira la consola de `npm start`: `[klawMo] review #N: send fallido: …` |
