# 🦉 klawMo

Monitor local de sesiones de Claude Code: una lista en vivo de todas las sesiones
almacenadas en tu máquina (Windows y WSL), con coste/tokens por sesión, estado de
actividad y borrado rápido de las que ya no sirven.

Lee directamente los `.jsonl` que Claude Code escribe en `~/.claude/projects` — no
hay base de datos ni proceso intermedio.

## ✨ Qué hace

- **Lista todas las sesiones** encontradas en una o varias rutas (`sources`),
  típicamente la instalación de Windows y la de WSL a la vez.
- **Fechas de cada sesión**: cuándo se abrió (primer mensaje) y cuándo fue la
  última actividad (último mensaje), ambas leídas del propio `.jsonl`.
- **Estado "reciente"**: punto verde si la última actividad es de menos de
  `activeThresholdSeconds` (4h por defecto); gris si está inactiva.
- **Coste y tokens** por sesión y por modelo, separando el gasto de subagentes
  del de la conversación principal.
- **Borrado**, individual o masivo (selecciona varias filas y bórralas de una
  vez) — elimina el `.jsonl` del disco. No tiene deshacer.
- **Auto-refresh** cada 2 segundos, sin recargar la página.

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
