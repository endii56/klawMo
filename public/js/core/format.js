// Formato de fechas, rutas, tamaños y escapado de HTML. Sin estado ni DOM: lo usa todo el resto.

export function formatAgo(ms) {
  const diff = Date.now() - ms;
  if (diff < 1000) return 'ahora';
  const s = Math.floor(diff / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h';
  return Math.floor(h / 24) + 'd';
}

export function formatAbsolute(ms) {
  if (!ms) return '-';
  return new Date(ms).toLocaleString('es-ES', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

export function shortPath(cwd, fallback) {
  if (!cwd) return fallback;
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('/');
}

export function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function formatBytes(bytes) {
  if (bytes >= 1e9) return (bytes / 1e9).toLocaleString('es-ES', { maximumFractionDigits: 1 }) + ' GB';
  if (bytes >= 1e6) return Math.round(bytes / 1e6) + ' MB';
  return Math.max(1, Math.round(bytes / 1e3)) + ' KB';
}
