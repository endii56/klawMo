import fs from 'node:fs';
import path from 'node:path';
import { readNewLines, parseLine, CONTROL_TYPES } from './parser.mjs';
import { costForUsage } from './pricing.mjs';

const READ_TOOLS = new Set(['Read']);
const TEXT_PREVIEW_LEN = 160;

// filePath -> { offset, summary }
const fileStates = new Map();
const warnedSources = new Set();

function listSessionFiles(sources) {
  const files = [];
  for (const source of sources) {
    let projectDirs;
    try {
      projectDirs = fs.readdirSync(source.path, { withFileTypes: true });
    } catch (err) {
      if (!warnedSources.has(source.label)) {
        console.warn(`[klawMo] no se puede leer la fuente "${source.label}" (${source.path}): ${err.message}`);
        warnedSources.add(source.label);
      }
      continue;
    }
    warnedSources.delete(source.label);

    for (const dirent of projectDirs) {
      if (!dirent.isDirectory()) continue;
      const projectPath = path.join(source.path, dirent.name);
      let sessionFiles;
      try {
        sessionFiles = fs.readdirSync(projectPath);
      } catch {
        continue;
      }
      for (const fname of sessionFiles) {
        if (!fname.endsWith('.jsonl')) continue;
        files.push({
          filePath: path.join(projectPath, fname),
          sourceLabel: source.label,
          projectFolder: dirent.name,
          sessionId: fname.slice(0, -'.jsonl'.length),
        });
      }
    }
  }
  return files;
}

function createEmptySummary(info) {
  return {
    sessionId: info.sessionId,
    sourceLabel: info.sourceLabel,
    projectFolder: info.projectFolder,
    title: null,
    cwd: null,
    gitBranch: null,
    models: new Set(),
    usage: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, thinkingTokens: 0 },
    subagentUsage: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, thinkingTokens: 0 },
    costUsd: 0,
    subagentCostUsd: 0,
    costByModelKnown: true,
    sidechainCount: 0,
    toolCounts: {},
    toolErrors: 0,
    fileReads: new Map(),
    timeline: [],
    lastAction: null,
    firstTimestamp: null,
    lastTimestamp: null,
    mtimeMs: 0,
  };
}

function truncate(text) {
  if (!text) return '';
  return text.length > TEXT_PREVIEW_LEN ? `${text.slice(0, TEXT_PREVIEW_LEN)}…` : text;
}

function summarizeToolInput(block) {
  const input = block.input || {};
  if (typeof input.command === 'string') return truncate(input.command);
  if (typeof input.file_path === 'string') return input.file_path;
  if (typeof input.path === 'string') return input.path;
  if (typeof input.prompt === 'string') return truncate(input.prompt);
  return '';
}

function processLine(entry, summary, prices) {
  if (!entry || typeof entry.type !== 'string') return;
  if (entry.type === 'ai-title') {
    if (entry.aiTitle) summary.title = entry.aiTitle;
    return;
  }
  if (CONTROL_TYPES.has(entry.type)) return;
  if (entry.type !== 'assistant' && entry.type !== 'user' && entry.type !== 'system') return;

  if (entry.timestamp) {
    const ts = new Date(entry.timestamp);
    if (!summary.firstTimestamp || ts < summary.firstTimestamp) summary.firstTimestamp = ts;
    if (!summary.lastTimestamp || ts > summary.lastTimestamp) summary.lastTimestamp = ts;
  }
  if (entry.cwd) summary.cwd = entry.cwd;
  if (entry.gitBranch) summary.gitBranch = entry.gitBranch;

  const isSidechain = !!entry.isSidechain;
  if (isSidechain) summary.sidechainCount++;

  const message = entry.message;
  if (entry.type === 'assistant' && message?.model && message?.usage) {
    summary.models.add(message.model);
    const usage = message.usage;
    const cost = costForUsage(message.model, usage, prices);
    const target = isSidechain ? summary.subagentUsage : summary.usage;
    target.input += usage.input_tokens || 0;
    target.output += usage.output_tokens || 0;
    target.cacheWrite += usage.cache_creation_input_tokens || 0;
    target.cacheRead += usage.cache_read_input_tokens || 0;
    target.thinkingTokens += usage.output_tokens_details?.thinking_tokens || 0;

    if (cost === null) {
      summary.costByModelKnown = false;
    } else if (isSidechain) {
      summary.subagentCostUsd += cost;
    } else {
      summary.costUsd += cost;
    }
  }

  if (!Array.isArray(message?.content)) return;

  for (const block of message.content) {
    if (block.type === 'tool_use') {
      summary.toolCounts[block.name] = (summary.toolCounts[block.name] || 0) + 1;
      if (READ_TOOLS.has(block.name)) {
        const filePathArg = block.input?.file_path || block.input?.path;
        if (filePathArg) {
          summary.fileReads.set(filePathArg, (summary.fileReads.get(filePathArg) || 0) + 1);
        }
      }
      summary.timeline.push({
        ts: entry.timestamp,
        kind: isSidechain ? 'subagent-tool' : 'tool',
        name: block.name,
        detail: summarizeToolInput(block),
      });
      summary.lastAction = `${isSidechain ? 'subagente: ' : ''}tool ${block.name}`;
    } else if (block.type === 'tool_result') {
      if (block.is_error) summary.toolErrors++;
    } else if (block.type === 'thinking') {
      summary.timeline.push({ ts: entry.timestamp, kind: isSidechain ? 'subagent-thinking' : 'thinking', detail: '' });
      summary.lastAction = isSidechain ? 'subagente pensando' : 'pensando';
    } else if (block.type === 'text' && typeof block.text === 'string') {
      summary.timeline.push({
        ts: entry.timestamp,
        kind: isSidechain ? 'subagent-text' : 'text',
        detail: truncate(block.text),
      });
      if (!isSidechain) summary.lastAction = 'respuesta';
    }
  }
}

