// Pestaña Repo: el tablero (columnas, use cases con sus tasks, orden) y los clics sobre las tarjetas.

import { escapeHtml, formatAgo } from '../core/format.js';
import { loadingHtml } from '../core/ui.js';
import { closedIssues, kindTag, renderCard } from './cards.js';
import { GH_COLUMNS, itemKey } from './constants.js';
import { githubData, githubItems, githubLoadedAt, githubRefreshError, githubStale, refreshNow } from './data.js';
import { demoNote } from './demo.js';
import { openModal } from './modal.js';
import { toggleNotify } from './notify.js';
import { CLOSED_RANK, PIN_RANK, pins, togglePin } from './pins.js';
import { finishReview, resolvableKeys, reviewableKeys, selfReviewKeys, startResolve, startReview } from './reviews.js';
import { openAgent } from './agents.js';
import { markAllSeen, markSeen, unseen } from './seen.js';
import { openTree } from './tree.js';

// ---- Use cases con sus tasks apiladas (sub-issues de GitHub) ----
// Segun "github.hierarchy" (llega con cada repo):
//   useCase: las tasks se apilan bajo su use case (tipo de issue "Use Case")
//   parent:  cada sub-issue bajo su padre, sea del tipo que sea (repos sin tipos de issue)

const isUseCase = (type) => (type || '').toLowerCase().replace(/[^a-z]/g, '') === 'usecase';

// Issue que agrupa a otras (use case, o con "parent" cualquiera con sub-issues): no se "resuelve"
// con ▶, se resuelven sus hijas
function isContainer(repo, item) {
  return repo.hierarchy === 'parent' ? !!item.subIssues?.total : isUseCase(item.issueType);
}

// Numero del grupo en el que va una tarjeta (el de su padre, o el suyo si es contenedora), o null
function groupOf(repo, item) {
  if (repo.hierarchy === 'parent') return item.parent ? item.parent.number : item.subIssues?.total ? item.number : null;
  return item.parent && isUseCase(item.parent.type) ? item.parent.number : isUseCase(item.issueType) ? item.number : null;
}

// Cuando el use case de una task no esta en la columna (no es tuyo, o esta cerrado) se
// pinta una cabecera "fantasma" con su numero y titulo, para no perder el contexto.
function renderGhostParent(parent) {
  const state = parent.state === 'CLOSED' ? 'cerrado' : 'abierto';
  return `
    <div class="gh-ghost-parent" title="Este ${escapeHtml(parent.type || 'issue')} no está en tu columna (${state}, no asignado a ti)">
      ${kindTag({ kind: 'issue', issueType: parent.type })}
      <span class="gh-num">#${parent.number}</span>
      <span class="gh-ghost-title">${escapeHtml(parent.title)}</span>
      <span class="ago">${state}</span>
      <a class="gh-open" href="${escapeHtml(parent.url)}" target="_blank" rel="noopener noreferrer" title="Abrir en GitHub">↗</a>
    </div>`;
}

function renderStack(repo, group) {
  const head = group.head ? renderCard(itemKey(repo.repoLabel, group.head), group.head) : renderGhostParent(group.ghost);
  const children = group.children
    .map((child) => `<div class="gh-stack-item">${renderCard(itemKey(repo.repoLabel, child), child)}</div>`)
    .join('');
  return `<div class="gh-stack">${head}<div class="gh-stack-children">${children}</div></div>`;
}

// Tarjetas de la columna en orden: las tasks de un mismo use case van juntas bajo el, y el
// grupo se coloca donde toque a su miembro mejor colocado (si fijas una task arriba, sube
// todo su use case). Un use case sin tasks en la columna sale como tarjeta normal.
function columnCards(repo, items) {
  const groups = new Map();
  for (const item of items) {
    const g = groupOf(repo, item);
    if (g === null) continue;
    if (!groups.has(g)) groups.set(g, { head: null, ghost: null, children: [] });
    const group = groups.get(g);
    if (item.number === g) group.head = item;
    else {
      group.children.push(item);
      group.ghost ??= item.parent;
    }
  }
  const emitted = new Set();
  const parts = [];
  for (const item of items) {
    const g = groupOf(repo, item);
    const group = g === null ? null : groups.get(g);
    if (!group || group.children.length === 0) {
      parts.push(renderCard(itemKey(repo.repoLabel, item), item));
    } else if (!emitted.has(g)) {
      emitted.add(g);
      parts.push(renderStack(repo, group));
    }
  }
  return parts.join('');
}

