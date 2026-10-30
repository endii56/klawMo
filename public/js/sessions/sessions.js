// Pestaña Sesiones: tabla de sesiones de Claude Code, buscador, copiar "claude --resume" y borrar (una o en lote).

import { TOKEN_HEADER } from '../core/api.js';
import { escapeHtml, formatAbsolute, formatAgo, shortPath } from '../core/format.js';
import { hideOverlay, showOverlay, updateOverlay } from '../core/ui.js';

function renderStats(sessions) {
  const active = sessions.filter((s) => s.state === 'active').length;
  document.getElementById('stats').innerHTML = `
    <div class="stat">🟢 recientes (&lt;4h) <b>${active}</b></div>
    <div class="stat">sesiones <b>${sessions.length}</b></div>
  `;
}

let searchTerm = '';

function matchesSearch(s, term) {
  if (!term) return true;
  const haystack = [s.title, s.cwd, s.gitBranch, s.projectFolder, s.sourceLabel, ...(s.models || [])]
    .filter(Boolean).join(' ').toLowerCase();
  return haystack.includes(term);
}

document.getElementById('searchInput').addEventListener('input', (e) => {
  searchTerm = e.target.value.trim().toLowerCase();
  renderSessionsTable();
});

const selected = new Set();

async function deleteOne(id) {
  const res = await fetch('/api/session/' + encodeURIComponent(id), { method: 'DELETE', headers: TOKEN_HEADER });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || String(res.status));
  }
}

async function deleteSession(id) {
  if (!confirm('¿Borrar esta sesión? Esto elimina el fichero .jsonl de disco y no se puede deshacer.')) return;
  try {
    await deleteOne(id);
    selected.delete(id);
    refresh();
  } catch (err) {
    alert('No se pudo borrar: ' + err.message);
  }
}

function copyResumeCmd(id, btn) {
  const cmd = `claude --resume ${id}`;
  const onCopied = () => {
    const original = btn.textContent;
    btn.textContent = '✅';
    btn.classList.add('copied');
    setTimeout(() => { btn.textContent = original; btn.classList.remove('copied'); }, 1200);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(cmd).then(onCopied).catch(() => alert('No se pudo copiar. Comando: ' + cmd));
  } else {
    alert('No se pudo copiar. Comando: ' + cmd);
  }
}
// botones de cada fila: copiar el comando para reanudarla y borrarla
document.getElementById('rows').addEventListener('click', (e) => {
  const btn = e.target.closest('.copy-btn[data-id], .del-btn[data-id]');
  if (!btn) return;
  if (btn.classList.contains('copy-btn')) copyResumeCmd(btn.dataset.id, btn);
  else deleteSession(btn.dataset.id);
});

function updateToolbar(allSessions, visible) {
  const allIds = allSessions.map((s) => s.id);
  for (const id of [...selected]) {
    if (!allIds.includes(id)) selected.delete(id);
  }
  document.getElementById('selCount').textContent = `${selected.size} seleccionadas`;
  document.getElementById('bulkDeleteBtn').disabled = selected.size === 0;
  const visIds = visible.map((s) => s.id);
  const selectAll = document.getElementById('selectAll');
  selectAll.checked = visIds.length > 0 && visIds.every((id) => selected.has(id));
  selectAll.indeterminate = selected.size > 0 && !selectAll.checked;
}

document.getElementById('rows').addEventListener('change', (e) => {
  if (!e.target.matches('.row-check')) return;
  const id = e.target.dataset.id;
  if (e.target.checked) selected.add(id);
  else selected.delete(id);
  renderSessionsTable();
});

document.getElementById('selectAll').addEventListener('change', (e) => {
  const visible = lastSessions.filter((s) => matchesSearch(s, searchTerm));
  if (e.target.checked) visible.forEach((s) => selected.add(s.id));
  else visible.forEach((s) => selected.delete(s.id));
  renderSessionsTable();
});

document.getElementById('bulkDeleteBtn').addEventListener('click', async () => {
  const ids = [...selected];
  if (ids.length === 0) return;
  if (!confirm(`¿Borrar ${ids.length} sesión(es)? Esto elimina los ficheros .jsonl de disco y no se puede deshacer.`)) return;

  showOverlay(ids.length);
  let done = 0;
  let failed = 0;
  await Promise.allSettled(ids.map((id) =>
    deleteOne(id)
      .catch(() => { failed++; })
      .finally(() => { done++; updateOverlay(done, ids.length); })
  ));
  selected.clear();
  hideOverlay();
  refresh();
  if (failed > 0) alert(`${failed} de ${ids.length} no se pudieron borrar.`);
});

let lastSessions = [];

function renderSessionsTable() {
  const sessions = lastSessions.filter((s) => matchesSearch(s, searchTerm));
  const rows = document.getElementById('rows');
  const empty = document.getElementById('empty');
  updateToolbar(lastSessions, sessions);

  if (sessions.length === 0) {
    rows.innerHTML = '';
    empty.hidden = false;
    empty.querySelector('.empty-msg').textContent = lastSessions.length === 0
      ? 'Sin sesiones detectadas todavía.'
      : 'Ninguna sesión coincide con la búsqueda.';
    return;
  }
  empty.hidden = true;

  rows.innerHTML = sessions.map((s) => `
    <tr>
      <td><input type="checkbox" class="row-check" data-id="${escapeHtml(s.id)}" ${selected.has(s.id) ? 'checked' : ''} /></td>
      <td>
        <span class="dot ${s.state === 'active' ? 'state-active' : 'state-idle'}">●</span>
        <span class="state-label ${s.state === 'active' ? 'state-active' : 'state-idle'}">${s.state === 'active' ? 'reciente' : 'inactiva'}</span>
      </td>
      <td class="col-session">
        <div class="project">
          <span class="path" title="${escapeHtml(s.title || shortPath(s.cwd, s.projectFolder))}">${escapeHtml(s.title || shortPath(s.cwd, s.projectFolder))}</span>
          <span class="branch" title="${escapeHtml(shortPath(s.cwd, s.projectFolder))}${s.gitBranch ? ' · ' + escapeHtml(s.gitBranch) : ''}">${escapeHtml(shortPath(s.cwd, s.projectFolder))}${s.gitBranch ? ' · ' + escapeHtml(s.gitBranch) : ''}</span>
        </div>
      </td>
      <td><button class="copy-btn" title="Copiar comando para reanudar esta sesión" data-id="${escapeHtml(s.id)}">📋</button></td>
      <td class="date">${formatAbsolute(s.openedAtMs)}</td>
      <td class="date">
        <div class="project">
          <span>${formatAbsolute(s.lastActivityMs)}</span>
          <span class="branch ago">hace ${formatAgo(s.lastActivityMs)}</span>
        </div>
      </td>
      <td><span class="chip">${escapeHtml(s.sourceLabel)}</span></td>
      <td>${s.models.map((m) => `<span class="chip">${escapeHtml(m)}</span>`).join(' ') || '-'}</td>
      <td class="actions-col"><button class="del-btn" title="Borrar sesión" data-id="${escapeHtml(s.id)}">🗑</button></td>
    </tr>
  `).join('');
}

export async function refresh() {
  let sessions;
  try {
    const res = await fetch('/api/sessions');
    sessions = await res.json();
  } catch {
    return;
  }
  lastSessions = sessions;
  renderStats(sessions);
  renderSessionsTable();
}
