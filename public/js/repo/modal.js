// Ventana de la PR: abrirla, refrescarla sin perder los desplegables abiertos ni el scroll, y cerrarla.

import { postRepoAction } from '../core/api.js';
import { escapeHtml } from '../core/format.js';
import { showToast } from '../core/ui.js';
import { kindTag } from './cards.js';
import { CHAT_POLL_MS, chat, openTabChat, pollChat, stopChat, syncChat } from './chat.js';
import { activeReview, realReview, startReview } from './reviews.js';
import { isBotAuthor, repoLabelOfKey } from './constants.js';
import { renderConversation } from './conversation.js';
import { githubData, githubItems, offBoardItems, refreshNow } from './data.js';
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

// Botones de mis PRs, entre la info y la descripcion:
//   "Pasar a Ready"        si esta en borrador
//   "Revisar Comentarios"  si ya tiene review, de una persona o del bot de la CI: Claude
//   "Aplicar Cambios"      explica cada comentario, o los aplica directamente, en el worktree de la rama
//   "Pedir review de nuevo" a quienes ya la hicieron (sin bots ni a quien ya tiene la peticion)
//   "Mergear"              si no es borrador; activo solo si GitHub deja (mergeStateStatus)
//   "Abrir agente"         con review: Claude libre en el worktree de la rama, para lo que no es
//                          de la review (no la ocupa: siempre activo)
const COMMENTED_STATES = new Set(['commented', 'approved', 'changes']);
const BOT_REVIEW_STATES = new Set(['COMMENTED', 'APPROVED', 'CHANGES_REQUESTED']); // sin las descartadas (DISMISSED)
const MERGEABLE = new Set(['CLEAN', 'UNSTABLE', 'HAS_HOOKS']);
const MERGE_WHY = {
  BLOCKED: 'Falta una aprobación o un check obligatorio',
  DIRTY: 'Tiene conflictos con la rama base',
  BEHIND: 'La rama va por detrás de la base: actualízala primero',
  UNKNOWN: 'GitHub aún está calculando si se puede mergear',
};
const MERGE_METHOD = { SQUASH: 'se juntarán todos los commits en uno', MERGE: 'con un commit de merge', REBASE: 'poniendo los commits encima de la base (rebase)' };

// ¿Tiene ya alguna review que mirar? De una persona o de un bot de "github.reviewBots"
const hasReview = (item) => COMMENTED_STATES.has(item.review?.state) || BOT_REVIEW_STATES.has(item.botReview?.state);

// quienes han dejado review y se les puede volver a pedir
function reviewersToAsk(item) {
  const pending = new Set(item.pendingReviewers || []);
  const names = (item.latestReviews || []).map((r) => r.author);
  return [...new Set(names)].filter((n) => n && n !== '?' && n !== modalCtx.me && !pending.has(n) && !isBotAuthor(n));
}

