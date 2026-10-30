// Pestaña Ramas: HTML de cada repo y de cada fila (PR, issue, worktree, botones).

import { prsByRepo, prsFailedRepos, sizesByRepo } from './branches.js';
import { isBulkDeletable, selectionFor } from './selection.js';
import { escapeHtml, formatAbsolute, formatBytes } from '../core/format.js';

const PR_STATES = {
  OPEN: { label: 'abierta', cls: 'pr-open' },
  MERGED: { label: 'mergeada', cls: 'pr-merged' },
  CLOSED: { label: 'cerrada', cls: 'pr-closed' },
};

function link(url, text) {
  return `<a class="ext-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`;
}

const PENDING_CELL = '<span class="pending">cargando…</span>';

// pr === undefined: las PRs aun no han llegado de GitHub; null: la rama no tiene PR.
function renderPrCell(pr, failed) {
  if (pr === undefined) return PENDING_CELL;
  if (failed) return '<span class="ago" title="No se pudieron leer las PRs de GitHub (¿gh instalado y con sesión?)">no disponible</span>';
  if (!pr) return '<span class="ago">sin PR</span>';
  const state = PR_STATES[pr.state] || { label: pr.state.toLowerCase(), cls: 'pr-closed' };
  return `${link(pr.url, '#' + pr.number)} <span class="${state.cls}">${state.label}</span>`;
}

function renderIssueCell(pr) {
  if (pr === undefined) return PENDING_CELL;
  if (!pr || pr.issueNumbers.length === 0) return '<span class="ago">-</span>';
  return pr.issueNumbers
    .map((n) => link(pr.url.replace(/\/pull\/\d+$/, `/issues/${n}`), '#' + n))
    .join(', ');
}

function renderWorktreeCell(repoLabel, b) {
  if (!b.folder) return '<span class="ago">-</span>';
  if (!b.worktreeRemovable) {
    const label = (b.worktreeBlockedReason || '').includes('bloqueado') ? 'bloqueado' : 'principal';
    return `<span class="ago" title="${escapeHtml(b.worktreeBlockedReason || '')}">${label}</span>`;
  }
  if (sizesByRepo === null) return '<span class="pending">calculando…</span>';
  const size = sizesByRepo[repoLabel]?.[b.name];
  return size ? `<span class="wt-size">${formatBytes(size)}</span>` : '<span class="ago">?</span>';
}

// Que hace la papelera en cada fila:
//   - rama con worktree que se puede quitar -> quitar worktree + rama
//   - rama con worktree que no se puede quitar (principal, bloqueado) -> deshabilitada
//   - rama sin worktree -> borrar solo la rama (salvo la activa o la por defecto)
function deleteButton(repoLabel, b) {
  const data = `data-repo="${escapeHtml(repoLabel)}" data-branch="${escapeHtml(b.name)}"`;
  if (b.worktreeRemovable) {
    const size = sizesByRepo?.[repoLabel]?.[b.name];
    const title = `Eliminar worktree${size ? ` (${formatBytes(size)})` : ''} y rama`;
    return `<button class="del-btn rmwt-btn" title="${escapeHtml(title)}" ${data} data-folder="${escapeHtml(b.folder)}">🗑</button>`;
  }
  const reason = b.isCurrent ? 'No puedes borrar la rama activa'
    : b.isDefault ? 'No se borra la rama por defecto'
    : b.folder ? `No se puede quitar su worktree: ${b.worktreeBlockedReason}`
    : null;
  return `<button class="del-btn branch-del-btn" title="${escapeHtml(reason || 'Borrar rama')}" ${data} ${reason ? 'disabled' : ''}>🗑</button>`;
}

function renderBranchRow(repoLabel, b) {
  const pr = prsByRepo === null ? undefined : (prsByRepo[repoLabel]?.[b.name] ?? null);
  const prsFailed = prsFailedRepos.has(repoLabel);
  const check = isBulkDeletable(b)
    ? `<input type="checkbox" class="row-check branch-check" data-repo="${escapeHtml(repoLabel)}" data-branch="${escapeHtml(b.name)}" ${selectionFor(repoLabel).has(b.name) ? 'checked' : ''} />`
    : '';
  return `
    <tr>
      <td>${check}</td>
      <td>
        ${escapeHtml(b.name)}
        ${b.isCurrent ? '<span class="badge-current"> · actual</span>' : ''}
        ${b.isDefault ? '<span class="chip" style="margin-left:6px;">default</span>' : ''}
      </td>
      <td class="date">${formatAbsolute(b.broughtAtMs)}</td>
      <td>${renderWorktreeCell(repoLabel, b)}</td>
      <td>${renderPrCell(pr, prsFailed)}</td>
      <td>${renderIssueCell(pr)}</td>
      <td class="actions-col">
        <div class="row-actions">
          <button class="copy-btn folder-btn" title="${escapeHtml(b.folder ? 'Abrir en el explorador: ' + b.folder : 'No está abierta en ninguna carpeta (no tiene worktree)')}" data-repo="${escapeHtml(repoLabel)}" data-branch="${escapeHtml(b.name)}" ${b.folder ? '' : 'disabled'}>📂</button>
          ${deleteButton(repoLabel, b)}
        </div>
      </td>
    </tr>`;
}

export function renderRepoGroup(repo) {
  if (repo.error) {
    return `
      <div class="repo-group">
        <div class="repo-title">${escapeHtml(repo.repoLabel)} <span class="err">· error: ${escapeHtml(repo.error)}</span></div>
      </div>`;
  }
  // la rama por defecto siempre arriba, luego la activa, luego de mas reciente a mas antigua
  const rank = (b) => (b.isDefault ? 0 : b.isCurrent ? 1 : 2);
  const sorted = [...repo.branches].sort((a, b) => rank(a) - rank(b) || (b.broughtAtMs || 0) - (a.broughtAtMs || 0));

  // se descartan de la seleccion las ramas que ya no existen o han dejado de ser borrables
  const eligible = new Set(repo.branches.filter(isBulkDeletable).map((b) => b.name));
  const sel = selectionFor(repo.repoLabel);
  for (const name of [...sel]) if (!eligible.has(name)) sel.delete(name);

  const data = `data-repo="${escapeHtml(repo.repoLabel)}"`;
  const bulk = eligible.size === 0 ? '' : `
    <div class="repo-bulk">
      <label class="select-all">
        <input type="checkbox" class="branch-check-all" ${data} />
        todas las sin worktree (${eligible.size})
      </label>
      <button class="bulk-del-btn bulk-branch-del-btn" ${data} disabled>🗑 Borrar seleccionadas (<span class="bulk-count">0</span>)</button>
    </div>`;
  return `
    <div class="repo-group">
      <div class="repo-title">${escapeHtml(repo.repoLabel)} <span>${repo.branches.length} rama(s)</span>${bulk}</div>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th></th>
              <th>Rama</th>
              <th>Traída</th>
              <th>Worktree</th>
              <th>PR</th>
              <th>Issue</th>
              <th class="actions-col"></th>
            </tr>
          </thead>
          <tbody>${sorted.map((b) => renderBranchRow(repo.repoLabel, b)).join('')}</tbody>
        </table>
      </div>
    </div>`;
}
