// Pestaña Repo: arbol de issues (icono junto a "Asignado a mi"). Las epicas enteras de lo que tienes
// asignado, con el estado de cada issue; al pulsar una se abre su ventana encima.

import { escapeHtml, formatAgo } from '../core/format.js';
import { loadingHtml, showToast } from '../core/ui.js';
import { kindTag } from './cards.js';
import { itemKey, REVIEW_STATES } from './constants.js';
import { githubData, githubItems, offBoardItems } from './data.js';
import { modalKey, openModal } from './modal.js';

const trees = new Map();   // repo -> { roots, at }: lo ultimo cargado, para pintarlo al momento
const toggled = new Set(); // "repo#numero" plegadas o desplegadas a mano (al reves de como salen)
let openRepo = null;       // repo del arbol abierto, o null
let loading = false;
let loadError = null;

// "map": esquema de cajas de izquierda a derecha; "list": una fila por issue, con todo el detalle
const VIEW_PREF = 'klawmo.treeView';
let view = 'map';
try { if (localStorage.getItem(VIEW_PREF) === 'list') view = 'list'; } catch { /* la de serie */ }

const modal = document.getElementById('treeModal');
const body = document.getElementById('treeBody');

// ---- Estado de cada issue ----
// Uno por issue, el que mas adelantada la deja. Que este bloqueada se dice siempre aparte (⛔ #N):
// puede tener ya PR o worktree y seguir esperando a otra
const STATES = {
  done: 'Hechas',
  pr: 'Con PR',
  progress: 'En marcha',
  blocked: 'Bloqueadas',
  ready: 'Se pueden empezar',
};
const IN_PROGRESS_RE = /progress|progreso|en curso|en marcha/i;

function stateOf(node) {
  if (node.state === 'CLOSED') return 'done';
  if (node.prs.some((pr) => pr.state === 'OPEN')) return 'pr';
  if (node.hasWorktree || IN_PROGRESS_RE.test(node.status || '')) return 'progress';
  return node.blocked ? 'blocked' : 'ready';
}

const leaves = (node) => (node.children.length ? node.children.flatMap(leaves) : [node]);
const keyOf = (node) => itemKey(openRepo, node);
// las ramas ya cerradas salen plegadas
const isOpen = (node) => (node.state !== 'CLOSED') !== toggled.has(keyOf(node));

// ---- Pintado ----

function prChip(pr, short = false) {
  const [cls, text] = pr.state === 'MERGED' ? ['gray', 'mergeada']
    : pr.isDraft ? ['gray', 'borrador']
    : pr.review ? [REVIEW_STATES[pr.review].cls, REVIEW_STATES[pr.review].label]
    : ['blue', 'abierta'];
  return `<a class="tree-chip ${cls}" data-pr="${pr.number}" href="${escapeHtml(pr.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`${pr.title} · ${pr.author} · ${text}`)}">PR ${short ? pr.number : `#${pr.number} · ${text}`}</a>`;
}

