// Ventana de la PR: datos (autor, rama, issues, review, checks...), descripcion y recuadro de novedades.

import { escapeHtml, formatAbsolute, formatAgo } from '../core/format.js';
import { stackTree } from './stacks.js';
import { botReviewPill, kindTag, reviewPill, riskPill } from './cards.js';
import { isBotAuthor, REVIEW_DECISIONS } from './constants.js';
import { isNewEvent } from './conversation.js';
import { textHash } from './seen.js';

// ---- Ventana con el detalle ----

// bodyHTML ya viene sanitizado por GitHub; aun asi se quita cualquier cosa ejecutable antes
// de meterlo en la pagina, por si acaso.
function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  root.querySelectorAll('script, style, iframe, object, embed, form, link, meta, base').forEach((el) => el.remove());
  for (const el of root.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || ((name === 'href' || name === 'src') && /^(javascript|vbscript|data):/.test(value) && !(name === 'src' && value.startsWith('data:image/')))) {
        el.removeAttribute(attr.name);
      }
    }
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
    if (el.tagName === 'INPUT') el.setAttribute('disabled', ''); // checkboxes de listas de tareas
  }
  return root.innerHTML;
}

export const md = (html) => `<div class="md">${sanitizeHtml(html)}</div>`;

export function renderBody(item) {
  if (item.bodyHtml && item.bodyHtml.trim()) return md(item.bodyHtml);
  const text = item.body.replace(/<!--[\s\S]*?-->/g, '').trim();
  return text
    ? `<div class="md"><p style="white-space: pre-wrap">${escapeHtml(text)}</p></div>`
    : '<div class="md"><p class="ago">Sin descripción.</p></div>';
}

const blockerLinks = (list) => list
  .map((b) => `<a class="ext-link" href="${escapeHtml(b.url)}" target="_blank" rel="noopener noreferrer">#${b.number} ${escapeHtml(b.title)}</a>`)
  .join('<br>');

