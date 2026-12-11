// Ventana de la PR: chat con la sesion de Claude de su review (mitad derecha). Detalles en docs/chat-de-review.md.

import { escapeHtml, formatAbsolute } from '../core/format.js';
import { miniMarkdown } from './chat-markdown.js';
import { modalKey, paintTabs } from './modal.js';
import { addPinned, finishReview, realReview, reviewActivity } from './reviews.js';
import { JSON_HEADERS, postRepoAction } from '../core/api.js';

// ---- Chat con Claude de la review (mitad derecha de la ventana) ----
// Si la PR tiene una review en curso con su sesion de Claude, la ventana se parte en dos: la PR a
// la izquierda y la conversacion de esa sesion a la derecha. Lo que escribes va a la pestaña de
// Orca de ESA review (el servidor no deja escribir en ninguna otra) y la respuesta aparece en
// cuanto Claude la escribe en el .jsonl: se consulta cada 1,5 s mientras la ventana este abierta.

export const CHAT_POLL_MS = 1000;
const PENDING_TIMEOUT_MS = 60 * 1000;
export let chat = null; // { key, repoLabel, pr, tab, title, messages, state, terminal, closed, pending, timer, ... }
const $id = (id) => document.getElementById(id);

export function chatReviewFor(key) {
  const review = reviewActivity.get(key);
  return review?.sessionId ? review : null;
}

