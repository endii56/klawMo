// Pestaña Repo: boton "🔍 Revisar" y reviews en curso (borde animado y franja con la fase).

import { postRepoAction } from '../core/api.js';
import { escapeHtml } from '../core/format.js';
import { showToast } from '../core/ui.js';
import { renderGithub } from './board.js';
import { chatReviewFor, syncChat } from './chat.js';
import { itemKey, repoLabelOfKey } from './constants.js';
import { githubData, githubItems } from './data.js';
import { DEMOS } from './demo.js';
import { modalKey } from './modal.js';

// ---- Reviews: boton "🔍 Revisar" y reviews en curso ----
// El boton abre en Orca una pestaña con Claude y "/review <PR>" en el repo (la skill no envia
// nada sin tu OK). Mientras dura, la tarjeta lleva el borde girando y una franja con la fase:
//   starting  -> recien pulsado, aun no se ve la sesion
//   analyzing -> el motor de review esta trabajando
//   waiting   -> el analisis acabo: la propuesta te espera en la sesion para aprobarla
// Deja de girar en cuanto GitHub tiene una review tuya posterior al /review (la enviaste), o
// si la sesion se abandona. Detecta tambien las que lances a mano en WSL (no las del vigilante).

export const REVIEW_POLL_MS = 5000;
const STARTING_TIMEOUT_MS = 3 * 60 * 1000;
export const reviewableKeys = new Set();   // tarjetas con boton: "Me piden review" y re-reviews
export const selfReviewKeys = new Set();   // mis PRs: solo la lupa, con el prompt de "self-review"
export const resolvableKeys = new Set();   // issues asignadas (no use cases) sin worktree: ▶ /resolve-task
export let reviewActivity = new Map();     // "repo#pr" -> { phase, startedAt, ... } (del servidor)
const pendingStarts = new Map();    // "repo#pr" -> { phase: 'starting', startedAt } (recien pulsado)
let reviewSignature = '';

function myReviewSince(key, item, since) {
  const me = (githubData || []).find((r) => r.repoLabel === repoLabelOfKey(key))?.me;
  return !!me && (item.timeline || []).some((e) => e.type === 'review' && e.author === me && Date.parse(e.at) > since);
}

// Review en curso de esa tarjeta, o null si no hay (o ya la has enviado)
export function activeReview(key, item) {
  if (item.kind !== 'pr') return null;
  const live = reviewActivity.get(key);
  const pending = pendingStarts.get(key);
  // lo del servidor manda en cuanto aparece la sesion lanzada despues de pulsar
  const review = live && (!pending || live.startedAt >= pending.startedAt - 60e3) ? live : pending || live;
  if (!review) return null;
  return myReviewSince(key, item, review.startedAt) ? null : review;
}

const sinceText = (startedAt) => {
  const mins = Math.max(0, Math.round((Date.now() - startedAt) / 60000));
  return mins ? `hace ${mins} min` : 'ahora mismo';
};

export function reviewBand(review) {
  const text = {
    starting: '🚀 Abriendo la review en Orca…',
    analyzing: `🔄 Analizando la review <span class="rv-since" data-started="${review.startedAt}">· ${sinceText(review.startedAt)}</span>`,
    waiting: '✨ Review lista <span>· esperando tu OK en Orca</span>',
  }[review.phase] || '🔄 Review en curso';
  return `<div class="gh-review-band ${review.phase}"${review.title ? ` title="${escapeHtml(review.title)}"` : ''}>${text}</div>`;
}

// Trazo que recorre el borde. Cada fase tiene su velocidad; el retraso negativo segun el reloj
// hace que todas las tarjetas (y una misma tras repintarse) vayan en la misma posicion, sin saltos.
const RING_PERIOD_S = { starting: 1.4, analyzing: 2.8 };

