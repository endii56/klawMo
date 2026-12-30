// Pestaña Repo: HTML de una tarjeta (tipo, numero, ↻, franjas de bloqueada/cerrada, pastillas, Revisar).

import { escapeHtml, formatAbsolute, formatAgo } from '../core/format.js';
import { MY_REVIEW, REVIEW_STATES, repoLabelOfKey } from './constants.js';
import { githubData } from './data.js';
import { pinButtons, pins } from './pins.js';
import { activeReview, pushActivity, pushBand, pushRing, resolvableKeys, resolveButton, reviewBand, reviewButton, reviewRing, reviewableKeys } from './reviews.js';
import { agentBadge } from './agents.js';
import { unseen } from './seen.js';
import { stackPills } from './stacks.js';

// ---- Tarjetas y columnas ----

// Punto del CI en mis PRs, tras el numero: los checks del ultimo commit (los mismos que la ventana
// de la PR). Se refresca con la carga completa de GitHub (como mucho cada 5 min si no cambia nada mas)
const CI_DOT = {
  pending: ['pending', 'CI en marcha'],
  failure: ['failure', 'El CI ha fallado'],
  success: ['success', 'El CI ha pasado'],
  none: ['none', 'Sin CI en el último commit'],
};
function ciDot(key, item) {
  if (item.kind !== 'pr' || !item.commits) return '';
  const me = (githubData || []).find((r) => r.repoLabel === repoLabelOfKey(key))?.me;
  if (!me || item.author !== me) return '';
  const [cls, text] = CI_DOT[item.commits.at(-1)?.checks] || CI_DOT.none;
  return `<span class="gh-ci ${cls}" title="${text}" aria-label="${text}"></span>`;
}

export function reviewPill(item) {
  const st = REVIEW_STATES[item.review?.state];
  if (!st) return '';
  const label = item.review.state === 'commented' && item.review.approvals
    ? `${item.review.approvals} aprobación${item.review.approvals > 1 ? 'es' : ''}`
    : st.label;
  return `<span class="gh-pill ${st.cls}">${label}</span>`;
}

// En la tarjeta solo lo que hace falta para decidir si abrirla. El color de fondo ya dice si
// esta aprobada (verde), solo comentada (amarillo) o con cambios pedidos (rojo).
// En la tarjeta, "cambios pedidos" solo sale si los has pedido tu (junto al "Tú ✗");
// si los ha pedido otra persona la tarjeta sigue roja, pero sin la etiqueta. Los checks no van
// en la tarjeta: estan en la ventana de la PR.
const MY_REVIEW_COLOR = { APPROVED: 'green', CHANGES_REQUESTED: 'red', COMMENTED: 'amber' };

// Veredicto del bot que revisa en la CI ("github.reviewBots"), aparte de las reviews de personas.
// En gris si es de un commit anterior al ultimo: el bot todavia no ha visto lo nuevo
const BOT_REVIEW = {
  APPROVED: ['🤖 ✓', 'green', 'aprobó'],
  CHANGES_REQUESTED: ['🤖 ✗', 'red', 'pidió cambios'],
  COMMENTED: ['🤖 💬', 'amber', 'comentó'],
};
export function botReviewPill(item) {
  const bot = item.botReview;
  const look = bot && BOT_REVIEW[bot.state];
  if (!look) return '';
  const [text, cls, verb] = look;
  const title = `Review automática de ${bot.author}: ${verb}${bot.stale ? ' · en un commit anterior al último' : ''}`;
  return `<span class="gh-pill ${bot.stale ? 'gray' : cls}${bot.stale ? ' stale' : ''}" title="${escapeHtml(title)}">${text}</span>`;
}

// Etiqueta de riesgo ("github.riskLabelPrefix"): low verde, medium amarillo, high rojo
const RISK_COLOR = { low: 'green', medium: 'amber', high: 'red' };
export function riskPill(item) {
  if (!item.risk) return '';
  const level = item.risk.toLowerCase();
  return `<span class="gh-pill risk ${RISK_COLOR[level] || 'gray'}" title="Riesgo del cambio: ${escapeHtml(item.risk)}">⚠ ${escapeHtml(item.risk)}</span>`;
}

