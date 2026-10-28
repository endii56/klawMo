import { readNewLines, parseLine, CONTROL_TYPES } from './parser.mjs';
import { summarizeToolInput } from './sessions.mjs';

// Chat de una review: la conversacion de la sesion de Claude leida de su .jsonl, en mensajes
// listos para pintar. Solo la cadena principal (los subagentes no son la conversacion contigo).
// Se lee de forma incremental: cada consulta procesa solo las lineas nuevas.
//
// Mensajes:
//   { role: 'user', text }          lo que escribes tu
//   { role: 'command', text }       un comando como "/review 4803"
//   { role: 'assistant', text }     lo que responde Claude (markdown)
//   { role: 'tools', tools: [...] } herramientas seguidas, agrupadas en un solo mensaje
//   { role: 'ask', questions }      una pregunta con opciones (AskUserQuestion)
//   { role: 'note', text }          avisos: tarea en segundo plano terminada, interrupcion...
// El ultimo mensaje puede crecer (mas herramientas, mas texto): el navegador pide desde el
// penultimo que tiene y reemplaza a partir de ahi.

const chats = new Map(); // filePath -> { offset, messages, state, askId }

const COMMAND_RE = /<command-name>([^<]*)<\/command-name>\s*(?:<command-args>([^<]*)<\/command-args>)?/;
const INTERRUPTED_RE = /^\[Request interrupted by user/;

function tag(text, name) {
  return text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim() || '';
}

function push(chat, msg, at) {
  const last = chat.messages[chat.messages.length - 1];
  if (msg.role === 'tools' && last?.role === 'tools') {
    last.tools.push(...msg.tools);
    return;
  }
  if (msg.role === 'assistant' && last?.role === 'assistant') {
    last.text += `\n\n${msg.text}`;
    return;
  }
  chat.messages.push({ ...msg, at });
}

function userText(text, chat, at) {
  if (text.startsWith('<command-name>') || text.startsWith('<command-message>')) {
    const cmd = text.match(COMMAND_RE);
    if (cmd) push(chat, { role: 'command', text: `${cmd[1]} ${cmd[2] || ''}`.trim() }, at);
    return;
  }
  if (text.startsWith('<task-notification>')) {
    const status = tag(text, 'status');
    let summary = tag(text, 'summary');
    if (summary.length > 200) summary = `${summary.slice(0, 200)}…`;
    push(chat, { role: 'note', text: `${status === 'failed' ? '⚠️' : '🔔'} ${summary || 'Ha terminado una tarea en segundo plano'}` }, at);
    return;
  }
  // salidas de comandos locales, recordatorios del sistema...: no son la conversacion
  if (/^<(local-command-|system-reminder|bash-)/.test(text)) return;
  if (INTERRUPTED_RE.test(text)) {
    push(chat, { role: 'note', text: '⏹ Interrumpido' }, at);
    return;
  }
  push(chat, { role: 'user', text }, at);
}

function processEntry(entry, chat) {
  if (!entry || typeof entry.type !== 'string' || CONTROL_TYPES.has(entry.type)) return;
  if (entry.isSidechain) return;
  const at = entry.timestamp ? Date.parse(entry.timestamp) : null;

  if (entry.type === 'system') {
    if (entry.subtype === 'turn_duration') chat.state = 'idle';
    return;
  }
  if (entry.type !== 'user' && entry.type !== 'assistant') return;
  if (entry.isMeta) return;

  const content = entry.message?.content;
  if (entry.type === 'user') {
    if (typeof content === 'string') {
      userText(content, chat, at);
      chat.state = INTERRUPTED_RE.test(content) ? 'idle' : 'busy';
      return;
    }
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block.type === 'tool_result') {
        if (block.tool_use_id === chat.askId) chat.askId = null;
        chat.state = 'busy';
      } else if (block.type === 'text' && typeof block.text === 'string') {
        userText(block.text, chat, at);
        chat.state = INTERRUPTED_RE.test(block.text) ? 'idle' : 'busy';
      } else if (block.type === 'image') {
        push(chat, { role: 'user', text: '[imagen]' }, at);
      }
    }
    return;
  }

  // assistant
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      push(chat, { role: 'assistant', text: block.text }, at);
    } else if (block.type === 'tool_use') {
      if (block.name === 'AskUserQuestion' && Array.isArray(block.input?.questions)) {
        chat.askId = block.id;
        push(chat, {
          role: 'ask',
          questions: block.input.questions.map((q) => ({
            question: String(q.question || ''),
            multiSelect: !!q.multiSelect,
            options: (q.options || []).map((o) => String(o.label || '')),
          })),
        }, at);
      } else {
        push(chat, { role: 'tools', tools: [{ name: block.name, detail: summarizeToolInput(block) }] }, at);
      }
    }
  }
  chat.state = entry.message?.stop_reason === 'end_turn' ? 'idle' : 'busy';
}

export function readChat(filePath) {
  let chat = chats.get(filePath);
  if (!chat) {
    chat = { offset: 0, messages: [], state: 'idle', askId: null };
    chats.set(filePath, chat);
  }
  const { lines, newOffset } = readNewLines(filePath, chat.offset);
  chat.offset = newOffset;
  for (const line of lines) processEntry(parseLine(line), chat);
  return {
    messages: chat.messages,
    // busy: Claude esta trabajando; idle: te toca; asking: te ha hecho una pregunta con opciones
    state: chat.askId ? 'asking' : chat.state,
  };
}