// Destellos de "review lista": cada uno con su ritmo y su arranque, en un punto al azar del
// borde (stroke-dashoffset sobre un perimetro de 100). Al acabar cada ciclo se recolocan.
const SPARKS = [{ period: 2.6, delay: 0 }, { period: 3.4, delay: 1.1 }, { period: 4.1, delay: 2.3 }];
const randomSpot = () => -(Math.random() * 100).toFixed(1);

function readyRing() {
  const sparks = SPARKS.map(({ period, delay }) =>
    `<rect class="spark" pathLength="100" style="--spark-period: ${period}s; animation-delay: ${delay}s; stroke-dashoffset: ${randomSpot()}" />`).join('');
  return `<svg class="gh-review-ring ready" aria-hidden="true"><rect class="track" />${sparks}</svg>`;
}

document.addEventListener('animationiteration', (e) => {
  if (e.target.classList?.contains('spark')) e.target.style.strokeDashoffset = randomSpot();
});

export function reviewRing(review) {
  if (review.phase === 'waiting') return readyRing();
  const period = RING_PERIOD_S[review.phase] || 3;
  const delay = -((Date.now() / 1000) % period);
  return `<svg class="gh-review-ring" aria-hidden="true" style="--ring-period: ${period}s"><rect class="track" /><rect class="run" pathLength="100" style="animation-delay: ${delay.toFixed(3)}s" /></svg>`;
}

// El "hace X min" se actualiza en el sitio, sin repintar las tarjetas (repintar reiniciaba la animacion)
setInterval(() => {
  for (const el of document.querySelectorAll('.rv-since[data-started]')) el.textContent = `· ${sinceText(Number(el.dataset.started))}`;
}, 30 * 1000);

export function reviewButton(key) {
  const self = selfReviewKeys.has(key);
  const cls = `gh-review-btn${self ? ' self' : ''}`;
  const text = self ? '🔍' : '🔍 Revisar';
  const aria = self ? ' aria-label="Autorrevisión"' : '';
  // ya hay una sesion de review abierta (aunque la review este enviada): se habla con ella desde
  // la ventana de la PR, no se abre otra
  if (chatReviewFor(key)) {
    return `<button class="${cls}" type="button" disabled${aria} title="Ya tiene una sesión de review abierta: ábrela para hablar con Claude">${text}</button>`;
  }
  const title = self
    ? 'Autorrevisión: abre en Orca una sesión con tu prompt de self-review (config.json)'
    : 'Abre en Orca una sesión con /review: no se envía nada sin tu OK';
  return `<button class="${cls}" type="button"${aria} title="${title}">${text}</button>`;
}

// ▶ de una issue asignada que aun no tiene worktree: abre Claude en Orca con "resolve-task"
export function resolveButton() {
  return '<button class="gh-review-btn gh-resolve-btn" type="button" data-mode="resolve" title="Empezar la issue: abre en Orca una sesión con tu prompt de resolve-task (config.json)">▶ Resolver</button>'
    + '<button class="gh-review-btn gh-resolve-btn" type="button" data-mode="resolveNoPr" title="Resolver sin PR: implementa y verifica, pero para antes del push y de crear la PR (resolve-task-no-pr en config.json)">▶ Sin PR</button>';
}

const resolving = new Set(); // evita lanzar dos veces la misma mientras llega la respuesta
export async function startResolve(key, btn) {
  const item = githubItems.get(key);
  if (!item || resolving.has(key)) return;
  resolving.add(key);
  const siblings = [...btn.parentElement.querySelectorAll('.gh-resolve-btn')];
  for (const b of siblings) b.disabled = true;
  try {
    const mode = btn.dataset.mode === 'resolveNoPr' ? 'resolveNoPr' : 'resolve';
    const result = await postRepoAction(repoLabelOfKey(key), 'review', { pr: item.number, mode });
    if (result.ok === false) throw new Error(result.error || 'error desconocido');
    showToast(`#${item.number} en marcha`, mode === 'resolveNoPr'
      ? 'Se ha abierto la sesión en Orca con /resolve-task: parará antes de subir y crear la PR.'
      : 'Se ha abierto la sesión en Orca con /resolve-task.');
    // ya no hacen falta los botones (el worktree aparecera con la proxima carga)
    resolvableKeys.delete(key);
    for (const b of btn.parentElement.querySelectorAll('.gh-resolve-btn')) b.remove();
  } catch (err) {
    for (const b of siblings) b.disabled = false;
    showToast(`No se pudo empezar #${item.number}`, err.message);
  } finally {
    resolving.delete(key);
  }
}