function prActions(key, item) {
  if (item.kind !== 'pr' || !modalCtx?.me || item.author !== modalCtx.me) return '';
  const buttons = [];
  let extra = '';
  if (item.isDraft) {
    buttons.push('<button class="gh-ready-btn" type="button" data-action="ready" title="Quita el borrador en GitHub para que la puedan revisar">🚀 Pasar a Ready</button>');
  } else {
    const ok = MERGEABLE.has(item.mergeState);
    const why = ok ? `Mergear en ${item.base}` : (MERGE_WHY[item.mergeState] || 'GitHub no deja mergearla ahora');
    buttons.push(`<button class="gh-ready-btn" type="button" data-action="merge"${ok ? '' : ' disabled'} title="${escapeHtml(why)}">🔀 Mergear</button>`);
  }
  const ask = reviewersToAsk(item);
  if (ask.length) {
    buttons.push(`<button class="gh-ready-btn" type="button" data-action="rerequest-toggle" aria-expanded="false" title="Vuelve a pedir review a quien ya la hizo">🔁 Pedir review de nuevo</button>`);
    const checks = ask.map((n) => `<label class="gh-rr-who"><input type="checkbox" value="${escapeHtml(n)}" checked> ${escapeHtml(n)}</label>`).join('');
    extra = `<div class="gh-rr-panel" hidden>${checks}<button class="gh-ready-btn" type="button" data-action="rerequest-send">Pedir</button></div>`;
  }
  if (hasReview(item)) {
    const live = activeReview(key, item);
    const busy = realReview(key) || (live && live.kind !== 'pinned');
    const attrs = busy ? ' disabled title="Claude ya está trabajando en esta PR: háblale desde el chat"' : '';
    buttons.push(
      `<button class="gh-ready-btn" type="button" data-mode="comments"${attrs || ' title="Claude lee los comentarios, te explica cada uno y te dice si lo aplicaría. Luego le dices qué aplicar"'}>💬 Revisar Comentarios</button>`,
      `<button class="gh-ready-btn" type="button" data-mode="apply"${attrs || ' title="Claude aplica los comentarios y los sube a la PR (en el worktree de la rama si lo tienes)"'}>🛠️ Aplicar Cambios</button>`,
      '<button class="gh-ready-btn" type="button" data-action="agent" title="Abre en Orca un Claude que se pone en contexto con la PR y espera a que le digas qué hacer (prompt &quot;agent&quot; de config.json)">🤖 Abrir agente</button>',
    );
  }
  return buttons.length ? `<div class="gh-ready-row">${buttons.join('')}</div>${extra}` : '';
}

// Boton ocupado mientras gh trabaja; si falla, vuelve como estaba
async function runPrAction(btn, busyText, action, payload) {
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>${busyText}`;
  const result = await postRepoAction(repoLabelOfKey(modalKey), action, payload)
    .catch((err) => ({ ok: false, error: err.message }));
  if (result.ok === false) {
    btn.disabled = false;
    btn.innerHTML = original;
  }
  return result;
}

async function rerequestReview(btn) {
  const item = githubItems.get(modalKey);
  const panel = btn.closest('.gh-rr-panel');
  const reviewers = [...panel.querySelectorAll('input:checked')].map((i) => i.value);
  if (!item || !reviewers.length) { showToast('Elige al menos a una persona', ''); return; }
  const result = await runPrAction(btn, 'Pidiendo…', 'pr-rerequest', { pr: item.number, reviewers });
  if (result.ok === false) { showToast('No se pudo pedir la review', result.error); return; }
  showToast(`Review pedida de nuevo en #${item.number}`, reviewers.join(', '));
  panel.hidden = true;
  refreshNow();
}

async function mergePr(btn) {
  const item = githubItems.get(modalKey);
  if (!item) return;
  const merge = modalCtx?.merge;
  const how = merge ? MERGE_METHOD[merge.method] : null;
  const text = `¿Mergear #${item.number} en ${item.base}?\n\n${item.title}`
    + (how ? `\n\nSe mergea ${how}.` : '')
    + (merge?.deleteBranch ? `\nGitHub borrará la rama remota ${item.head} (tu worktree local se queda).` : '')
    + '\n\nNo se puede deshacer desde aquí.';
  if (!confirm(text)) return;
  const result = await runPrAction(btn, 'Mergeando…', 'pr-merge', { pr: item.number });
  if (result.ok === false) { showToast('No se pudo mergear', result.error); return; }
  showToast(`#${item.number} mergeada 🎉`, `En ${item.base}.`);
  closeModal(); // ya no esta abierta: desaparece del tablero con la recarga
  refreshNow();
}

// 🤖 Abrir agente: Claude libre sobre la PR (en el worktree de la rama si lo hay). Luego sale en
// "Ya abiertas en Orca" (se vuelve a buscar cuando Claude le haya puesto titulo a la pestaña)
async function openPrAgent(btn) {
  const key = modalKey;
  const item = githubItems.get(key);
  if (!item) return;
  const original = btn.innerHTML;
  const result = await runPrAction(btn, 'Abriendo…', 'review', { pr: item.number, mode: 'agent', branch: item.head });
  if (result.ok === false) { showToast('No se pudo abrir el agente', result.error); return; }
  btn.disabled = false;
  btn.innerHTML = original;
  showToast(`Agente abierto en #${item.number}`, result.inWorktree
    ? 'Está en el espacio del worktree de la rama. Se pondrá en contexto y esperará a que le digas qué hacer.'
    : 'No tienes worktree de la rama: está en la carpeta principal y te preguntará antes de tocar código.');
  for (const ms of [3000, 20000]) setTimeout(() => { if (modalKey === key) loadTabs(key, item); }, ms);
}