function refreshSessions(config) {
  const discovered = listSessionFiles(config.sources);
  for (const info of discovered) {
    let state = fileStates.get(info.filePath);
    if (!state) {
      state = { offset: 0, summary: createEmptySummary(info) };
      fileStates.set(info.filePath, state);
    }

    const { lines, newOffset } = readNewLines(info.filePath, state.offset);
    state.offset = newOffset;
    for (const line of lines) {
      const entry = parseLine(line);
      if (entry) processLine(entry, state.summary, config.prices);
    }

    try {
      state.summary.mtimeMs = fs.statSync(info.filePath).mtimeMs;
    } catch {
      // el fichero pudo desaparecer entre el listado y el stat; se reintenta en el proximo ciclo
    }
  }
}

function reReadFileCount(summary) {
  let repeated = 0;
  for (const count of summary.fileReads.values()) {
    if (count > 1) repeated++;
  }
  return repeated;
}

function toApiSummary(summary, now, activeThresholdSeconds) {
  const totalCostUsd = summary.costUsd + summary.subagentCostUsd;
  // El mtime del fichero puede ir desincronizado en montajes WSL (9p via wsl.localhost
  // cachea/retoca mtime sin relacion con el ultimo mensaje real). El timestamp del
  // ultimo evento parseado del propio .jsonl es la fuente de verdad para "ultima actividad".
  const lastActivityMs = summary.lastTimestamp ? summary.lastTimestamp.getTime() : summary.mtimeMs;
  const openedAtMs = summary.firstTimestamp ? summary.firstTimestamp.getTime() : null;
  return {
    id: summary.sessionId,
    sourceLabel: summary.sourceLabel,
    projectFolder: summary.projectFolder,
    title: summary.title,
    cwd: summary.cwd,
    gitBranch: summary.gitBranch,
    state: now - lastActivityMs < activeThresholdSeconds * 1000 ? 'active' : 'idle',
    models: [...summary.models],
    costUsd: summary.costUsd,
    subagentCostUsd: summary.subagentCostUsd,
    totalCostUsd,
    costByModelKnown: summary.costByModelKnown,
    tokens: summary.usage,
    subagentTokens: summary.subagentUsage,
    sidechainCount: summary.sidechainCount,
    toolCounts: summary.toolCounts,
    toolErrors: summary.toolErrors,
    repeatedFileReads: reReadFileCount(summary),
    lastAction: summary.lastAction,
    openedAtMs,
    lastActivityMs,
  };
}

export function getSessionSummaries(config) {
  refreshSessions(config);
  const now = Date.now();
  const list = [];
  for (const state of fileStates.values()) {
    list.push(toApiSummary(state.summary, now, config.activeThresholdSeconds));
  }
  list.sort((a, b) => b.lastActivityMs - a.lastActivityMs);
  return list;
}

export function getSessionDetail(sessionId, config) {
  refreshSessions(config);
  const now = Date.now();
  for (const state of fileStates.values()) {
    if (state.summary.sessionId === sessionId) {
      return {
        ...toApiSummary(state.summary, now, config.activeThresholdSeconds),
        timeline: state.summary.timeline,
      };
    }
  }
  return null;
}

// Borra el .jsonl de la sesion en disco. Solo borra si el fichero cae dentro de una de
// las fuentes configuradas (defensa contra un id manipulado que apunte fuera).
export function deleteSession(sessionId, config) {
  refreshSessions(config);
  for (const [filePath, state] of fileStates.entries()) {
    if (state.summary.sessionId !== sessionId) continue;

    const resolvedFile = path.resolve(filePath).toLowerCase();
    const isUnderSource = config.sources.some((source) => {
      const resolvedSource = path.resolve(source.path).toLowerCase();
      return resolvedFile.startsWith(resolvedSource + path.sep) || resolvedFile === resolvedSource;
    });
    if (!isUnderSource) {
      throw new Error('la ruta de la sesion no cae dentro de las fuentes configuradas');
    }

    fs.unlinkSync(filePath);
    fileStates.delete(filePath);
    return true;
  }
  return false;
}
