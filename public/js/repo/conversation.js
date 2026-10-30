// Ventana de la PR: la conversacion en una sola linea de tiempo (comentarios, reviews, hilos y commits).

import { escapeHtml, formatAbsolute, formatAgo } from '../core/format.js';
import { isBotAuthor } from './constants.js';
import { md } from './detail.js';

// ---- Conversacion: una sola linea de tiempo ----

const REVIEW_LINES = {
  APPROVED: { verb: '<span class="tl-verb-approved">aprobó los cambios</span>', cls: 'approved', icon: '✓' },
  CHANGES_REQUESTED: { verb: '<span class="tl-verb-changes">pidió cambios</span>', cls: 'changes', icon: '✗' },
  COMMENTED: { verb: 'revisó y comentó', cls: 'commented', icon: '💬' },
  DISMISSED: { verb: 'hizo una review (descartada)', cls: 'commented', icon: '–' },
};
const NEW_TAG = '<span class="gh-new-tag">NUEVO</span>';

// Un comentario/review es "nuevo" si es de otra persona y posterior a la foto de la ultima vez
// que abriste la tarjeta. ctx = { since: foto anterior, me } (null: no hay con que comparar).
export function isNewEvent(ev, ctx) {
  return !!(ctx?.since && ev.at && Date.parse(ev.at) > ctx.since.at && ev.author !== ctx.me);
}

const hasHtml = (html) => !!(html && html.trim());

// Avatar de GitHub con la inicial debajo: si la imagen no carga, se queda la inicial.
function avatarHtml(login, url, size = 'lg') {
  const initial = escapeHtml((login || '?').slice(0, 1).toUpperCase());
  const img = url && /^https:\/\//.test(url)
    ? `<img src="${escapeHtml(url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">`
    : '';
  return `<span class="av ${size}" title="${escapeHtml(login || '?')}">${initial}${img}</span>`;
}

function whenHtml(at) {
  return `<span class="when" title="${escapeHtml(formatAbsolute(Date.parse(at)))}">hace ${formatAgo(Date.parse(at))}</span>`;
}