function cardPills(key, item) {
  const pills = [];
  if (item.kind === 'pr') {
    if (item.isDraft) pills.push('<span class="gh-pill draft" title="PR en borrador: todavía no está lista para revisar">✏️ borrador</span>');
    const iRequestedChanges = item.myReview === 'CHANGES_REQUESTED';
    if (item.review?.state !== 'changes' || iRequestedChanges) pills.push(reviewPill(item));
    // tu ultima review, con su color: aprobada verde, cambios pedidos rojo, comentada amarilla
    if (item.myReview && MY_REVIEW[item.myReview]) pills.push(`<span class="gh-pill ${MY_REVIEW_COLOR[item.myReview] || 'gray'}" title="Tu última review">${MY_REVIEW[item.myReview]}</span>`);
    pills.push(botReviewPill(item));
    pills.push(stackPills(key, item));
  }
  pills.push(riskPill(item));
  if (item.subIssues) {
    const { completed, total } = item.subIssues;
    pills.push(`<span class="gh-pill ${completed === total ? 'green' : 'gray'}" title="Sub-issues completadas">🧩 ${completed}/${total}</span>`);
  }
  if (item.activity.count) pills.push(`<span title="Comentarios y reviews">💬 ${item.activity.count}</span>`);
  const openThreads = (item.threads || []).filter((t) => !t.resolved).length;
  if (openThreads) pills.push(`<span class="gh-pill amber" title="Hilos de comentarios en el código sin resolver">🧵 ${openThreads}</span>`);
  return pills.join('');
}

// Etiqueta de tipo: PR (azul) o el tipo de issue de GitHub (Issue Types): Task en amarillo,
// Use Case en morado, Concern en naranja; cualquier otro tipo sale en gris con su nombre, y una
// issue sin tipo como "ISSUE".
export function kindTag(item) {
  if (item.kind === 'pr') return '<span class="gh-kind kind-pr">PR</span>';
  const name = item.issueType || 'Issue';
  const slug = name.toLowerCase().replace(/[^a-z]/g, '');
  return `<span class="gh-kind kind-${slug}" title="Tipo de issue: ${escapeHtml(name)}">${escapeHtml(name.toUpperCase())}</span>`;
}

// Franja de "te toca": re-review (ya la revisaste y te han vuelto a pedir review). Es un
// estado de la tarjeta, no un aviso: sin rojo, sin contador, sin animacion.
const MY_LAST_REVIEW = { CHANGES_REQUESTED: 'pediste cambios', APPROVED: 'la aprobaste', COMMENTED: 'comentaste' };
function turnIcon(item) {
  if (!item.reReview) return '';
  const why = MY_LAST_REVIEW[item.myReview];
  return `<span class="gh-turn" title="Te toca revisarla de nuevo${why ? ` · ${why}` : ''}" aria-label="Te toca revisarla de nuevo">↻</span>`;
}

// Al reves: pidieron cambios y ya se ha vuelto a pedir review a quien los pidio (la pelota esta en
// su tejado). Solo si no hay ya el ↻ de "te toca" en la misma tarjeta.
function rerequestedIcon(item) {
  const who = item.review?.rerequested || [];
  if (item.reReview || who.length === 0) return '';
  const title = `Review pedida de nuevo a ${who.join(', ')} tras pedir cambios`;
  return `<span class="gh-turn gh-rerequested" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">↻</span>`;
}

// Franja de "bloqueada": la PR cierra alguna issue cuyo Status en el tablero de Projects es
// "Blocked" o que esta "bloqueada por" otra issue abierta (dependencias de GitHub), o cuyo padre
// (p. ej. el use case de la task) lo esta. En una issue, si otra issue abierta la bloquea. Va
// arriba del todo (por encima de "te toca"): es lo primero que hay que saber.
// Devuelve [{ issue: la que esta bloqueada, via: la issue de la PR si el bloqueo viene del padre }]
function blockedIssues(item) {
  if (item.kind === 'issue') return item.blockedBy?.length ? [{ issue: { ...item, type: item.issueType, blockedStatus: null }, via: null }] : [];
  if (item.kind !== 'pr') return [];
  const out = [];
  for (const linked of item.linkedIssues || []) {
    if (linked.blocked) out.push({ issue: linked, via: null });
    else if (linked.parent?.blocked) out.push({ issue: linked.parent, via: linked });
  }
  return out;
}

