// Pestaña Repo: lo que no has visto todavia (circulo rojo, contador de la pestaña) y la foto de cada tarjeta
// la ultima vez que la abriste. Las dos cosas se guardan en el navegador.

import { moveTabIndicator } from '../tabs.js';

// ---- Notificaciones pendientes de ver: clave -> lista de avisos { text, at } ----
// Se guardan en localStorage para que una recarga no las borre. Se vacian al abrir la tarjeta,
// y su texto sale arriba en la ventana ("Novedades desde la ultima vez").

const UNSEEN_PREF = 'klawmo.ghUnseen';
export const unseen = new Map();
try {
  for (const [k, v] of JSON.parse(localStorage.getItem(UNSEEN_PREF) || '[]')) {
    // versiones anteriores guardaban solo cuantas habia: se conservan sin texto
    unseen.set(k, Array.isArray(v) ? v : Array.from({ length: Number(v) || 0 }, () => ({ text: 'Novedad', at: null })));
  }
} catch { /* sin guardar */ }

export function saveUnseen() {
  try { localStorage.setItem(UNSEEN_PREF, JSON.stringify([...unseen])); } catch { /* solo esta sesion */ }
}

// ---- Foto de cada tarjeta la ultima vez que la abriste ----
// Al abrirla se compara con ella para decirte exactamente que ha cambiado: titulo,
// descripcion, etiquetas, estado de review, checks... y que comentarios son nuevos. Para las
// que nunca has abierto, la foto es la de cuando klawMo las vio por primera vez.

const SNAPSHOTS_PREF = 'klawmo.ghSnapshots';
export const snapshots = new Map();
try { for (const [k, v] of JSON.parse(localStorage.getItem(SNAPSHOTS_PREF) || '[]')) snapshots.set(k, v); } catch { /* sin guardar */ }

export function saveSnapshots() {
  try { localStorage.setItem(SNAPSHOTS_PREF, JSON.stringify([...snapshots])); } catch { /* solo esta sesion */ }
}

// hash corto del texto (djb2): basta para saber si la descripcion ha cambiado sin guardarla
export function textHash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return h;
}

export function snapshotOf(item, at = Date.now(), opened = false) {
  return {
    at,
    opened, // false = foto de cuando klawMo la vio por primera vez (nunca la has abierto)
    title: item.title,
    bodyHash: textHash(item.body || ''),
    labels: item.labels,
    reviewState: item.review?.state || null,
    botReview: item.botReview?.state || null,
    isDraft: !!item.isDraft,
    checksFailed: item.checks?.failed || 0,
    threadsOpen: (item.threads || []).filter((t) => !t.resolved).length,
  };
}

export function markSeen(key, { save = true } = {}) {
  if (!unseen.delete(key)) return;
  if (save) saveUnseen();
  // la misma tarjeta puede estar en mas de una columna
  for (const el of document.querySelectorAll(`.gh-card[data-key="${CSS.escape(key)}"] .gh-notif`)) el.remove();
  syncColumnSeenButtons();
  updateRepoBadge();
}

// Todas las novedades de una lista de tarjetas (el ojo de la cabecera de una columna)
export function markAllSeen(keys) {
  const pending = keys.filter((k) => unseen.has(k));
  if (pending.length === 0) return;
  for (const key of pending) markSeen(key, { save: false });
  saveUnseen();
}

// El ojo de una columna solo esta mientras le quede alguna tarjeta con novedades: si la ultima
// se ve abriendola, se quita sin repintar el tablero
function syncColumnSeenButtons() {
  for (const btn of document.querySelectorAll('.gh-col-seen')) {
    const body = btn.closest('.gh-col')?.querySelector('.gh-col-body');
    if (!body?.querySelector('.gh-notif')) btn.remove();
  }
}

// El contador de la pestaña (y del titulo del navegador) son las novedades sin ver: baja
// en cuanto abres la tarjeta que la tenia.
export function updateRepoBadge() {
  const count = [...unseen.values()].reduce((sum, list) => sum + list.length, 0);
  const badge = document.getElementById('repoBadge');
  badge.hidden = count === 0;
  badge.textContent = count > 99 ? '99+' : count;
  badge.title = `${count} novedad(es) sin ver`;
  document.title = count ? `(${count}) klawMo` : 'klawMo';
  moveTabIndicator(); // el contador cambia el ancho de la pestaña Repo
}
