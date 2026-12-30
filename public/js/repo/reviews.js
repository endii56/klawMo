// Pestaña Repo: boton "🔍 Revisar" y reviews en curso (borde animado y franja con la fase).

import { JSON_HEADERS, postRepoAction } from '../core/api.js';
import { escapeHtml } from '../core/format.js';
import { showToast } from '../core/ui.js';
import { renderGithub } from './board.js';
import { chat, stopChat, syncChat } from './chat.js';
import { itemKey, repoLabelOfKey } from './constants.js';
import { githubData, githubItems } from './data.js';
import { DEMOS } from './demo.js';
import { modalKey, openModal } from './modal.js';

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
export let pushActivity = new Map();       // "repo#pr" -> { startedAt, title }: un agente haciendo git push a su rama
const pendingStarts = new Map();    // "repo#pr" -> { phase: 'starting', startedAt } (recien pulsado)
let reviewSignature = '';

function myReviewSince(key, item, since) {
  const me = (githubData || []).find((r) => r.repoLabel === repoLabelOfKey(key))?.me;
  return !!me && (item.timeline || []).some((e) => e.type === 'review' && e.author === me && Date.parse(e.at) > since);
}

// Review de verdad en curso con su sesion (no una pestaña fijada): bloquea lanzar otra
export function realReview(key) {
  const review = reviewActivity.get(key);
  return review?.sessionId && review.kind !== 'pinned' ? review : null;
}

// Pestaña recien fijada desde el chat: sale ya en la tarjeta, sin esperar al siguiente sondeo
export function addPinned(key, entry) {
  if (realReview(key)) return;
  finishedHere.delete(key);
  reviewActivity.set(key, entry);
  reviewSignature = '';
  if (githubData) renderGithub();
}

