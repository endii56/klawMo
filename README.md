# klawMo

Monitor local de agentes Claude Code: vivo por worktree + coste/malgasto, leyendo
directamente los `.jsonl` que Claude Code escribe en `~/.claude/projects`.

## Uso

1. `cp config.example.json config.json` y edita `sources` con tus rutas reales.
2. `node server.mjs`
3. Abre `http://localhost:<port>` (7878 por defecto).

## Esquema real de los `.jsonl` (confirmado por spike, no asumido)

Cada línea es un JSON con un campo `type`. La mayoría de líneas NO son turnos de
conversación — son metadatos de la sesión de Claude Code y hay que ignorarlas al construir
la timeline: `last-prompt`, `mode`, `permission-mode`, `atis-latch`, `attachment`,
`file-history-snapshot`, `ai-title`, `cost-state`. Solo `assistant` / `user` / `system`
importan para el parser.

Campos usados de `assistant`/`user`:
- `timestamp`, `isSidechain`, `cwd`, `gitBranch`.
- `message.model`, `message.usage` (`input_tokens`, `output_tokens`,
  `cache_creation_input_tokens`, `cache_read_input_tokens`,
  `output_tokens_details.thinking_tokens`).
- `message.content[]`: bloques `text`, `thinking`, `tool_use` (`name`, `input`),
  `tool_result` (`is_error`).

Encoding de carpeta de proyecto (Windows): `:`, `\`, `/` y `.` se sustituyen por `-`.
Ejemplo real: `C:\Users\x\...\klawMo` → `C--Users-x-...-klawMo`.

**Subagentes (riesgo abierto):** en esta máquina no había, al escribir este README, ninguna
sesión con `isSidechain: true` ni con `agentId`, así que la atribución fina de coste por
subagente concreto sigue sin verificar. Hoy se agregan todas las líneas `isSidechain: true`
al coste total de subagentes de la sesión padre. En cuanto exista una sesión real con
subagentes, revisar `lib/sessions.mjs` para refinar el agrupamiento.
