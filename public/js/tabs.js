// Pestañas (Repo / Ramas / Sesiones): cambiar de una a otra y la pastilla que marca la activa.

import { loadBranches } from './branches/branches.js';
import { loadGithub } from './repo/data.js';
import { refresh } from './sessions/sessions.js';

// Coloca la pastilla de degradado bajo la pestaña activa (se anima por CSS). Se recalcula
// tambien al cambiar el ancho de una pestaña, p. ej. cuando aparece el contador de Repo.
export function moveTabIndicator({ animate = true } = {}) {
  const active = document.querySelector('.tab-btn.active');
  const indicator = document.getElementById('tabIndicator');
  if (!active) return;
  if (!animate) indicator.style.transition = 'none';
  indicator.style.left = `${active.offsetLeft}px`;
  indicator.style.width = `${active.offsetWidth}px`;
  if (!animate) {
    void indicator.offsetWidth; // aplica la posicion sin transicion antes de restaurarla
    indicator.style.transition = '';
  }
}
window.addEventListener('resize', () => moveTabIndicator({ animate: false }));
window.addEventListener('load', () => moveTabIndicator({ animate: false }));

export function switchTab(tab) {
  document.getElementById('tabSessionsBtn').classList.toggle('active', tab === 'sessions');
  document.getElementById('tabBranchesBtn').classList.toggle('active', tab === 'branches');
  document.getElementById('tabRepoBtn').classList.toggle('active', tab === 'repo');
  moveTabIndicator();
  // "recientes" y "sesiones" solo tienen sentido en la pestaña de sesiones. Se ocultan con
  // visibility (no display): siguen ocupando su sitio y la cabecera no cambia de alto.
  const stats = document.getElementById('stats');
  stats.style.visibility = tab === 'sessions' ? '' : 'hidden';
  stats.setAttribute('aria-hidden', String(tab !== 'sessions'));
  document.getElementById('sessionsCard').hidden = tab !== 'sessions';
  document.getElementById('branchesCard').hidden = tab !== 'branches';
  document.getElementById('repoCard').hidden = tab !== 'repo';
  if (tab === 'sessions') refresh();
  if (tab === 'branches') loadBranches();
  if (tab === 'repo') loadGithub();
}
// cada boton lleva su pestaña en data-tab
for (const btn of document.querySelectorAll('.tab-btn[data-tab]')) {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
}