const EYE_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="8" cy="8" r="2" fill="currentColor"/></svg>';

// Ojo junto al contador: solo si alguna tarjeta de la columna tiene novedades sin ver
function seenButton(repo, items) {
  const news = items.reduce((sum, item) => sum + (unseen.get(itemKey(repo.repoLabel, item))?.length || 0), 0);
  if (news === 0) return '';
  const label = `Dar por vistas las ${news} novedad${news === 1 ? '' : 'es'} de esta columna`;
  return `<button class="gh-col-seen" type="button" title="${label}" aria-label="${label}">${EYE_ICON}</button>`;
}

const TREE_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 5v7.5h5M4 8h5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><rect x="2" y="1.5" width="4" height="4" rx="1" fill="currentColor"/><rect x="9.5" y="6" width="4" height="4" rx="1" fill="currentColor"/><rect x="9.5" y="10.8" width="4" height="4" rx="1" fill="currentColor"/></svg>';

// La columna solo apila cada issue bajo su padre: el arbol ensena todos los niveles
function treeButton(repo) {
  return `<button class="gh-col-tree" type="button" data-repo="${escapeHtml(repo.repoLabel)}" title="Ver el árbol de issues" aria-label="Ver el árbol de issues">${TREE_ICON}</button>`;
}

function renderColumn(repo, { key, title, empty, markAllSeen: withSeenBtn, tree }) {
  const section = repo[key];
  const rank = (item) => PIN_RANK[pins.get(itemKey(repo.repoLabel, item))] ?? (closedIssues(item).length ? CLOSED_RANK : 1);
  // sort estable: dentro de cada grupo (fijadas / normales / al final) se mantiene el orden de siempre
  const sorted = [...section.items].sort((a, b) => rank(a) - rank(b));
  for (const item of sorted) githubItems.set(itemKey(repo.repoLabel, item), item);
  // En "Revisadas por mi", las re-reviews van arriba en su propio tramo: te toca a ti
  const turn = sorted.filter((i) => i.reReview);
  const cards = turn.length === 0
    ? columnCards(repo, sorted)
    : `<div class="gh-col-divider turn">↻ Te toca revisar</div>${columnCards(repo, turn)}`
      + (turn.length < sorted.length ? `<div class="gh-col-divider">Esperando a otros</div>${columnCards(repo, sorted.filter((i) => !i.reReview))}` : '');
  const error = section.error ? `<div class="gh-error">No se pudo cargar del todo: ${escapeHtml(section.error)}</div>` : '';
  return `
    <section class="gh-col">
      <div class="gh-col-head">${title}<span class="count">${section.items.length}</span>${withSeenBtn ? seenButton(repo, section.items) : ''}${tree ? treeButton(repo) : ''}</div>
      <div class="gh-col-body" data-col="${escapeHtml(`${repo.repoLabel}:${key}`)}">${error}${cards || (section.error ? '' : `<div class="gh-empty">${empty}</div>`)}</div>
    </section>`;
}

