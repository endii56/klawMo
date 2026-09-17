import fs from 'node:fs';

// Lee solo las lineas completas nuevas desde fromOffset (bytes), sin releer el fichero
// entero. Si la ultima linea del delta esta a medio escribir, se deja para el proximo
// ciclo (newOffset no avanza mas alla de la ultima linea completa).
export function readNewLines(filePath, fromOffset) {
  const size = fs.statSync(filePath).size;
  if (size <= fromOffset) {
    return { lines: [], newOffset: fromOffset, size };
  }

  const length = size - fromOffset;
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, buffer, 0, length, fromOffset);
  } finally {
    fs.closeSync(fd);
  }

  const text = buffer.toString('utf8');
  const lastNewline = text.lastIndexOf('\n');
  if (lastNewline === -1) {
    return { lines: [], newOffset: fromOffset, size };
  }

  const complete = text.slice(0, lastNewline);
  const newOffset = fromOffset + Buffer.byteLength(complete, 'utf8') + 1;
  const lines = complete.split('\n').filter((line) => line.trim().length > 0);
  return { lines, newOffset, size };
}

export function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// Tipos de control que Claude Code escribe en el .jsonl pero que no son turnos de
// conversacion (confirmado por spike contra ficheros reales, no estan en la doc).
// "ai-title" no esta aqui a proposito: no es un turno, pero lleva el titulo autogenerado
// de la sesion (campo aiTitle) y sessions.mjs lo procesa aparte para mostrarlo en la UI.
export const CONTROL_TYPES = new Set([
  'last-prompt',
  'mode',
  'permission-mode',
  'atis-latch',
  'attachment',
  'file-history-snapshot',
  'cost-state',
]);
