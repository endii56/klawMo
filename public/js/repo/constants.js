// Pestaña Repo: constantes compartidas (columnas, estados de review, bots) y claves "repo#numero".

export const REVIEW_STATES = {
  approved: { label: 'aprobada', cls: 'green' },
  commented: { label: 'comentada', cls: 'amber' },
  changes: { label: 'cambios pedidos', cls: 'red' },
};
export const REVIEW_DECISIONS = {
  CHANGES_REQUESTED: { label: 'cambios pedidos', cls: 'red' },
  APPROVED: { label: 'aprobada', cls: 'green' },
  REVIEW_REQUIRED: { label: 'pendiente de review', cls: 'gray' },
};
export const MY_REVIEW = { APPROVED: 'Tú ✓', CHANGES_REQUESTED: 'Tú ✗', COMMENTED: 'Tú 💬', DISMISSED: 'Tú (descartada)' };

export const GH_COLUMNS = [
  { key: 'reviewRequested', title: '👀 Me piden review', empty: 'Nadie te ha pedido review.' },
  { key: 'myPrs', title: '🚀 Mis PRs', empty: 'No tienes PRs abiertas.' },
  { key: 'reviewed', title: '🔎 Revisadas por mí', empty: 'No hay PRs abiertas que hayas revisado.' },
  // markAllSeen: ojo junto al contador para dar por vistas todas sus novedades de golpe
  // tree: icono que abre el arbol de issues (tree.js)
  { key: 'assigned', title: '📌 Asignado a mí', empty: 'Nada asignado.', markAllSeen: true, tree: true },
];

export const itemKey = (repoLabel, item) => `${repoLabel}#${item.number}`;
// Autores que no cuentan como personas: los que terminan en "[bot]" y los que contienen algun
// nombre de "github.bots" en config.json (la lista llega con cada carga de /api/github)
let botNames = [];
export function setBots(names) {
  botNames = (names || []).map((n) => String(n).toLowerCase());
}
export const isBotAuthor = (login) => !!login
  && (/\[bot\]$/i.test(login) || botNames.some((n) => login.toLowerCase().includes(n)));

export function repoLabelOfKey(key) {
  return key.slice(0, key.lastIndexOf('#'));
}