function chips(node, me) {
  const out = [];
  if (node.state === 'OPEN') {
    for (const b of node.blockedBy) {
      out.push(`<a class="tree-chip red" data-jump="${escapeHtml(b.url)}" href="${escapeHtml(b.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`Bloqueada por #${b.number} ${b.title}`)}">⛔ #${b.number}</a>`);
    }
    if (node.blockedStatus) out.push(`<span class="tree-chip red">⛔ ${escapeHtml(node.blockedStatus)}</span>`);
    if (node.hasWorktree) out.push('<span class="tree-chip amber" title="Tienes un worktree local de esta issue">worktree</span>');
    if (node.status && !node.blockedStatus) out.push(`<span class="tree-chip gray" title="Estado en el tablero de Projects">${escapeHtml(node.status)}</span>`);
  }
  out.push(...node.prs.map(prChip));
  // GitHub las cuenta pero no las devuelve (p. ej. de un repo al que no tienes acceso)
  const hidden = node.subIssues.total - node.children.length;
  if (hidden > 0) out.push(`<span class="tree-who" title="GitHub las cuenta como sub-issues pero no las enseña: suelen ser de un repo al que no tienes acceso">+${hidden} no visible${hidden > 1 ? 's' : ''}</span>`);
  // de quien es, solo si no es tuya
  if (node.state === 'OPEN' && !node.assignees.includes(me)) {
    out.push(`<span class="tree-who">${node.assignees.length ? escapeHtml(node.assignees.join(', ')) : 'sin asignar'}</span>`);
  }
  return out.join('');
}

// Lo que comparten la fila y la caja: si esta desplegada, icono de estado y boton de plegar
function nodeParts(node) {
  const state = stateOf(node);
  const parent = node.children.length > 0;
  const open = parent && isOpen(node);
  const { total, completed: done } = node.subIssues;
  const label = node.stateReason === 'NOT_PLANNED' ? 'Descartada' : STATES[state];
  // en un padre, un anillo con lo que lleva hecho en vez del estado: el trabajo esta en sus hijas
  const icon = parent && state !== 'done'
    ? `<span class="tree-ring" style="--done: ${Math.round((done / total) * 100)}%" title="${done} de ${total} hechas"></span>`
    : `<span class="tree-dot ${state}" role="img" aria-label="${label}" title="${label}"></span>`;
  const toggle = parent
    ? `<button class="tree-toggle" type="button" aria-expanded="${open}" aria-label="${open ? 'Plegar' : 'Desplegar'} #${node.number}">▸</button>`
    : '';
  return { state, label, parent, open, icon, toggle, count: parent ? `<span class="tree-count">${done}/${total}</span>` : '' };
}

// Esquema: en la caja solo cabe lo justo (la primera que bloquea y la ultima PR); el resto, al pasar
// el raton, que ademas resalta las que la bloquean
function renderBox(node, me) {
  const { state, label, parent, open, icon, toggle, count } = nodeParts(node);
  const isDone = node.state === 'CLOSED';
  const blockers = isDone ? [] : node.blockedBy;
  const pr = node.prs.find((p) => p.state === 'OPEN') || node.prs.at(-1);
  const hidden = node.subIssues.total - node.children.length;
  const tip = [
    `#${node.number} ${node.title}`,
    parent ? `${node.subIssues.completed} de ${node.subIssues.total} sub-issues hechas${hidden > 0 ? ` (${hidden} no visible${hidden > 1 ? 's' : ''})` : ''}` : label,
    ...blockers.map((b) => `⛔ Bloqueada por #${b.number} ${b.title}`),
    node.status && `Tablero: ${node.status}`,
    node.hasWorktree && 'Con worktree local',
    !isDone && !node.assignees.includes(me) && (node.assignees.length ? `Asignada a ${node.assignees.join(', ')}` : 'Sin asignar'),
  ].filter(Boolean).join('\n');
  const chips = [];
  if (blockers.length) {
    const [b] = blockers;
    chips.push(`<a class="tree-chip red" data-jump="${escapeHtml(b.url)}" href="${escapeHtml(b.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(blockers.map((x) => `Bloqueada por #${x.number} ${x.title}`).join('\n'))}">⛔ ${b.number}${blockers.length > 1 ? ` +${blockers.length - 1}` : ''}</a>`);
  } else if (!isDone && node.blockedStatus) chips.push(`<span class="tree-chip red" title="${escapeHtml(node.blockedStatus)}">⛔</span>`);
  if (pr && !isDone) chips.push(prChip(pr, true));
  return `
    <li>
      <div class="tree-row tree-box ${state}${parent ? ' parent' : ''}${open ? ' open' : ''}" data-key="${escapeHtml(keyOf(node))}" data-url="${escapeHtml(node.url)}" data-blockers="${escapeHtml(blockers.map((b) => b.url).join(' '))}">
        <button class="tree-open" type="button" data-number="${node.number}"${node.repo ? ' data-external' : ''} title="${escapeHtml(tip)}">
          <span class="tree-box-top">${icon}<span class="gh-num">${escapeHtml(node.repo || '')}#${node.number}</span>${count}</span>
          <span class="tree-title">${escapeHtml(node.title)}</span>
        </button>
        <span class="tree-chips">${chips.join('')}</span>
        ${toggle}
      </div>
      ${open ? `<ul>${node.children.map((c) => renderBox(c, me)).join('')}</ul>` : ''}
    </li>`;
}

function renderNode(node, me) {
  const { state, open, icon, toggle, count } = nodeParts(node);
  return `
    <li>
      <div class="tree-row ${state}" data-key="${escapeHtml(keyOf(node))}" data-url="${escapeHtml(node.url)}">
        ${toggle || '<span class="tree-toggle"></span>'}
        <button class="tree-open" type="button" data-number="${node.number}"${node.repo ? ' data-external' : ''} title="${escapeHtml(node.title)}">
          ${icon}${node.type ? kindTag({ kind: 'issue', issueType: node.type }) : ''}
          <span class="gh-num">${escapeHtml(node.repo || '')}#${node.number}</span>
          <span class="tree-title">${escapeHtml(node.title)}</span>
          ${count}
        </button>
        <span class="tree-chips">${chips(node, me)}</span>
      </div>
      ${open ? `<ul>${node.children.map((c) => renderNode(c, me)).join('')}</ul>` : ''}
    </li>`;
}

function renderSummary(tree) {
  const count = {};
  for (const leaf of tree.roots.flatMap(leaves)) count[stateOf(leaf)] = (count[stateOf(leaf)] || 0) + 1;
  return Object.entries(STATES)
    .map(([state, label]) => `<span class="tree-legend"><span class="tree-dot ${state}"></span>${label} <b>${count[state] || 0}</b></span>`)
    .join('');
}

function render() {
  const tree = trees.get(openRepo);
  for (const b of document.querySelectorAll('#treeViews button')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  const btn = document.getElementById('treeRefresh');
  btn.disabled = loading;
  btn.innerHTML = loading ? '<span class="btn-spinner" aria-hidden="true"></span>Actualizando…' : '↻ Actualizar';
  btn.title = tree ? `Cargado hace ${formatAgo(tree.at)}` : '';
  document.getElementById('treeSummary').innerHTML = tree?.roots.length ? renderSummary(tree) : '';
  const error = loadError ? `<div class="gh-error">No se pudo cargar el árbol: ${escapeHtml(loadError)}</div>` : '';
  if (!tree) {
    body.innerHTML = error || loadingHtml('Cargando el árbol de issues…');
    return;
  }
  const me = githubData?.find((r) => r.repoLabel === openRepo)?.me;
  const { scrollTop, scrollLeft } = body;
  const renderItem = view === 'map' ? renderBox : renderNode;
  body.innerHTML = error + (tree.roots.length
    ? `<ul class="tree ${view}">${tree.roots.map((n) => renderItem(n, me)).join('')}</ul>`
    : '<div class="gh-empty">No tienes issues asignadas.</div>');
  body.scrollTop = scrollTop;
  body.scrollLeft = scrollLeft;
}

// ---- Carga, abrir y cerrar ----

async function load(force = false) {
  const repo = openRepo;
  loading = true;
  loadError = null;
  render();
  const url = `/api/repo/${encodeURIComponent(repo)}/issue-tree`;
  // la primera vez, mientras contesta GitHub, el ultimo arbol que guardo el servidor
  if (!trees.has(repo)) {
    fetch(`${url}?fast=1`).then((res) => (res.ok ? res.json() : null)).then((saved) => {
      if (!saved || trees.has(repo)) return;
      trees.set(repo, saved);
      if (openRepo === repo) render();
    }).catch(() => { /* ya llegara el bueno */ });
  }
  let error = null;
  try {
    const res = await fetch(`${url}${force ? '?force=1' : ''}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || String(res.status));
    trees.set(repo, data);
  } catch (err) {
    error = err.message;
  }
  if (openRepo !== repo) return; // se cerro (o se abrio el de otro repo) mientras tanto
  loading = false;
  loadError = error;
  render();
}

export function openTree(repoLabel) {
  openRepo = repoLabel;
  document.getElementById('treeTitle').textContent = `Árbol de issues · ${repoLabel}`;
  modal.hidden = false;
  document.body.classList.add('tree-modal-open');
  body.scrollTop = 0;
  load();
  document.getElementById('treeClose').focus();
}

function closeTree() {
  const repo = openRepo;
  openRepo = null;
  modal.hidden = true;
  document.body.classList.remove('tree-modal-open');
  // el tablero se repinta cada poco: se busca el icono de ahora, no el que se pulso
  document.querySelector(`.gh-col-tree[data-repo="${CSS.escape(repo)}"]`)?.focus({ preventScroll: true });
}

// Las que estan en el tablero se abren al momento; del resto se pide antes su detalle
async function openIssue(btn) {
  const row = btn.closest('.tree-row');
  const { key, url } = row.dataset;
  if (btn.hasAttribute('data-external')) { window.open(url, '_blank', 'noopener'); return; }
  if (githubItems.has(key)) { openModal(key); return; }
  const repo = openRepo;
  row.classList.add('loading');
  try {
    const res = await fetch(`/api/repo/${encodeURIComponent(repo)}/issue/${btn.dataset.number}`);
    const item = await res.json();
    if (!res.ok) throw new Error(item.error || String(res.status));
    offBoardItems.set(key, item);
    if (openRepo === repo && !modalKey) openModal(key);
  } catch (err) {
    showToast(`No se pudo abrir #${btn.dataset.number}`, err.message);
  } finally {
    row.classList.remove('loading');
  }
}

function findPath(nodes, url) {
  for (const node of nodes) {
    if (node.url === url) return [node];
    const below = findPath(node.children, url);
    if (below) return [node, ...below];
  }
  return null;
}

// ⛔ #N: lleva a la issue que bloquea (desplegando lo que haga falta) y la resalta. false si no esta
function jumpTo(url) {
  const path = findPath(trees.get(openRepo).roots, url);
  if (!path) return false;
  for (const node of path.slice(0, -1)) {
    if (isOpen(node)) continue;
    const key = keyOf(node);
    if (!toggled.delete(key)) toggled.add(key);
  }
  render();
  const row = body.querySelector(`.tree-row[data-url="${CSS.escape(url)}"]`);
  row.scrollIntoView({ block: 'center', inline: 'center' });
  row.classList.add('flash');
  row.querySelector('.tree-open').focus({ preventScroll: true });
  return true;
}

modal.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) { closeTree(); return; }
  if (e.target.closest('#treeRefresh')) { load(true); return; }
  const viewBtn = e.target.closest('#treeViews button');
  if (viewBtn) {
    view = viewBtn.dataset.view;
    try { localStorage.setItem(VIEW_PREF, view); } catch { /* solo esta vez */ }
    render();
    body.scrollTo(0, 0);
    return;
  }
  const toggle = e.target.closest('button.tree-toggle');
  if (toggle) {
    const { key } = toggle.closest('.tree-row').dataset;
    if (!toggled.delete(key)) toggled.add(key);
    render();
    body.querySelector(`.tree-row[data-key="${CSS.escape(key)}"] .tree-toggle`)?.focus({ preventScroll: true });
    return;
  }
  const openBtn = e.target.closest('.tree-open');
  if (openBtn) { openIssue(openBtn); return; }
  // con Ctrl/Cmd, o si no estan en klawMo, los enlaces van a GitHub como siempre
  if (e.ctrlKey || e.metaKey || e.shiftKey) return;
  const jump = e.target.closest('[data-jump]');
  if (jump) { if (jumpTo(jump.dataset.jump)) e.preventDefault(); return; }
  const pr = e.target.closest('[data-pr]');
  const prKey = pr && `${openRepo}#${pr.dataset.pr}`;
  if (pr && githubItems.has(prKey)) { e.preventDefault(); openModal(prKey); }
});
// Esquema: al pasar por una caja (o llegar con el teclado) se resaltan las que la bloquean
function markBlockers(e) {
  for (const el of body.querySelectorAll('.is-blocker')) el.classList.remove('is-blocker');
  const urls = e.target.closest?.('.tree-box')?.dataset.blockers;
  if (!urls) return;
  for (const url of urls.split(' ')) body.querySelector(`.tree-box[data-url="${CSS.escape(url)}"]`)?.classList.add('is-blocker');
}
body.addEventListener('mouseover', markBlockers);
body.addEventListener('focusin', markBlockers);
// en captura: con la ventana de una issue encima, Escape cierra solo esa (modalKey aun esta puesto)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openRepo !== null && !modalKey) closeTree();
}, true);