export function renderGithub() {
  renderGithubStatus();
  const content = document.getElementById('repoContent');
  if (!githubData) {
    content.innerHTML = loadingHtml('Cargando lo pendiente en GitHub…');
    return;
  }
  if (githubData.length === 0) {
    content.innerHTML = '<div class="empty"><div class="big">🌿</div>No hay repos configurados. Añade "repos" en config.json.</div>';
    return;
  }
  githubItems.clear();
  // tarjetas con boton "🔍 Revisar": las que me piden review y las re-reviews ("te toca")
  // y en "Mis PRs" la lupa sola (autorrevision)
  reviewableKeys.clear();
  selfReviewKeys.clear();
  resolvableKeys.clear();
  for (const repo of githubData) {
    // ▶ Resolver: issues asignadas que no agrupan a otras (use cases...) y aun no tienen worktree local
    for (const item of repo.assigned.items) {
      if (item.kind === 'issue' && item.hasWorktree === false && !isContainer(repo, item)) {
        resolvableKeys.add(itemKey(repo.repoLabel, item));
      }
    }
    for (const item of [...repo.reviewRequested.items, ...repo.reviewed.items.filter((i) => i.reReview)]) {
      reviewableKeys.add(itemKey(repo.repoLabel, item));
    }
    for (const item of repo.myPrs.items) {
      if (item.kind !== 'pr') continue;
      const key = itemKey(repo.repoLabel, item);
      reviewableKeys.add(key);
      selfReviewKeys.add(key);
    }
  }
  // se repinta todo (cada actualizacion, al fijar...): se guarda y restaura el scroll de cada
  // columna para que no vuelva arriba sola
  const scrolls = new Map([...content.querySelectorAll('.gh-col-body')].map((el) => [el.dataset.col, el.scrollTop]));
  const outerScroll = content.scrollTop;
  const showRepoName = githubData.length > 1;
  content.innerHTML = githubData.map((repo) => `
    ${showRepoName ? `<div class="gh-repo-name">${escapeHtml(repo.repoLabel)}</div>` : ''}
    <div class="gh-board${showRepoName ? '' : ' single'}">${GH_COLUMNS.map((col) => renderColumn(repo, col)).join('')}</div>`).join('');
  for (const el of content.querySelectorAll('.gh-col-body')) {
    if (scrolls.has(el.dataset.col)) el.scrollTop = scrolls.get(el.dataset.col);
  }
  content.scrollTop = outerScroll;
}

// Sin "actualizado hace…": solo se dice algo si la ultima actualizacion fallo, o si lo que se ve
// es lo guardado de la ultima vez y se esta actualizando (servidor recien arrancado).
export function renderGithubStatus() {
  const status = document.getElementById('ghStatus');
  status.innerHTML = githubRefreshError && githubLoadedAt
    ? `<span style="color: var(--red)" title="${escapeHtml(githubRefreshError)}">⚠ no se pudo actualizar; mostrando lo de hace ${formatAgo(githubLoadedAt)}</span>`
    : githubStale ? '<span class="ago">↻ Actualizando con GitHub…</span>'
    : demoNote ? `<span class="demo-note">🧪 ${escapeHtml(demoNote)}</span>` : '';
}

const repoContent = document.getElementById('repoContent');
repoContent.addEventListener('click', (e) => {
  const seenBtn = e.target.closest('.gh-col-seen');
  if (seenBtn) {
    const keys = [...seenBtn.closest('.gh-col').querySelectorAll('.gh-card[data-key]')].map((c) => c.dataset.key);
    markAllSeen(keys);
    return;
  }
  const treeBtn = e.target.closest('.gh-col-tree');
  if (treeBtn) { openTree(treeBtn.dataset.repo); return; }
  const card = e.target.closest('.gh-card');
  if (!card) return;
  if (e.target.closest('.gh-agent-btn')) {
    const key = card.dataset.key;
    openAgent(key).then((done) => { if (!done) openModal(key); });
    return;
  }
  const doneBtn = e.target.closest('.gh-review-done');
  if (doneBtn) { finishReview(card.dataset.key, doneBtn); return; }
  const resolveBtn = e.target.closest('.gh-resolve-btn');
  if (resolveBtn) { startResolve(card.dataset.key, resolveBtn); return; }
  const reviewBtn = e.target.closest('.gh-review-btn');
  if (reviewBtn) { startReview(card.dataset.key, reviewBtn); return; }
  const pinBtn = e.target.closest('.gh-pin-btn');
  if (pinBtn) { togglePin(card.dataset.key, pinBtn.dataset.pin, pinBtn); return; }
  // ↗ abre GitHub sin abrir la ventana, pero cuenta como "visto"
  if (e.target.closest('a')) { markSeen(card.dataset.key); return; }
  openModal(card.dataset.key);
});
repoContent.addEventListener('keydown', (e) => {
  const card = e.target.closest('.gh-card');
  if (!card || e.target !== card || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  openModal(card.dataset.key);
});
document.getElementById('ghRefreshBtn').addEventListener('click', refreshNow);
document.getElementById('ghNotifyBtn').addEventListener('click', toggleNotify);