// Chat con una pestaña de Claude de la lista "Ya abiertas en Orca" (en vez del de la review). El
// servidor busca su conversacion por el titulo; si no la encuentra, devuelve el motivo
export async function openTabChat(key, repoLabel, handle) {
  const res = await fetch(`/api/repo/${encodeURIComponent(repoLabel)}/tab-chat/open?handle=${encodeURIComponent(handle)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, status: res.status, error: data.error || String(res.status) };
  if (modalKey !== key) return { ok: true }; // se cerro la ventana mientras tanto
  // sin review en curso, la pestaña que eliges se queda fijada en la PR (en el servidor): la
  // tarjeta la enseña como una review y al reabrirla sale su chat al momento
  let pinned = false;
  if (!realReview(key)) {
    const pr = Number(key.split('#').pop());
    const r = await postRepoAction(repoLabel, 'pin', { pr, handle, title: data.title }).catch(() => ({ ok: false }));
    pinned = r.ok !== false;
    if (pinned) addPinned(key, { repoLabel, pr, kind: 'pinned', sessionId: data.sessionId, tab: handle, title: data.title, startedAt: Date.now(), phase: 'waiting' });
  }
  if (modalKey !== key) return { ok: true };
  if (chat) stopChat();
  startChat(key, { repoLabel, pr: null, sessionId: data.sessionId, tab: handle, title: data.title, kind: pinned ? 'pinned' : null });
  return { ok: true };
}

export function syncChat() {
  if (chat && chat.key === modalKey) return; // ya esta abierto: lo mantiene al dia su propio sondeo
  const review = modalKey ? chatReviewFor(modalKey) : null;
  if (chat) stopChat();
  if (review) startChat(modalKey, review); // review en curso o pestaña fijada
}

// Conversacion guardada en este navegador: al reabrir una review se pinta al momento con lo que
// habia y luego solo se pide lo nuevo. Una por review en curso; las demas se borran
const CHAT_CACHE_PREFIX = 'klawmo.chat.';
const CHAT_CACHE_MAX = 2e6; // caracteres: una conversacion enorme no se guarda

// { messages, terminal }: si la pestaña de Orca estaba, se puede escribir sin esperar a que el
// servidor lo confirme (al enviar lo comprueba igualmente)
function loadChatCache(key, sessionId) {
  if (!sessionId) return { messages: [], terminal: null };
  try {
    const saved = JSON.parse(localStorage.getItem(CHAT_CACHE_PREFIX + key));
    if (saved?.sessionId === sessionId && Array.isArray(saved.messages)) return { messages: saved.messages, terminal: saved.terminal ?? null };
  } catch {
    // guardado roto o sin almacenamiento: se empieza de cero
  }
  return { messages: [], terminal: null };
}

function saveChatCache(c) {
  if (c.tab && !c.pinned) return; // las pestañas elegidas de paso no se guardan; las fijadas si
  try {
    const json = JSON.stringify({ sessionId: c.sessionId, terminal: c.terminal, messages: c.messages });
    if (json.length < CHAT_CACHE_MAX) localStorage.setItem(CHAT_CACHE_PREFIX + c.key, json);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(CHAT_CACHE_PREFIX) && !reviewActivity.has(k.slice(CHAT_CACHE_PREFIX.length))) localStorage.removeItem(k);
    }
  } catch {
    // sin almacenamiento (modo privado, lleno): solo se pierde el atajo
  }
}

const CHAT_SUB = { review: 'sesión de la review', self: 'autorrevisión', comments: 'revisión de comentarios', apply: 'aplicando cambios' };

function startChat(key, review) {
  const pinned = review.kind === 'pinned';
  const saved = review.tab && !pinned ? { messages: [], terminal: true } : loadChatCache(key, review.sessionId);
  chat = {
    key, repoLabel: review.repoLabel, pr: review.pr, sessionId: review.sessionId,
    tab: review.tab || null, title: review.title || null, pinned,
    messages: saved.messages, state: null, terminal: saved.terminal,
    closed: null, pending: [], first: true, loading: false, sending: false, note: null,
  };
  document.querySelector('#ghModal .gh-modal-panel').classList.add('split');
  $id('reviewChat').hidden = false;
  const sub = document.querySelector('#reviewChat .rc-sub');
  sub.textContent = chat.tab ? `· ${pinned ? '📌 ' : ''}${chat.title}` : `· ${CHAT_SUB[review.kind] || CHAT_SUB.review}`;
  sub.title = chat.tab ? `Pestaña de Orca elegida en "Ya abiertas en Orca"${pinned ? ': se queda fijada en esta PR' : ''}` : '';
  $id('rcUnpin').hidden = !pinned; // solo las pestañas fijadas se pueden soltar
  $id('rcUnpin').disabled = false;
  $id('rcDone').hidden = !!chat.tab; // solo el chat de la review en curso se puede dar por terminado
  $id('rcDone').disabled = false; // es el mismo boton para todos los chats: no hereda el estado del anterior
  $id('rcLog').innerHTML = '';
  if (chat.messages.length) {
    renderChatLog(0);
    $id('rcLog').scrollTop = $id('rcLog').scrollHeight;
  } else {
    $id('rcLog').innerHTML = '<div class="rc-empty"><span class="rc-spinner"></span>Cargando la conversación…</div>';
  }
  renderChatChrome();
  pollChat();
  chat.timer = setInterval(pollChat, CHAT_POLL_MS);
}

export function stopChat() {
  if (chat) clearInterval(chat.timer);
  chat = null;
  document.querySelector('#ghModal .gh-modal-panel').classList.remove('split');
  $id('reviewChat').hidden = true;
}

// review: /review/<pr>/...; pestaña elegida: /tab-chat/... con su handle
const chatUrl = (c, action) => (c.tab
  ? `/api/repo/${encodeURIComponent(c.repoLabel)}/tab-chat/${action}`
  : `/api/repo/${encodeURIComponent(c.repoLabel)}/review/${c.pr}/${action}`);

async function chatPost(c, action, payload = {}) {
  const res = await fetch(chatUrl(c, action), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(c.tab ? { ...payload, handle: c.tab } : payload),
  });
  const data = await res.json().catch(() => ({}));
  // 403: la pestaña lleva una clave que el servidor ya no reconoce (se abrio con otro arranque)
  if (res.status === 403) throw new Error('klawMo se ha reiniciado: recarga la página (F5) y vuelve a enviarlo');
  if (!res.ok) throw new Error(data.error || String(res.status));
  return data;
}

const sameText = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

export async function pollChat() {
  const c = chat;
  if (!c || c.loading) return;
  c.loading = true;
  try {
    // el ultimo mensaje puede haber crecido (mas herramientas, mas texto): se pide desde el
    const tabParam = c.tab ? `handle=${encodeURIComponent(c.tab)}&` : '';
    const res = await fetch(`${chatUrl(c, 'chat')}?${tabParam}from=${Math.max(0, c.messages.length - 1)}`);
    const data = await res.json().catch(() => ({}));
    if (chat !== c) return;
    if (!res.ok) {
      c.closed = data.error || (c.tab ? 'La sesión de esa pestaña ya no está abierta' : 'La sesión de la review ya no está abierta');
      renderChatChrome();
      return;
    }
    const log = $id('rcLog');
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const changed = c.first || data.total !== c.messages.length
      || JSON.stringify(c.messages.slice(data.from)) !== JSON.stringify(data.messages);
    c.messages.splice(data.from, Infinity, ...data.messages);
    // null = el servidor aun la esta buscando: se mantiene lo que ya se sabia
    const terminalChanged = data.terminal !== null && data.terminal !== c.terminal;
    Object.assign(c, { state: data.state, terminal: data.terminal ?? c.terminal, closed: null, loaded: true });
    // los mensajes enviados desde aqui se quitan en cuanto aparecen en la conversacion de verdad
    const pendingBefore = c.pending.length;
    c.pending = c.pending.filter((p) => p.failed || (Date.now() - p.at < PENDING_TIMEOUT_MS
      && !c.messages.some((m) => m.role === 'user' && m.at >= p.at - 5000 && sameText(m.text, p.text))));
    if (changed || c.pending.length !== pendingBefore) renderChatLog(changed ? data.from : c.messages.length);
    if (changed || terminalChanged) saveChatCache(c);
    renderChatChrome();
    if (c.first || (changed && atBottom)) log.scrollTop = log.scrollHeight;
    c.first = false;
  } catch {
    // klawMo reiniciandose o sin red: se reintenta en el siguiente ciclo
  } finally {
    c.loading = false;
  }
}

function toolsSummary(tools) {
  const counts = new Map();
  for (const t of tools) counts.set(t.name, (counts.get(t.name) || 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(' · ');
}

function renderChatMessage(m, i) {
  const attrs = `data-i="${i}"${m.at ? ` title="${escapeHtml(formatAbsolute(m.at))}"` : ''}`;
  if (m.role === 'user') return `<div class="rc-msg user" ${attrs}>${escapeHtml(m.text)}</div>`;
  if (m.role === 'command') return `<div class="rc-msg command" ${attrs}>${escapeHtml(m.text)}</div>`;
  if (m.role === 'note') return `<div class="rc-msg note" ${attrs}>${escapeHtml(m.text)}</div>`;
  if (m.role === 'assistant') return `<div class="rc-msg assistant" ${attrs}><div class="md">${miniMarkdown(m.text)}</div></div>`;
  if (m.role === 'tools') {
    return `<details class="rc-msg tools" ${attrs}><summary>🔧 ${escapeHtml(toolsSummary(m.tools))}</summary><ul>${
      m.tools.map((t) => `<li><b>${escapeHtml(t.name)}</b> ${escapeHtml(t.detail || '')}</li>`).join('')}</ul></details>`;
  }
  if (m.role === 'ask') {
    return `<div class="rc-msg ask" ${attrs}>${m.questions.map((q) => `<div class="q">❓ <b>${escapeHtml(q.question)}</b><ol>${
      q.options.map((o) => `<li>${escapeHtml(o)}</li>`).join('')}</ol></div>`).join('')}</div>`;
  }
  return '';
}

// Repinta desde el mensaje "from" (lo de antes no cambia) y los pendientes de confirmar
function renderChatLog(from) {
  const c = chat;
  const log = $id('rcLog');
  const open = new Set([...log.querySelectorAll('details[open][data-i]')].map((d) => d.dataset.i));
  log.querySelector('.rc-empty')?.remove();
  for (const el of [...log.children]) {
    if (!el.dataset.i || Number(el.dataset.i) >= from) el.remove();
  }
  const html = c.messages.slice(from).map((m, n) => renderChatMessage(m, from + n)).join('')
    + c.pending.map((p) => `<div class="rc-msg user ${p.failed ? 'failed' : 'pending'}" title="${escapeHtml(p.failed ? `No se pudo enviar: ${p.failed}` : 'Enviando…')}">${escapeHtml(p.text)}</div>`).join('');
  log.insertAdjacentHTML('beforeend', html);
  for (const i of open) log.querySelector(`details[data-i="${i}"]`)?.setAttribute('open', '');
  if (!c.messages.length && !c.pending.length) log.innerHTML = '<div class="rc-empty">Todavía no hay mensajes en esta sesión.</div>';
}

function renderChatChrome() {
  const c = chat;
  if (!c) return;
  // terminal: true (encontrada), false (no esta: solo lectura), null (buscandola todavia)
  const usable = c.terminal === true && !c.closed;
  const state = $id('rcState');
  // hasta la primera respuesta del servidor: cargando (aunque haya una copia guardada pintada)
  const loading = !c.loaded && !c.closed;
  state.className = `rc-state ${loading ? 'busy' : c.closed ? '' : c.state || ''}`;
  state.textContent = loading ? 'Cargando…'
    : c.closed ? '· sesión cerrada'
    : c.state === 'busy' ? 'Trabajando…'
    : c.state === 'asking' ? '❓ Te está preguntando algo'
    : c.state === 'idle' ? '· te toca' : '';
  for (const btn of document.querySelectorAll('#reviewChat [data-rc]')) btn.disabled = !usable;
  $id('rcKeys').hidden = !(usable && c.state === 'asking');
  $id('rcInput').disabled = !!c.closed || c.terminal === false; // mientras se busca, ya se puede escribir
  $id('rcSend').disabled = !usable || c.sending;
  const note = $id('rcNote');
  note.classList.toggle('error', !!c.note?.error);
  note.textContent = c.note?.text
    || (c.closed ? c.closed
      : loading || c.terminal === null ? 'Cargando la conversación…'
      : !c.terminal ? 'No encuentro la pestaña de esta review en Orca: el chat es de solo lectura.'
      : c.state === 'busy' ? 'Claude está trabajando: lo que escribas se pondrá en cola.'
      : '');
}

function chatNote(c, text, error = false) {
  c.note = { text, error };
  renderChatChrome();
  if (error) return;
  setTimeout(() => {
    if (c.note?.text === text) { c.note = null; renderChatChrome(); }
  }, 6000);
}

async function sendChat() {
  const c = chat;
  const input = $id('rcInput');
  const text = input.value.trim();
  if (!c || !text || c.sending || c.terminal !== true || c.closed) return;
  const pending = { text, at: Date.now() };
  c.pending = c.pending.filter((p) => !p.failed); // al reintentar, fuera los fallidos
  c.note = null;
  c.pending.push(pending);
  c.sending = true;
  input.value = '';
  autoGrow(input);
  renderChatLog(c.messages.length);
  renderChatChrome();
  $id('rcLog').scrollTop = $id('rcLog').scrollHeight;
  try {
    await chatPost(c, 'send', { text });
  } catch (err) {
    pending.failed = err.message;
    if (!input.value) input.value = text; // no se pierde lo escrito
    chatNote(c, `No se pudo enviar: ${err.message}`, true);
  } finally {
    c.sending = false;
    if (chat === c) {
      renderChatLog(c.messages.length);
      renderChatChrome();
    }
  }
}

async function sendChatKey(key) {
  const c = chat;
  if (!c) return;
  try {
    await chatPost(c, 'key', { key });
  } catch (err) {
    chatNote(c, err.message, true);
  }
}

function autoGrow(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
}

$id('rcForm').addEventListener('submit', (e) => {
  e.preventDefault();
  sendChat();
});
$id('rcInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendChat();
  } else if (e.key === 'Escape') {
    e.target.blur();
  }
});
$id('rcInput').addEventListener('input', (e) => autoGrow(e.target));
$id('reviewChat').addEventListener('click', (e) => {
  const c = chat;
  if (!c) return;
  const key = e.target.closest('[data-key]')?.dataset.key;
  if (key) { sendChatKey(key); return; }
  const unpin = e.target.closest('#rcUnpin');
  // se suelta y se cierra el chat: sin review ni fijada, la tarjeta vuelve a abrirse sin chat
  if (unpin) { if (c.pinned) finishReview(c.key, unpin).then(() => paintTabs(c.key)); return; }
  const done = e.target.closest('#rcDone');
  if (done) { if (!c.tab) finishReview(c.key, done); return; }
  const action = e.target.closest('[data-rc]')?.dataset.rc;
  if (action === 'stop') sendChatKey('esc');
  else if (action === 'focus') chatPost(c, 'focus').catch((err) => chatNote(c, err.message, true));
});
