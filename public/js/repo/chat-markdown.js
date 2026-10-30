// Chat de la review: Markdown sencillo para las respuestas de Claude.

import { escapeHtml } from '../core/format.js';

// Markdown sencillo para las respuestas de Claude: bloques de codigo, titulos, listas, citas,
// tablas, negrita, cursiva, codigo y enlaces. Todo se escapa antes: no entra HTML de fuera.
function inlineMd(text) {
  const codes = [];
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, (_, code) => `\u0000${codes.push(code) - 1}\u0000`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,:;!?]|$)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

export function miniMarkdown(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const out = [];
  let i = 0;
  const collect = (re) => {
    const block = [];
    while (i < lines.length && re.test(lines[i])) block.push(lines[i++]);
    return block;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const code = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
      i++;
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
    } else if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push('<hr>');
      i++;
    } else if (/^#{1,6}\s+/.test(line)) {
      out.push(`<h4>${inlineMd(line.replace(/^#+\s+/, ''))}</h4>`);
      i++;
    } else if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      const rows = collect(/^\s*\|/).filter((r, n) => n !== 1)
        .map((r) => r.trim().replace(/^\||\|$/g, '').split('|').map((cell) => inlineMd(cell.trim())));
      const [head, ...body] = rows;
      out.push(`<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${
        body.map((r) => `<tr>${r.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    } else if (/^\s*[-*+]\s+/.test(line)) {
      out.push(`<ul>${collect(/^\s*[-*+]\s+|^\s{2,}\S/).map((l) => `<li>${inlineMd(l.replace(/^\s*[-*+]\s+/, '').trim())}</li>`).join('')}</ul>`);
    } else if (/^\s*\d+[.)]\s+/.test(line)) {
      out.push(`<ol>${collect(/^\s*\d+[.)]\s+|^\s{2,}\S/).map((l) => `<li>${inlineMd(l.replace(/^\s*\d+[.)]\s+/, '').trim())}</li>`).join('')}</ol>`);
    } else if (/^\s*(>|▎)/.test(line)) {
      out.push(`<blockquote>${collect(/^\s*(>|▎)/).map((l) => inlineMd(l.replace(/^\s*(>|▎)\s?/, ''))).join('<br>')}</blockquote>`);
    } else if (!line.trim()) {
      i++;
    } else {
      out.push(`<p>${collect(/^(?!\s*(```|#{1,6}\s|[-*+]\s|\d+[.)]\s|>|▎|\||(-{3,}|\*{3,}|_{3,})\s*$))\s*\S/).map(inlineMd).join('<br>')}</p>`);
    }
  }
  return out.join('');
}
