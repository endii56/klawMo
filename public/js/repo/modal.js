// Ventana de la PR: abrirla, refrescarla sin perder los desplegables abiertos ni el scroll, y cerrarla.

import { postRepoAction } from '../core/api.js';
import { escapeHtml } from '../core/format.js';
import { showToast } from '../core/ui.js';
import { kindTag } from './cards.js';
import { CHAT_POLL_MS, chat, pollChat, stopChat, syncChat } from './chat.js';
import { repoLabelOfKey } from './constants.js';
import { renderConversation } from './conversation.js';
import { githubData, githubItems, refreshNow } from './data.js';
import { renderBody, renderMeta, renderNews } from './detail.js';
import { animateModalClose, animateModalOpen, stopModalAnims } from './modal-anim.js';
import { markSeen, saveSnapshots, snapshotOf, snapshots, unseen } from './seen.js';

export let modalKey = null;
let modalReturnFocus = null;
let modalCtx = null; // { since, events, me }: con que comparar mientras la ventana siga abierta

// cerrandose (animacion en marcha): si se vuelve a abrir a medias, se corta el cierre
export let modalClosing = false;

// Desplegables de la ventana (hilos de comentarios en el codigo y <details> de descripciones y
// comentarios). Al repintarla con datos nuevos se recuerda cual estaba abierto y cual cerrado.
// Los hilos se reconocen por la URL de su primer comentario (data-k); el resto, por el texto de
// su titulo y cuantos iguales van antes. Uno que aparece nuevo sale con su estado por defecto.
function detailsKey(d, seen) {
  if (d.dataset.k) return d.dataset.k;
  const base = (d.querySelector(':scope > summary')?.textContent || '').trim().slice(0, 160);
  const n = (seen.get(base) || 0) + 1;
  seen.set(base, n);
  return `${base}#${n}`;
}

function detailsState(root) {
  const seen = new Map();
  return new Map([...root.querySelectorAll('details')].map((d) => [detailsKey(d, seen), d.open]));
}

function restoreDetails(root, state) {
  const seen = new Map();
  for (const d of root.querySelectorAll('details')) {
    const open = state.get(detailsKey(d, seen));
    if (open !== undefined) d.open = open;
  }
}

// "Pasar a Ready": solo en mis PRs en borrador, entre la info y la descripcion
function readyButton(item) {
  if (item.kind !== 'pr' || !item.isDraft || !modalCtx?.me || item.author !== modalCtx.me) return '';
  return `<div class="gh-ready-row"><button class="gh-ready-btn" type="button" title="Quita el borrador en GitHub para que la puedan revisar">🚀 Pasar a Ready</button></div>`;
}

async function markReady(btn) {
  const key = modalKey;
  const item = githubItems.get(key);
  if (!item) return;
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span>Pasando a Ready…';
  const result = await postRepoAction(repoLabelOfKey(key), 'pr-ready', { pr: item.number })
    .catch((err) => ({ ok: false, error: err.message }));
  if (result.ok === false) {
    btn.disabled = false;
    btn.textContent = '🚀 Pasar a Ready';
    showToast('No se pudo pasar a Ready', result.error);
    return;
  }
  showToast(`#${item.number} lista para revisar`, 'Ya no es un borrador en GitHub.');
  // se quita ya el borrador aqui (sin esperar a la recarga) y se trae lo nuevo de GitHub
  item.isDraft = false;
  if (modalKey === key) openModal(key, { refresh: true });
  refreshNow();
}

export function openModal(key, { refresh = false } = {}) {
  const item = githubItems.get(key);
  if (!item) return;
  const modal = document.getElementById('ghModal');
  const scroller = document.getElementById('ghModalBody');
  const scrollTop = scroller.scrollTop;
  if (!refresh) {
    modalReturnFocus = document.activeElement;
    // la foto y los avisos de ANTES de abrirla: es lo que se compara y se ensena como novedad
    const repo = (githubData || []).find((r) => r.repoLabel === repoLabelOfKey(key));
    modalCtx = { since: snapshots.get(key) || null, events: unseen.get(key) || [], me: repo?.me || null };
  }
  modalKey = key;
  markSeen(key);
  // la estas viendo: la proxima vez se comparara con como esta ahora
  snapshots.set(key, snapshotOf(item, Date.now(), true));
  saveSnapshots();

  document.getElementById('ghModalTitle').innerHTML =
    `${kindTag(item)} ${item.isDraft ? '<span title="Borrador">✏️</span> ' : ''}${escapeHtml(item.title)} <span class="gh-num">#${item.number}</span>`;
  document.getElementById('ghModalLink').href = item.url;
  // una actualizacion automatica deja los desplegables como los tenias (abiertos o cerrados)
  const openState = refresh ? detailsState(scroller) : null;
  scroller.innerHTML = renderNews(item, modalCtx) + renderMeta(item) + readyButton(item) + renderBody(item) + renderConversation(item, modalCtx);
  if (openState) restoreDetails(scroller, openState);
  syncChat();

  if (modal.hidden || (modalClosing && !refresh)) {
    // tambien si se estaba cerrando: se corta el cierre y se vuelve a abrir
    if (modalClosing && chat) {
      clearInterval(chat.timer); // el cierre lo habia parado: vuelve a consultar
      chat.timer = setInterval(pollChat, CHAT_POLL_MS);
    }
    modalClosing = false;
    modal.classList.remove('closing');
    modal.hidden = false;
    document.body.classList.add('modal-open'); // la pagina de detras no se mueve mientras esta abierta
    scroller.scrollTop = 0;
    animateModalOpen(key);
  } else if (refresh) {
    scroller.scrollTop = scrollTop; // una actualizacion automatica no te mueve de donde estabas leyendo
  }
  if (!refresh) document.getElementById('ghModalClose').focus();
}

function closeModal() {
  if (!modalKey) return;
  const key = modalKey;
  modalKey = null;
  modalCtx = null;
  modalClosing = true;
  // el chat deja de consultar ya (repintarlo a media animacion da tirones), pero no se quita hasta
  // el final: si no, la ventana cambiaria de ancho mientras encoge
  if (chat) clearInterval(chat.timer);
  animateModalClose(key, () => {
    if (!modalClosing) return;
    modalClosing = false;
    const modal = document.getElementById('ghModal');
    modal.hidden = true; // antes de soltar las animaciones: si no, asoma un instante
    modal.classList.remove('animating', 'closing');
    document.body.classList.remove('modal-open');
    stopModalAnims();
    stopChat();
    // el foco vuelve a la tarjeta al final y sin mover la pagina (antes hacia scroll a mitad)
    modalReturnFocus?.focus?.({ preventScroll: true });
  });
}

document.getElementById('ghModal').addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) { closeModal(); return; }
  const readyBtn = e.target.closest('.gh-ready-btn');
  if (readyBtn && !readyBtn.disabled) { markReady(readyBtn); return; }
  if (e.target.closest('.gh-jump')) {
    // "↓ Ir al primero": baja al primer comentario nuevo y lo resalta un momento
    const first = document.querySelector('#ghModalBody .is-new');
    if (first) {
      first.closest('details')?.setAttribute('open', '');
      first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      first.classList.remove('flash');
      void first.offsetWidth;
      first.classList.add('flash');
    }
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modalKey && !e.target.closest?.('.rc-composer')) closeModal();
});