export function renderMeta(key, item) {
  const rows = [['Autor', escapeHtml(item.author)]];
  if (item.parent) {
    const p = item.parent;
    rows.push(['Pertenece a', `${kindTag({ kind: 'issue', issueType: p.type })} <a class="ext-link" href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">#${p.number} ${escapeHtml(p.title)}</a>${p.state === 'CLOSED' ? ' <span class="ago">(cerrado)</span>' : ''}`]);
  }
  if (item.subIssues) rows.push(['Sub-issues', `${item.subIssues.completed} de ${item.subIssues.total} completadas`]);
  // issues abiertas que la bloquean (dependencias de GitHub)
  if (item.kind === 'issue' && item.blockedBy?.length) rows.push(['Bloqueada por', blockerLinks(item.blockedBy)]);
  // solo se sabe en las abiertas desde el arbol: en el tablero estan todas abiertas
  if (item.kind === 'issue' && item.state === 'CLOSED') rows.push(['Estado', '<span class="gh-pill closed-state">🔒 cerrada</span>']);
  if (item.risk) rows.push(['Riesgo', riskPill(item)]);
  if (item.kind === 'pr') {
    rows.push(['Rama', `<code>${escapeHtml(item.head)}</code> → <code>${escapeHtml(item.base)}</code>`]);
    const stack = stackTree(key, item);
    if (stack) rows.push(['Pila', stack]);
    // issues que cierra la PR, con su Status en el tablero (resaltado si esta en Blocked) y las
    // issues abiertas que la bloquean
    if (item.linkedIssues?.length) {
      // sin "blockedStatus" (cargas guardadas de antes) el bloqueo era siempre por el Status
      const statusBlocks = (i) => (i.blockedStatus !== undefined ? !!i.blockedStatus : i.blocked);
      const statusPill = (i) => (i.state === 'CLOSED' ? '<span class="gh-pill closed-state">🔒 cerrada</span> ' : '') + (i.status
        ? `<span class="gh-pill ${statusBlocks(i) ? 'blocked-status' : 'gray'}">${statusBlocks(i) ? '⛔ ' : ''}${escapeHtml(i.status)}</span>`
        : '<span class="ago">sin status</span>')
        + (i.blockedBy?.length ? ` <span class="gh-pill blocked-status" title="${escapeHtml(i.blockedBy.map((b) => `#${b.number} ${b.title}`).join('\n'))}">⛔ bloqueada por ${i.blockedBy.map((b) => `#${b.number}`).join(', ')}</span>` : '');
      const issueLine = (i) => `${kindTag({ kind: 'issue', issueType: i.type })} <a class="ext-link" href="${escapeHtml(i.url)}" target="_blank" rel="noopener noreferrer">#${i.number} ${escapeHtml(i.title)}</a> ${statusPill(i)}`;
      rows.push([item.linkedIssues.length > 1 ? 'Issues enlazadas' : 'Issue enlazada', item.linkedIssues.map((i) => issueLine(i)
        // su padre (p. ej. el use case de la task), que tambien puede bloquear la PR
        + (i.parent ? `<div class="gh-linked-parent">↳ ${issueLine(i.parent)}</div>` : '')).join('<br>')]);
    }
    if (item.isDraft) rows.push(['Estado', '<span class="gh-pill draft">✏️ borrador</span> <span class="ago">(todavía no está lista para revisar)</span>']);
    const decision = REVIEW_DECISIONS[item.reviewDecision];
    rows.push(['Review', reviewPill(item) || (decision ? `<span class="gh-pill ${decision.cls}">${decision.label}</span>` : '<span class="ago">sin reviews</span>')]);
    if (item.reReview) {
      const mine = { CHANGES_REQUESTED: 'pediste cambios', APPROVED: 'la aprobaste', COMMENTED: 'comentaste' }[item.myReview] || 'la revisaste';
      rows.push(['Re-review', `<span class="gh-pill rereview">↻ te piden que vuelvas a revisarla</span> <span class="ago">(la última vez ${mine})</span>`]);
    }
    // veredicto del bot que revisa en la CI ("github.reviewBots")
    if (item.botReview && botReviewPill(item)) {
      const b = item.botReview;
      const ago = b.at ? formatAgo(Date.parse(b.at)) : null;
      const when = ago ? ` · ${ago === 'ahora' ? ago : `hace ${ago}`}` : '';
      rows.push(['Review automática', `${botReviewPill(item)} <span class="ago">(${escapeHtml(b.author)}${when}${b.stale ? ' · en un commit anterior: falta que mire lo último' : ''})</span>`]);
    }
    const humans = item.latestReviews.filter((r) => !isBotAuthor(r.author));
    const verb = { APPROVED: 'aprobó', CHANGES_REQUESTED: 'pidió cambios', COMMENTED: 'comentó', DISMISSED: 'descartada' };
    if (humans.length) rows.push(['Revisores', humans.map((r) => `${escapeHtml(r.author)} <span class="ago">(${verb[r.state] || r.state.toLowerCase()})</span>`).join(', ')]);
    if (item.pendingReviewers.length) rows.push(['Pendiente de', escapeHtml(item.pendingReviewers.join(', '))]);
    const c = item.checks;
    const checksText = `${c.passed} ok` + (c.failed ? `, <span class="gh-pill red">${c.failed} ${c.failed === 1 ? 'falla' : 'fallan'}</span> (${escapeHtml(c.failedNames.join(', '))})` : '') + (c.pending ? `, ${c.pending} en curso` : '');
    rows.push(['Checks', c.passed + c.failed + c.pending ? checksText : '<span class="ago">ninguno</span>']);
    rows.push(['Cambios', `<span class="gh-pill green">+${item.additions}</span> <span class="gh-pill red">−${item.deletions}</span> en ${item.changedFiles} fichero(s)`]);
  }
  if (item.labels.length) rows.push(['Etiquetas', item.labels.map((l) => `<span class="chip">${escapeHtml(l)}</span>`).join(' ')]);
  rows.push(['Creada', `${formatAbsolute(Date.parse(item.createdAt))} <span class="ago">(hace ${formatAgo(Date.parse(item.createdAt))})</span>`]);
  rows.push(['Actualizada', `${formatAbsolute(Date.parse(item.updatedAt))} <span class="ago">(hace ${formatAgo(Date.parse(item.updatedAt))})</span>`]);
  return `<dl class="gh-meta">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
}

const REVIEW_STATE_LABEL = { approved: 'aprobada', commented: 'comentada', changes: 'cambios pedidos' };
const BOT_STATE_LABEL = { APPROVED: 'aprobada', COMMENTED: 'comentada', CHANGES_REQUESTED: 'cambios pedidos', DISMISSED: 'descartada' };

// Que ha cambiado respecto a la foto: lista de frases (HTML) para el recuadro de novedades.
function describeChanges(item, ctx) {
  const lines = [];
  const before = ctx.since;
  if (before) {
    if (before.title !== item.title) {
      lines.push(`Título cambiado: <s>${escapeHtml(before.title)}</s> → <b>${escapeHtml(item.title)}</b>`);
    }
    if (before.bodyHash !== textHash(item.body || '')) lines.push('La <b>descripción</b> ha cambiado');
    const added = item.labels.filter((l) => !before.labels.includes(l));
    const removed = before.labels.filter((l) => !item.labels.includes(l));
    if (added.length) lines.push(`Etiqueta${added.length > 1 ? 's' : ''} añadida${added.length > 1 ? 's' : ''}: ${added.map((l) => `<span class="chip">${escapeHtml(l)}</span>`).join(' ')}`);
    if (removed.length) lines.push(`Etiqueta${removed.length > 1 ? 's' : ''} quitada${removed.length > 1 ? 's' : ''}: ${removed.map((l) => `<span class="chip"><s>${escapeHtml(l)}</s></span>`).join(' ')}`);
    if (item.kind === 'pr') {
      const now = item.review?.state || null;
      if (before.reviewState !== now) {
        lines.push(`Review: ${REVIEW_STATE_LABEL[before.reviewState] || 'sin reviews'} → <b>${REVIEW_STATE_LABEL[now] || 'sin reviews'}</b>`);
      }
      // fotos de antes de existir el campo: undefined, no se compara
      const botNow = item.botReview?.state || null;
      if (before.botReview !== undefined && before.botReview !== botNow) {
        lines.push(`Review automática: ${BOT_STATE_LABEL[before.botReview] || 'sin review'} → <b>${BOT_STATE_LABEL[botNow] || 'sin review'}</b>`);
      }
      if (before.isDraft && !item.isDraft) lines.push('Ya <b>no es borrador</b>: lista para revisar');
      if (!before.isDraft && item.isDraft) lines.push('Ha vuelto a <b>borrador</b>');
      const failed = item.checks?.failed || 0;
      if (before.checksFailed !== failed) {
        lines.push(failed ? `Checks: ahora <b>fallan ${failed}</b> (antes ${before.checksFailed})` : 'Checks: <b>ya pasan todos</b>');
      }
      const open = (item.threads || []).filter((t) => !t.resolved).length;
      if (before.threadsOpen !== open) lines.push(`Hilos en el código sin resolver: ${before.threadsOpen} → <b>${open}</b>`);
    }
    const fresh = [...(item.timeline || []), ...(item.threads || []).flatMap((t) => t.comments)].filter((ev) => isNewEvent(ev, ctx));
    if (fresh.length) {
      const authors = [...new Set(fresh.map((ev) => ev.author))];
      lines.push(`<b>${fresh.length} comentario${fresh.length > 1 ? 's' : ''} nuevo${fresh.length > 1 ? 's' : ''}</b> de ${authors.map(escapeHtml).join(', ')} <button class="gh-icon-btn gh-jump" type="button">↓ Ir al primero</button>`);
    }
  }
  return lines;
}

export function renderNews(item, ctx) {
  const notices = ctx.events.map((e) => `<b>${escapeHtml(e.text)}</b>${e.at ? ` <span class="ago">(hace ${formatAgo(e.at)})</span>` : ''}`);
  const changes = describeChanges(item, ctx);
  if (notices.length === 0 && changes.length === 0) return '';
  const since = !ctx.since ? ''
    : ctx.since.opened ? ` <span class="ago">(la abriste hace ${formatAgo(ctx.since.at)})</span>`
    : ` <span class="ago">(nunca la habías abierto; klawMo la vio por primera vez hace ${formatAgo(ctx.since.at)})</span>`;
  return `
    <div class="gh-news">
      <div class="gh-news-title">🆕 Novedades${ctx.since?.opened ? ' desde la última vez' : ''}${since}</div>
      <ul>${[...notices, ...changes].map((l) => `<li>${l}</li>`).join('')}</ul>
    </div>`;
}
