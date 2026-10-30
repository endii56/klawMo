// Pestaña Ramas: carga (ramas, PRs y tamaños de los worktrees por separado), pintado y clics.

import { bulkDeleteBranches, deleteBranchAction, openBranchFolder, removeWorktreeAction } from './actions.js';
import { renderRepoGroup } from './render.js';
import { isBulkDeletable, selectionFor } from './selection.js';
import { escapeHtml } from '../core/format.js';
import { loadingHtml } from '../core/ui.js';

let branchRepos = null;
export let prsByRepo = null;
export let prsFailedRepos = new Set();
let prsRequestId = 0;
export let sizesByRepo = null;
let sizesRequestId = 0;

async function loadWorktreeSizes() {
  const requestId = ++sizesRequestId;
  let data = [];
  try {
    const res = await fetch('/api/worktree-sizes');
    if (res.ok) data = await res.json();
  } catch {
    // sin tamanos: las celdas muestran "?"
  }
  if (requestId !== sizesRequestId) return;
  sizesByRepo = Object.fromEntries(data.map((r) => [r.repoLabel, r.sizes]));
  renderBranches();
}

function renderBranches() {
  if (!branchRepos) return;
  const content = document.getElementById('branchesContent');
  if (branchRepos.length === 0) {
    content.innerHTML = '<div class="empty"><div class="big">🌿</div>No hay repos configurados. Añade "repos" en config.json.</div>';
    return;
  }
  content.innerHTML = branchRepos.map((repo) => renderRepoGroup(repo)).join('');
  branchRepos.forEach((repo) => syncBulkControls(repo.repoLabel));
}

// Actualiza en el sitio (sin repintar la tabla, para no perder el scroll) el checkbox de
// "todas", el contador y el boton de borrado en lote de un repo.
function syncBulkControls(repoLabel) {
  const repo = branchRepos?.find((r) => r.repoLabel === repoLabel);
  if (!repo) return;
  const eligibleCount = repo.branches.filter(isBulkDeletable).length;
  const count = selectionFor(repoLabel).size;
  const content = document.getElementById('branchesContent');
  for (const el of content.querySelectorAll('.branch-check-all')) {
    if (el.dataset.repo !== repoLabel) continue;
    el.checked = eligibleCount > 0 && count === eligibleCount;
    el.indeterminate = count > 0 && count < eligibleCount;
  }
  for (const el of content.querySelectorAll('.bulk-branch-del-btn')) {
    if (el.dataset.repo !== repoLabel) continue;
    el.disabled = count === 0;
    el.querySelector('.bulk-count').textContent = count;
  }
}

document.getElementById('branchesContent').addEventListener('change', (e) => {
  const el = e.target;
  if (el.matches('.branch-check')) {
    const sel = selectionFor(el.dataset.repo);
    if (el.checked) sel.add(el.dataset.branch);
    else sel.delete(el.dataset.branch);
    syncBulkControls(el.dataset.repo);
  } else if (el.matches('.branch-check-all')) {
    const repoLabel = el.dataset.repo;
    const repo = branchRepos.find((r) => r.repoLabel === repoLabel);
    const sel = selectionFor(repoLabel);
    sel.clear();
    if (el.checked) repo.branches.filter(isBulkDeletable).forEach((b) => sel.add(b.name));
    for (const box of document.querySelectorAll('#branchesContent .branch-check')) {
      if (box.dataset.repo === repoLabel) box.checked = el.checked;
    }
    syncBulkControls(repoLabel);
  }
});

async function loadBranchPrs() {
  const requestId = ++prsRequestId;
  let data;
  try {
    const res = await fetch('/api/branch-prs');
    if (!res.ok) throw new Error(String(res.status));
    data = await res.json();
  } catch {
    if (requestId !== prsRequestId) return;
    prsByRepo = {};
    prsFailedRepos = new Set((branchRepos || []).map((r) => r.repoLabel));
    renderBranches();
    return;
  }
  // si mientras tanto se lanzo otra carga, esta respuesta ya esta obsoleta
  if (requestId !== prsRequestId) return;
  prsByRepo = Object.fromEntries(data.map((r) => [r.repoLabel, r.prs]));
  prsFailedRepos = new Set(data.filter((r) => r.error).map((r) => r.repoLabel));
  renderBranches();
}

// Las ramas (git local) se pintan al momento; las PRs (GitHub) y los tamanos de los worktrees
// (du) tardan mas y rellenan sus columnas cuando llegan. Tras borrar una rama no se vuelven a
// pedir: lo que ya se tiene sigue valiendo para las ramas que quedan.
export async function loadBranches({ refreshPrs = true } = {}) {
  const content = document.getElementById('branchesContent');
  if (refreshPrs) {
    loadBranchPrs();
    loadWorktreeSizes();
  }
  if (!branchRepos) content.innerHTML = loadingHtml('Cargando ramas…');
  try {
    const res = await fetch('/api/branches');
    branchRepos = await res.json();
  } catch (err) {
    content.innerHTML = `<div class="empty">No se pudieron cargar las ramas: ${escapeHtml(err.message)}</div>`;
    return;
  }
  renderBranches();
}

document.getElementById('branchesContent').addEventListener('click', (e) => {
  const btn = e.target.closest('.branch-del-btn, .rmwt-btn, .folder-btn, .bulk-branch-del-btn');
  if (!btn || btn.disabled) return;
  const { repo, branch } = btn.dataset;
  if (btn.classList.contains('bulk-branch-del-btn')) bulkDeleteBranches(repo);
  else if (btn.classList.contains('folder-btn')) openBranchFolder(repo, branch);
  else if (btn.classList.contains('rmwt-btn')) removeWorktreeAction(repo, branch, btn.dataset.folder);
  else deleteBranchAction(repo, branch, btn);
});