function linkHtml(url) {
  return url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="Ver en GitHub">↗</a>` : '';
}

function renderDiff(diff) {
  if (!diff) return '';
  const cls = (line) => (line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'ctx');
  return `<pre class="th-diff">${diff.split('\n').map((l) => `<span class="${cls(l)}">${escapeHtml(l) || ' '}</span>`).join('')}</pre>`;
}

function renderThreadComment(c, ctx) {
  const isNew = isNewEvent(c, ctx);
  return `
    <div class="th-c${isNew ? ' is-new' : ''}${(c.bot || isBotAuthor(c.author)) ? ' bot' : ''}">
      <div class="th-c-head">${avatarHtml(c.author, c.avatar, 'sm')}${isNew ? NEW_TAG : ''}<b>${escapeHtml(c.author)}</b>${whenHtml(c.at)}${linkHtml(c.url)}</div>
      ${hasHtml(c.html) ? md(c.html) : ''}
    </div>`;
}

// Un hilo de comentarios en el codigo: fichero y linea, el trozo de diff comentado, el
// comentario que lo abrio y sus respuestas colgando de el. Los resueltos salen plegados
// (salvo que tengan algo nuevo).
function renderThread(t, ctx) {
  const hasNew = t.comments.some((c) => isNewEvent(c, ctx));
  const [root, ...replies] = t.comments;
  const open = !t.resolved || hasNew;
  return `
    <details class="th${t.resolved ? ' resolved' : ''}${hasNew ? ' has-new' : ''}" data-k="${escapeHtml(root?.url || '')}" ${open ? 'open' : ''}>
      <summary>
        ${hasNew ? NEW_TAG : ''}
        <span class="th-path">${escapeHtml(t.path)}${t.line ? `<span class="ln">:${t.line}</span>` : ''}</span>
        ${t.resolved ? '<span class="gh-pill green">✓ resuelto</span>' : '<span class="gh-pill amber">sin resolver</span>'}
        ${t.outdated ? '<span class="gh-pill gray">desactualizado</span>' : ''}
        <span class="th-count">💬 ${t.comments.length}</span>
      </summary>
      ${renderDiff(t.diff)}
      <div class="th-body">
        ${root ? renderThreadComment(root, ctx) : ''}
        ${replies.length ? `<div class="th-replies">${replies.map((c) => `<div class="th-reply">${renderThreadComment(c, ctx)}</div>`).join('')}</div>` : ''}
      </div>
    </details>`;
}

function renderThreadList(threads, ctx) {
  // pendientes primero; dentro, en el orden en que se abrieron
  const sorted = [...threads].sort((a, b) => Number(a.resolved) - Number(b.resolved));
  return `<div class="tl-threads">${sorted.map((t) => `<div class="tl-thread-item">${renderThread(t, ctx)}</div>`).join('')}</div>`;
}

function renderTimelineComment(ev, ctx) {
  const isNew = isNewEvent(ev, ctx);
  return `
    <div class="tl-item${(ev.bot || isBotAuthor(ev.author)) ? ' bot' : ''}">
      <div class="tl-node">${avatarHtml(ev.author, ev.avatar)}</div>
      <div class="tl-card${isNew ? ' is-new' : ''}">
        <div class="tl-head">${isNew ? NEW_TAG : ''}<b>${escapeHtml(ev.author)}</b> comentó ${whenHtml(ev.at)}${linkHtml(ev.url)}</div>
        ${hasHtml(ev.html) ? md(ev.html) : ''}
      </div>
    </div>`;
}

function renderTimelineReview(ev, threads, ctx) {
  const v = REVIEW_LINES[ev.state] || { verb: 'revisó', cls: 'commented', icon: '•' };
  const isNew = isNewEvent(ev, ctx);
  const body = hasHtml(ev.html);
  // una review sin texto que solo envuelve comentarios en el codigo
  const verb = ev.state === 'COMMENTED' && !body
    ? `comentó en el código <span class="ago">(${threads.length} hilo${threads.length > 1 ? 's' : ''})</span>`
    : v.verb;
  return `
    <div class="tl-item st-${v.cls}${(ev.bot || isBotAuthor(ev.author)) ? ' bot' : ''}">
      <div class="tl-node">${avatarHtml(ev.author, ev.avatar)}<span class="tl-badge ${v.cls}">${v.icon}</span></div>
      <div class="tl-line${isNew && !body ? ' is-new' : ''}">${isNew ? NEW_TAG : ''}<b>${escapeHtml(ev.author)}</b> ${verb} ${whenHtml(ev.at)}${linkHtml(ev.url)}</div>
      ${body ? `<div class="tl-card${isNew ? ' is-new' : ''}">${md(ev.html)}</div>` : ''}
      ${threads.length ? renderThreadList(threads, ctx) : ''}
    </div>`;
}

// Commits seguidos (sin comentarios ni reviews entre medias) en un solo bloque, como en GitHub:
// "Manex142 subió 2 commits", cada uno con sus checks (✓ verde, ✗ rojo, punto amarillo en
// marcha). Asi se ve si despues de pedir cambios se ha subido algo.
const COMMIT_CHECK = {
  success: ['ok', '✓', 'Checks en verde'],
  failure: ['ko', '✗', 'Algún check ha fallado'],
  pending: ['run', '', 'Checks en marcha'],
};

function renderTimelineCommits(group, ctx) {
  const authors = [...new Set(group.map((c) => c.author))];
  const who = authors.length === 1 ? `<b>${escapeHtml(authors[0])}</b>` : `<b>${authors.map(escapeHtml).join(', ')}</b>`;
  const what = group.length === 1 ? 'subió 1 commit' : `subió ${group.length} commits`;
  const lines = group.map((c) => {
    const [cls, icon, title] = COMMIT_CHECK[c.checks] || ['none', '', 'Sin checks'];
    const isNew = isNewEvent(c, ctx);
    return `<a class="tl-commit${isNew ? ' is-new' : ''}" href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`${title} · ${formatAbsolute(Date.parse(c.at))}`)}">`
      + `<span class="gh-ck ${cls}" aria-label="${title}">${icon}</span><span class="msg">${isNew ? NEW_TAG + ' ' : ''}${escapeHtml(c.headline)}</span><code class="oid">${escapeHtml(c.oid)}</code></a>`;
  }).join('');
  return `
    <div class="tl-item tl-commits">
      <div class="tl-node"><span class="tl-commit-dot"></span></div>
      <div class="tl-line">${who} ${what} ${whenHtml(group[group.length - 1].at)}</div>
      <div class="tl-commit-list">${lines}</div>
    </div>`;
}

