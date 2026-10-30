// Piezas de interfaz comunes a todas las pestañas: anillo de carga, capa de "Borrando…" y avisos (toasts).

import { escapeHtml } from './format.js';

// Anillo de carga centrado en la tarjeta (Ramas, Repo)
export function loadingHtml(text) {
  return `<div class="loading-state"><div class="loader" role="status" aria-label="${escapeHtml(text)}"></div><div>${escapeHtml(text)}</div></div>`;
}

const overlay = document.getElementById('overlay');
const overlayText = document.getElementById('overlayText');
const progressFill = document.getElementById('progressFill');
const progressTrack = document.getElementById('progressTrack');

export function showOverlay(total) {
  progressTrack.hidden = false;
  progressFill.style.width = '0%';
  overlayText.textContent = `Borrando 0/${total}…`;
  overlay.hidden = false;
}

// Misma capa que bloquea la pagina, pero sin barra: para una sola operacion larga.
export function showBusy(text) {
  progressTrack.hidden = true;
  overlayText.textContent = text;
  overlay.hidden = false;
}

export function updateOverlay(done, total) {
  const pct = Math.round((done / total) * 100);
  progressFill.style.width = pct + '%';
  overlayText.textContent = `Borrando ${done}/${total}… (${pct}%)`;
}

export function hideOverlay() {
  overlay.hidden = true;
}

export function showToast(title, text, onClick) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<b>${escapeHtml(title)}</b><span>${escapeHtml(text)}</span>`;
  el.addEventListener('click', () => { el.remove(); onClick?.(); });
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), 10000);
}