// ---- Pestañas de Claude ya abiertas en Orca sobre esta PR/issue ----
// Se buscan al abrir la ventana y en cada actualizacion (~0,5 s, sin bloquear): mientras, se
// pinta lo ultimo que se encontro. Sin ninguna, la seccion no sale.
let tabsState = { key: null, tabs: [] };

function tabsHtml(key) {
  const tabs = tabsState.key === key ? tabsState.tabs : [];
  if (!tabs.length) return '';
  const why = (t) => (t.reason === 'worktree' ? `worktree ${t.worktree}` : t.reason === 'pr' ? 'menciona el número' : `menciona la ${t.reason}`);
  // la que se esta viendo en el chat de la derecha, marcada
  const rows = tabs.map((t) => {
    const active = chat?.key === key && chat.tab === t.handle;
    return `
    <div class="gh-tab-row${active ? ' active' : ''}">
      <button class="gh-tab-link" type="button" data-handle="${escapeHtml(t.handle)}" aria-pressed="${active}" title="Ver esta conversación aquí, a la derecha">
        <span class="gh-tab-title">${escapeHtml(t.title)}</span><span class="gh-tab-why">${escapeHtml(why(t))}</span>
      </button>
      <button class="gh-tab-orca" type="button" data-orca="${escapeHtml(t.handle)}" title="Ir a esta pestaña en Orca" aria-label="Ir a esta pestaña en Orca">↗</button>
    </div>`;
  }).join('');
  return `<div class="gh-tabs-head">🗂️ Ya abiertas en Orca</div><div class="gh-tabs-list">${rows}</div>`;
}

export function paintTabs(key) {
  const el = document.getElementById('ghPrTabs');
  if (el && modalKey === key) el.innerHTML = tabsHtml(key);
}

async function loadTabs(key, item) {
  const params = new URLSearchParams({ number: String(item.number) });
  if (item.kind === 'pr' && item.head) params.set('branch', item.head);
  const issues = (item.linkedIssues || []).map((i) => i.number).filter(Boolean);
  if (issues.length) params.set('issues', issues.join(','));
  try {
    const res = await fetch(`/api/repo/${encodeURIComponent(repoLabelOfKey(key))}/tabs?${params}`);
    if (!res.ok) return; // Orca cerrado o similar: simplemente no se ensenan
    tabsState = { key, tabs: await res.json() };
    paintTabs(key);
  } catch { /* sin servidor: nada que ensenar */ }
}

// Pone la conversacion de esa pestaña en el chat de la derecha. Si no se encuentra (pestaña nueva
// que aun se llama "Claude Code", sesion de otra maquina...), se salta a Orca como antes
async function showTabChat(btn) {
  const key = modalKey;
  const handle = btn.dataset.handle;
  if (chat?.key === key && chat.tab === handle) return; // ya es la que se ve
  btn.classList.add('loading');
  const result = await openTabChat(key, repoLabelOfKey(key), handle).catch((err) => ({ ok: false, error: err.message }));
  btn.classList.remove('loading');
  if (result.ok === false) {
    showToast('No puedo mostrar esa conversación aquí', `${result.error}. Te llevo a la pestaña en Orca.`);
    focusTab(handle);
    return;
  }
  paintTabs(key);
}