// Hilo cuya review no esta entre las que tenemos (p. ej. muy antigua): va suelto en su fecha
function renderOrphanThread(t, ctx) {
  const root = t.comments[0] || {};
  return `
    <div class="tl-item${(root.bot || isBotAuthor(root.author || '')) ? ' bot' : ''}">
      <div class="tl-node">${avatarHtml(root.author, root.avatar)}<span class="tl-badge commented">💬</span></div>
      ${renderThread(t, ctx)}
    </div>`;
}

export function renderConversation(item, ctx) {
  if (!item.timeline) return '<div class="gh-section-h">Conversación</div><p class="ago">No se pudo cargar la conversación. Ábrela en GitHub.</p>';
  const threads = item.threads || [];
  const reviewIds = new Set(item.timeline.filter((e) => e.type === 'review').map((e) => e.id));
  const byReview = new Map();
  const orphans = [];
  for (const t of threads) {
    if (t.reviewId && reviewIds.has(t.reviewId)) {
      if (!byReview.has(t.reviewId)) byReview.set(t.reviewId, []);
      byReview.get(t.reviewId).push(t);
    } else {
      orphans.push(t);
    }
  }

  const entries = [];
  for (const ev of item.timeline) {
    if (ev.type === 'comment') {
      entries.push({ at: ev.at, html: renderTimelineComment(ev, ctx) });
    } else {
      const own = byReview.get(ev.id) || [];
      if (ev.state === 'COMMENTED' && !hasHtml(ev.html) && own.length === 0) continue; // envoltorio vacio
      entries.push({ at: ev.at, html: renderTimelineReview(ev, own, ctx) });
    }
  }
  for (const t of orphans) entries.push({ at: t.comments[0]?.at || '', html: renderOrphanThread(t, ctx) });
  for (const c of item.commits || []) entries.push({ at: c.at, commit: { ...c, author: c.author || item.author } });
  entries.sort((a, b) => a.at.localeCompare(b.at));
  // los commits seguidos se juntan en un bloque
  const blocks = [];
  for (const e of entries) {
    const last = blocks[blocks.length - 1];
    if (e.commit && last?.commits) last.commits.push(e.commit);
    else blocks.push(e.commit ? { commits: [e.commit] } : e);
  }
  for (const b of blocks) if (b.commits) b.html = renderTimelineCommits(b.commits, ctx);

  const totalComments = item.timeline.filter((e) => e.type === 'comment' || hasHtml(e.html)).length
    + threads.reduce((n, t) => n + t.comments.length, 0);
  const openThreads = threads.filter((t) => !t.resolved).length;
  const summary = `💬 ${totalComments}${threads.length ? ` · 🧵 ${openThreads} sin resolver de ${threads.length}` : ''}`;
  return `
    <div class="gh-section-h">Conversación <span class="gh-conv-summary">${summary}</span></div>
    ${blocks.length ? `<div class="tl">${blocks.map((e) => e.html).join('')}</div>` : '<p class="ago">Sin comentarios todavía.</p>'}`;
}
