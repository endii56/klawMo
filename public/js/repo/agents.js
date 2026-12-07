// Pestaña Repo: 🤖 en las tarjetas que ya tienen una pestaña de Claude abierta en Orca (en el
// worktree de su rama, o con su numero en el titulo: ver findPrTabs en lib/orca.mjs). Se consulta
// cada AGENTS_POLL_MS con todas las tarjetas de golpe (una llamada a Orca por repo) y solo se toca
// el hueco del emoji de cada tarjeta, sin repintar el tablero (eso reiniciaria las animaciones).
// Al pulsarlo se salta a la pestaña; si hay varias, se abre la ventana, que las lista.

import { postRepoAction } from '../core/api.js';
import { escapeHtml } from '../core/format.js';
import { showToast } from '../core/ui.js';
import { GH_COLUMNS, itemKey, repoLabelOfKey } from './constants.js';
import { githubData } from './data.js';

export const AGENTS_POLL_MS = 20 * 1000;
export const agentTabs = new Map(); // "repo#numero" -> [{ handle, title }]
let polling = false;

export function agentBadge(key) {
  const tabs = agentTabs.get(key);
  if (!tabs?.length) return '';
  const title = tabs.length === 1
    ? `Ya tienes a Claude en Orca: ${tabs[0].title}\nPulsa para ir a la pestaña`
    : `Ya tienes ${tabs.length} pestañas de Claude en Orca:\n${tabs.map((t) => `• ${t.title}`).join('\n')}\nPulsa para verlas`;
  return `<button class="gh-agent-btn" type="button" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">🤖${tabs.length > 1 ? `<span>${tabs.length}</span>` : ''}</button>`;
}

function paintBadges() {
  for (const slot of document.querySelectorAll('.gh-card[data-key] .gh-agent-slot')) {
    const html = agentBadge(slot.closest('.gh-card').dataset.key);
    if (slot.innerHTML !== html) slot.innerHTML = html;
  }
}

export async function pollAgents() {
  if (polling || !githubData || document.hidden) return;
  polling = true;
  try {
    const next = new Map();
    await Promise.all(githubData.map(async (repo) => {
      const byNumber = new Map();
      for (const { key } of GH_COLUMNS) {
        for (const item of repo[key]?.items || []) {
          byNumber.set(item.number, {
            number: item.number,
            branch: item.kind === 'pr' ? item.head : null,
            issues: (item.linkedIssues || []).map((i) => i.number).filter(Boolean),
          });
        }
      }
      if (!byNumber.size) return;
      const found = await postRepoAction(repo.repoLabel, 'tabs-batch', { items: [...byNumber.values()] });
      if (found.ok === false) throw new Error(found.error); // Orca cerrado: se deja lo de antes
      for (const [number, tabs] of Object.entries(found)) next.set(itemKey(repo.repoLabel, { number }), tabs);
    }));
    agentTabs.clear();
    for (const [k, v] of next) agentTabs.set(k, v);
    paintBadges();
  } catch {
    // sin Orca o sin servidor: se reintenta en la siguiente vuelta
  } finally {
    polling = false;
  }
}

// Clic en el 🤖: una pestaña -> salta a ella; varias -> false (quien llama abre la ventana)
export async function openAgent(key) {
  const tabs = agentTabs.get(key) || [];
  if (tabs.length !== 1) return false;
  const result = await postRepoAction(repoLabelOfKey(key), 'tab-focus', { handle: tabs[0].handle })
    .catch((err) => ({ ok: false, error: err.message }));
  if (result.ok === false) {
    showToast('No se pudo abrir la pestaña', result.error);
    pollAgents(); // quiza se cerro: se vuelve a mirar
  }
  return true;
}