// Lo que dice el aviso al lanzar cada modo (los prompts salen de config.json)
const LAUNCH_TEXT = {
  review: ['Review', 'Se ha abierto la sesión en Orca con /review.'],
  self: ['Autorrevisión', 'Se ha abierto la sesión en Orca con tu prompt de self-review.'],
  comments: ['Revisión de comentarios', 'Claude te explicará cada comentario en el worktree de la rama. Dile qué aplicar.'],
  apply: ['Aplicar cambios', 'Claude aplicará los comentarios en el worktree de la rama y los subirá a la PR.'],
};

// mode: review / self (por defecto, segun la columna), comments o apply (ventana de la PR)
export async function startReview(key, btn, mode = selfReviewKeys.has(key) ? 'self' : 'review') {
  const item = githubItems.get(key);
  if (!item || chatReviewFor(key)) return;
  btn.disabled = true;
  pendingStarts.set(key, { phase: 'starting', startedAt: Date.now() });
  renderGithub();
  const [what, detail] = LAUNCH_TEXT[mode];
  try {
    const result = await postRepoAction(repoLabelOfKey(key), 'review', { pr: item.number, mode, branch: item.head });
    if (result.ok === false) throw new Error(result.error || 'error desconocido');
    showToast(`${what} de #${item.number} lanzada`, detail);
  } catch (err) {
    pendingStarts.delete(key);
    renderGithub();
    btn.disabled = false;
    showToast(`No se pudo lanzar: ${what.toLowerCase()}`, err.message);
  }
}

export async function pollReviews() {
  let list;
  try {
    const res = await fetch('/api/reviews');
    if (!res.ok) return;
    list = await res.json();
  } catch {
    return;
  }
  reviewActivity = new Map(list.map((r) => [`${r.repoLabel}#${r.pr}`, r]));
  // ?demo=reviewing: simula una review analizando y otra esperando tu OK (solo en este navegador)
  if (DEMOS.has('reviewing') && githubData) {
    const repo = githubData[0];
    const prs = repo ? repo.reviewRequested.items.filter((i) => i.kind === 'pr') : [];
    const fake = (item, phase, minsAgo) => reviewActivity.set(itemKey(repo.repoLabel, item), {
      repoLabel: repo.repoLabel, pr: item.number, phase, startedAt: Date.now() - minsAgo * 60e3, title: 'demo',
    });
    if (prs[0]) fake(prs[0], 'analyzing', 4);
    if (prs[1]) fake(prs[1], 'waiting', 12);
  }
  // los recien pulsados se olvidan cuando aparece su sesion o si nunca llega a aparecer
  for (const [key, p] of pendingStarts) {
    const live = reviewActivity.get(key);
    if ((live && live.startedAt >= p.startedAt - 60e3) || Date.now() - p.startedAt > STARTING_TIMEOUT_MS) pendingStarts.delete(key);
  }
  // solo se repinta si cambia algo de verdad (review nueva, fase, terminada): repintar cada 5 s
  // reiniciaba la animacion del borde y daba tirones
  if (modalKey) syncChat();
  const signature = JSON.stringify([...reviewActivity].map(([k, r]) => [k, r.phase, r.startedAt])) + [...pendingStarts.keys()].join();
  if (signature !== reviewSignature) {
    reviewSignature = signature;
    if (githubData) renderGithub();
  }
}
