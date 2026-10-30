// Llamadas al servidor que cambian algo (POST/DELETE): tienen que llevar el token secreto que el
// servidor mete en index.html al servirlo (ver "Seguridad" en server.mjs). Las lecturas (GET) son
// un fetch normal.

export const KLAW_TOKEN = document.querySelector('meta[name="klawmo-token"]').content;
export const TOKEN_HEADER = { 'X-Klawmo-Token': KLAW_TOKEN };
export const JSON_HEADERS = { 'Content-Type': 'application/json', ...TOKEN_HEADER };

// Accion sobre un repo (/api/repo/<repo>/<accion>): borrar rama, quitar worktree, abrir carpeta,
// lanzar una review... Devuelve lo que conteste el servidor, o { ok: false, error } si falla.
export async function postRepoAction(repoLabel, action, payload) {
  const res = await fetch(`/api/repo/${encodeURIComponent(repoLabel)}/${action}`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || String(res.status) };
  return data;
}