// Review en curso de esa tarjeta, o null si no hay (o ya la has enviado)
export function activeReview(key, item) {
  const live = reviewActivity.get(key);
  if (live?.kind === 'pinned') return live; // pestaña fijada (tambien en issues): hasta que la sueltes
  if (item.kind !== 'pr') return null;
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

// Textos de la franja segun el tipo de sesion: review de la PR de un compañero (como siempre) o
// trabajo sobre MIS PRs (autorrevision, revisar comentarios, aplicar cambios), cada uno con su color
const BAND_TEXT = {
  review: { starting: '🚀 Abriendo la review en Orca…', analyzing: '🔄 Analizando la review', waiting: '✨ Review lista <span>· esperando tu OK en Orca</span>', other: '🔄 Review en curso' },
  self: { starting: '🚀 Abriendo la autorrevisión…', analyzing: '🔍 Autorrevisando', waiting: '🔍 Autorrevisión lista <span>· mírala en Orca</span>', other: '🔍 Autorrevisión en curso' },
  comments: { starting: '🚀 Abriendo la revisión de comentarios…', analyzing: '💬 Leyendo los comentarios', waiting: '💬 Comentarios explicados <span>· dile qué aplicar</span>', other: '💬 Revisando comentarios' },
  pinned: { starting: '📌 Fijando la pestaña…', analyzing: '🤖 Agente trabajando', waiting: '📌 Agente esperando <span>· te toca</span>', other: '📌 Agente fijado' },
  apply: { starting: '🚀 Abriendo la aplicación de cambios…', analyzing: '🛠️ Aplicando cambios', waiting: '🛠️ Cambios aplicados <span>· revísalo en Orca</span>', other: '🛠️ Aplicando cambios' },
};
export const reviewKind = (review) => (Object.hasOwn(BAND_TEXT, review.kind) ? review.kind : 'review');

export function reviewBand(review) {
  const kind = reviewKind(review);
  const t = BAND_TEXT[kind];
  const text = review.phase === 'analyzing'
    ? `${t.analyzing} <span class="rv-since" data-started="${review.startedAt}">· ${sinceText(review.startedAt)}</span>`
    : t[review.phase] || t.other;
  // ✓: darla por terminada (solo si ya hay sesion; recien pulsada aun no hay nada que terminar)
  const done = !review.sessionId ? ''
    : kind === 'pinned' ? '<button class="gh-review-done" type="button" title="Soltar: la pestaña deja de estar fijada en esta PR (sigue abierta en Orca)" aria-label="Soltar">✕</button>'
    : '<button class="gh-review-done" type="button" title="Dar por terminada: deja de salir aquí (la pestaña de Orca sigue abierta)" aria-label="Dar por terminada">✓</button>';
  return `<div class="gh-review-band ${review.phase} k-${kind}"${review.title ? ` title="${escapeHtml(review.title)}"` : ''}><span class="rv-text">${text}</span>${done}</div>`;
}

// Trazo que recorre el borde. Cada fase tiene su velocidad; el retraso negativo segun el reloj
// hace que todas las tarjetas (y una misma tras repintarse) vayan en la misma posicion, sin saltos.
const RING_PERIOD_S = { starting: 1.4, analyzing: 2.8 };

// Destellos de "review lista": cada uno con su ritmo y su arranque, en un punto al azar del
// borde (stroke-dashoffset sobre un perimetro de 100). Al acabar cada ciclo se recolocan.
const SPARKS = [{ period: 2.6, delay: 0 }, { period: 3.4, delay: 1.1 }, { period: 4.1, delay: 2.3 }];
const randomSpot = () => -(Math.random() * 100).toFixed(1);

function readyRing(kind) {
  const sparks = SPARKS.map(({ period, delay }) =>
    `<rect class="spark" pathLength="100" style="--spark-period: ${period}s; animation-delay: ${delay}s; stroke-dashoffset: ${randomSpot()}" />`).join('');
  return `<svg class="gh-review-ring ready k-${kind}" aria-hidden="true"><rect class="track" />${sparks}</svg>`;
}

document.addEventListener('animationiteration', (e) => {
  if (e.target.classList?.contains('spark')) e.target.style.strokeDashoffset = randomSpot();
});

// ---- git push en marcha: cualquier agente subiendo a la rama de la PR (review o no) ----
export function pushBand(push) {
  const title = push.title ? ` title="${escapeHtml(push.title)}"` : '';
  return `<div class="gh-review-band pushing k-push"${title}><span class="rv-text"><span class="push-arrow" aria-hidden="true">⬆</span> Subiendo cambios a la PR <span class="rv-since" data-started="${push.startedAt}">· ${sinceText(push.startedAt)}</span></span></div>`;
}

export function pushRing() {
  const period = 1.4;
  const delay = -((Date.now() / 1000) % period);
  return `<svg class="gh-review-ring k-push" aria-hidden="true" style="--ring-period: ${period}s"><rect class="track" /><rect class="run" pathLength="100" style="animation-delay: ${delay.toFixed(3)}s" /></svg>`;
}

// rama -> tarjeta: la PR abierta de esa rama en ese repo (en cualquier columna)
function pushesByKey(list) {
  const out = new Map();
  for (const p of list) {
    const repo = (githubData || []).find((r) => r.repoLabel === p.repoLabel);
    if (!repo) continue;
    const items = [repo.reviewRequested, repo.myPrs, repo.reviewed, repo.assigned].flatMap((c) => c?.items || []);
    const pr = items.find((i) => i.kind === 'pr' && i.head === p.branch);
    if (pr) out.set(itemKey(repo.repoLabel, pr), p);
  }
  // y la tarjeta cuya review o pestaña fijada es esa misma sesion (aunque la rama no cuadre o sea una issue)
  for (const p of list) {
    for (const [key, r] of reviewActivity) if (r.sessionId && r.sessionId === p.sessionId && !out.has(key)) out.set(key, p);
  }
  return out;
}

export function reviewRing(review) {
  if (review.phase === 'waiting') return readyRing(reviewKind(review));
  const period = RING_PERIOD_S[review.phase] || 3;
  const delay = -((Date.now() / 1000) % period);
  return `<svg class="gh-review-ring k-${reviewKind(review)}" aria-hidden="true" style="--ring-period: ${period}s"><rect class="track" /><rect class="run" pathLength="100" style="animation-delay: ${delay.toFixed(3)}s" /></svg>`;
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
  if (realReview(key)) {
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
      ? 'Se ha abierto la sesión en Orca con tu prompt de resolve-task-no-pr: parará antes de subir y crear la PR.'
      : 'Se ha abierto la sesión en Orca con tu prompt de resolve-task.');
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
  comments: ['Revisión de comentarios', 'Claude te explicará cada comentario. Dile qué aplicar.'],
  apply: ['Aplicar cambios', 'Claude aplicará los comentarios y los subirá a la PR.'],
};

// mode: review / self (por defecto, segun la columna), comments o apply (ventana de la PR)
export async function startReview(key, btn, mode = selfReviewKeys.has(key) ? 'self' : 'review') {
  const item = githubItems.get(key);
  if (!item || realReview(key)) return;
  btn.disabled = true;
  pendingStarts.set(key, { phase: 'starting', startedAt: Date.now(), kind: mode });
  renderGithub();
  const [what, detail] = LAUNCH_TEXT[mode];
  try {
    const result = await postRepoAction(repoLabelOfKey(key), 'review', { pr: item.number, mode, branch: item.head });
    if (result.ok === false) throw new Error(result.error || 'error desconocido');
    // los botones de mis PRs se abren en el worktree de la rama si lo hay, si no en la carpeta principal
    const where = result.inWorktree === true ? ' Está en el espacio del worktree de la rama.'
      : result.inWorktree === false ? ` No tienes worktree de la rama: está en la carpeta principal${mode === 'self' ? '' : ' y Claude te preguntará antes de tocar código'}.` : '';
    showToast(`${what} de #${item.number} lanzada`, detail + where);
  } catch (err) {
    pendingStarts.delete(key);
    renderGithub();
    btn.disabled = false;
    showToast(`No se pudo lanzar: ${what.toLowerCase()}`, err.message);
  }
}

// ✓ Terminar: la review (de cualquier tipo) deja de contar como en curso en klawMo, aunque su
// sesion siga abierta en Orca. Si en esa sesion vuelves a lanzar el prompt, vuelve a salir.
// Terminadas aqui: "repo#pr" -> startedAt. Un sondeo que ya iba de camino al pulsar ✓ aun la
// traeria; asi no reaparece (el servidor ya la filtra en los siguientes)
const finishedHere = new Map();

function hideReview(key) {
  reviewActivity.delete(key);
  pendingStarts.delete(key);
  reviewSignature = '';
  if (githubData) renderGithub();
  // el chat de esa review se cierra (syncChat no lo haria: solo cambia de chat al cambiar de PR)
  if (chat && chat.key === key && (!chat.tab || chat.pinned)) stopChat();
  if (modalKey === key) openModal(key, { refresh: true });
}

export async function finishReview(key, btn) {
  const review = reviewActivity.get(key);
  if (!review) return;
  if (btn) btn.disabled = true;
  // se quita al momento; si el servidor falla, vuelve
  finishedHere.set(key, review.startedAt);
  hideReview(key);
  try {
    // pestaña fijada: se suelta; review: se da por terminada
    const res = review.kind === 'pinned'
      ? await fetch(`/api/repo/${encodeURIComponent(review.repoLabel)}/unpin`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ pr: review.pr }) })
      : await fetch(`/api/repo/${encodeURIComponent(review.repoLabel)}/review/${review.pr}/done`, { method: 'POST', headers: JSON_HEADERS, body: '{}' });
    const data = await res.json().catch(() => ({}));
    // 404: ya no estaba en curso (se cerro sola): tambien vale como terminada
    if (!res.ok && res.status !== 404) throw new Error(data.error || String(res.status));
    if (btn) btn.disabled = false; // el ✓ del chat se reutiliza en la siguiente review
  } catch (err) {
    if (btn) btn.disabled = false;
    finishedHere.delete(key);
    if (!reviewActivity.has(key)) reviewActivity.set(key, review);
    reviewSignature = '';
    if (githubData) renderGithub();
    if (modalKey === key) { syncChat(); openModal(key, { refresh: true }); }
    showToast(review.kind === 'pinned' ? 'No se pudo soltar la pestaña' : 'No se pudo dar por terminada', err.message);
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
  reviewActivity = new Map(list.map((r) => [`${r.repoLabel}#${r.pr}`, r])
    .filter(([key, r]) => !(finishedHere.get(key) >= r.startedAt)));
  // las que el servidor ya no manda no hace falta seguir filtrandolas aqui
  for (const key of finishedHere.keys()) if (!list.some((r) => `${r.repoLabel}#${r.pr}` === key)) finishedHere.delete(key);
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
  // git push en marcha (lo calcula el servidor junto con las reviews: se pide justo despues)
  try {
    const res = await fetch('/api/pushes');
    if (res.ok) pushActivity = pushesByKey(await res.json());
  } catch { /* sin pushes esta vez */ }
  // los recien pulsados se olvidan cuando aparece su sesion o si nunca llega a aparecer
  for (const [key, p] of pendingStarts) {
    const live = reviewActivity.get(key);
    if ((live && live.startedAt >= p.startedAt - 60e3) || Date.now() - p.startedAt > STARTING_TIMEOUT_MS) pendingStarts.delete(key);
  }
  // solo se repinta si cambia algo de verdad (review nueva, fase, terminada): repintar cada 5 s
  // reiniciaba la animacion del borde y daba tirones
  if (modalKey) syncChat();
  const signature = JSON.stringify([...reviewActivity].map(([k, r]) => [k, r.phase, r.startedAt, r.kind])) + JSON.stringify([...pushActivity].map(([k, p]) => [k, p.startedAt])) + [...pendingStarts.keys()].join();
  if (signature !== reviewSignature) {
    reviewSignature = signature;
    if (githubData) renderGithub();
  }
}