// Por que esta bloqueada: su Status en el tablero, las issues que la bloquean, o las dos cosas
// ("blockedStatus" no viene en cargas guardadas antes de que existiera: entonces es el Status)
function blockedReason(issue) {
  const why = [];
  const status = issue.blockedStatus ?? (issue.blockedBy?.length ? null : issue.status || 'Blocked');
  if (status) why.push(`está en ${status}`);
  if (issue.blockedBy?.length) why.push(`está bloqueada por ${issue.blockedBy.map((b) => `#${b.number} ${b.title}`).join(', ')}`);
  return why.join(' y ');
}

function blockedBand(item) {
  const blocked = blockedIssues(item);
  if (blocked.length === 0) return '';
  // en una issue se dice quien la bloquea; en una PR, que issue (suya o del padre) esta bloqueada
  const list = item.kind === 'issue'
    ? `por ${item.blockedBy.map((b) => `#${b.number}`).join(', ')}`
    : blocked.map(({ issue }) => `#${issue.number}`).join(', ');
  const title = blocked.map(({ issue, via }) => `#${issue.number} ${issue.title} (${issue.type || 'issue'}) ${blockedReason(issue)}`
    + (via ? ` — es el padre de #${via.number}, que cierra esta PR` : '')).join('\n');
  return `<div class="gh-blocked-band" title="${escapeHtml(title)}">⛔ Bloqueada <span>· ${escapeHtml(list)}</span></div>`;
}

// Franja de "cerrada": la issue que cierra la PR, o su padre, ya esta cerrada (la PR
// probablemente sobra). Neutra, sin rojo: no es un problema. Ademas la tarjeta baja sola al
// final de su columna (ver PIN_RANK), sin parecer "mandada al final" por ti.
// Devuelve [{ issue: la que esta cerrada, via: la issue de la PR si es su padre }]
export function closedIssues(item) {
  if (item.kind !== 'pr') return [];
  const out = [];
  for (const linked of item.linkedIssues || []) {
    if (linked.state === 'CLOSED') out.push({ issue: linked, via: null });
    else if (linked.parent?.state === 'CLOSED') out.push({ issue: linked.parent, via: linked });
  }
  return out;
}

// "Use case cerrado", "Task cerrada"... con el genero de cada tipo
const FEMININE_TYPES = new Set(['task', 'issue']);
function closedLabel(type) {
  const name = (type || 'issue').toLowerCase();
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} cerrad${FEMININE_TYPES.has(name) ? 'a' : 'o'}`;
}

function closedBand(item) {
  const closed = closedIssues(item);
  if (closed.length === 0) return '';
  const text = closed.map(({ issue }) => `${closedLabel(issue.type)} <span>· #${issue.number}</span>`).join(', ');
  const title = closed.map(({ issue, via }) => `#${issue.number} ${issue.title} (${issue.type || 'issue'}) está cerrada`
    + (via ? ` — es el padre de #${via.number}, que cierra esta PR` : '')).join('\n') + '\nPor eso la PR va al final de la columna.';
  return `<div class="gh-closed-band" title="${escapeHtml(title)}">🔒 ${text}</div>`;
}

export function renderCard(key, item) {
  const news = unseen.get(key) || [];
  const n = news.length;
  const newsTitle = news.map((e) => `• ${e.text}`).join('\n');
  const color = item.kind === 'pr' && REVIEW_STATES[item.review?.state] ? ` rv-${item.review.state}` : '';
  const pin = pins.get(key) === 'top' ? ' pinned' : pins.get(key) === 'bottom' ? ' sunk' : '';
  const review = activeReview(key, item);
  // un agente haciendo git push a la rama: manda sobre el borde de la review mientras dura
  const push = pushActivity.get(key) || null;
  const reviewCls = review ? ` reviewing ${review.phase}` : push ? ' reviewing pushing' : '';
  return `
    <div class="gh-card${color}${pin}${blockedIssues(item).length ? ' blocked' : ''}${reviewCls}" data-key="${escapeHtml(key)}" role="button" tabindex="0" aria-haspopup="dialog">
      ${n ? `<span class="gh-notif" title="${escapeHtml(newsTitle)}">${n > 9 ? '9+' : n}</span>` : ''}
      ${push ? pushRing() : review ? reviewRing(review) : ''}
      ${blockedBand(item)}
      ${closedBand(item)}
      ${push ? pushBand(push) : ''}
      ${review ? reviewBand(review) : ''}
      <div class="gh-card-top">
        ${kindTag(item)}
        <span class="gh-num">#${item.number}</span>${ciDot(key, item)}
        ${turnIcon(item)}${rerequestedIcon(item)}
        <span class="gh-agent-slot">${agentBadge(key)}</span>
        <span class="gh-top-spacer"></span>
        ${pinButtons(key)}
        <a class="gh-open" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" title="Abrir en GitHub">↗</a>
        <span class="gh-ago" title="Última actualización: ${escapeHtml(formatAbsolute(Date.parse(item.updatedAt)))}">${formatAgo(Date.parse(item.updatedAt))}</span>
      </div>
      <div class="gh-card-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
      <div class="gh-card-foot"><span>${escapeHtml(item.author)}</span>${cardPills(key, item)}${reviewableKeys.has(key) && !review ? reviewButton(key) : ''}${resolvableKeys.has(key) ? resolveButton() : ''}</div>
    </div>`;
}