async function focusTab(handle) {
  const result = await postRepoAction(repoLabelOfKey(modalKey), 'tab-focus', { handle })
    .catch((err) => ({ ok: false, error: err.message }));
  if (result.ok === false) showToast('No se pudo abrir la pestaña', result.error);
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
  const item = githubItems.get(key) || offBoardItems.get(key);
  if (!item) return;
  const modal = document.getElementById('ghModal');
  const scroller = document.getElementById('ghModalBody');
  const scrollTop = scroller.scrollTop;
  if (!refresh) {
    // saltando de una PR a otra de su pila, el foco vuelve a la tarjeta de la primera
    if (modal.hidden || modalClosing) modalReturnFocus = document.activeElement;
    // la foto y los avisos de ANTES de abrirla: es lo que se compara y se ensena como novedad
    const repo = (githubData || []).find((r) => r.repoLabel === repoLabelOfKey(key));
    modalCtx = { since: snapshots.get(key) || null, events: unseen.get(key) || [], me: repo?.me || null, merge: repo?.merge || null };
  }
  modalKey = key;
  markSeen(key);
  // la estas viendo: la proxima vez se comparara con como esta ahora
  if (githubItems.has(key)) {
    snapshots.set(key, snapshotOf(item, Date.now(), true));
    saveSnapshots();
  }

  document.getElementById('ghModalTitle').innerHTML =
    `${kindTag(item)} ${item.isDraft ? '<span title="Borrador">✏️</span> ' : ''}${escapeHtml(item.title)} <span class="gh-num">#${item.number}</span>`;
  document.getElementById('ghModalLink').href = item.url;
  // una actualizacion automatica deja los desplegables como los tenias (abiertos o cerrados)
  const openState = refresh ? detailsState(scroller) : null;
  // la lista de "Pedir review de nuevo", si la tenias abierta, sigue abierta y con lo que marcaste
  const rrPanel = refresh ? scroller.querySelector('.gh-rr-panel:not([hidden])') : null;
  const rrChecked = rrPanel ? new Map([...rrPanel.querySelectorAll('input')].map((i) => [i.value, i.checked])) : null;
  scroller.innerHTML = renderNews(item, modalCtx) + renderMeta(key, item) + prActions(key, item) + `<div id="ghPrTabs" class="gh-tabs">${tabsHtml(key)}</div>` + renderBody(item) + renderConversation(item, modalCtx);
  if (openState) restoreDetails(scroller, openState);
  const newRr = rrChecked && scroller.querySelector('.gh-rr-panel');
  if (newRr) {
    newRr.hidden = false;
    scroller.querySelector('[data-action="rerequest-toggle"]')?.setAttribute('aria-expanded', 'true');
    for (const input of newRr.querySelectorAll('input')) if (rrChecked.has(input.value)) input.checked = rrChecked.get(input.value);
  }
  syncChat();
  loadTabs(key, item);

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
  } else {
    scroller.scrollTop = 0; // otra PR en la misma ventana (desde su pila)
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
  // otra PR de la pila: si esta en el tablero se abre aqui; si no (o con Ctrl/Cmd), en GitHub
  const stackLink = e.target.closest('a[data-pr-key]');
  if (stackLink && githubItems.has(stackLink.dataset.prKey) && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    e.preventDefault();
    openModal(stackLink.dataset.prKey);
    return;
  }
  const orcaBtn = e.target.closest('.gh-tab-orca');
  if (orcaBtn) { focusTab(orcaBtn.dataset.orca); return; }
  const tabBtn = e.target.closest('.gh-tab-link');
  if (tabBtn) { showTabChat(tabBtn); return; }
  const actionBtn = e.target.closest('.gh-ready-btn');
  if (actionBtn && !actionBtn.disabled) {
    const action = actionBtn.dataset.action;
    if (actionBtn.dataset.mode) startReview(modalKey, actionBtn, actionBtn.dataset.mode);
    else if (action === 'ready') markReady(actionBtn);
    else if (action === 'merge') mergePr(actionBtn);
    else if (action === 'agent') openPrAgent(actionBtn);
    else if (action === 'rerequest-send') rerequestReview(actionBtn);
    else if (action === 'rerequest-toggle') {
      const panel = document.querySelector('#ghModalBody .gh-rr-panel');
      if (panel) {
        panel.hidden = !panel.hidden;
        actionBtn.setAttribute('aria-expanded', String(!panel.hidden));
      }
    }
    return;
  }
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
