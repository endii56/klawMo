// Pestaña Repo: que ha cambiado entre dos cargas y como se avisa (sonido, notificacion del sistema, toast).

import { showToast } from '../core/ui.js';
import { isBotAuthor, GH_COLUMNS, REVIEW_DECISIONS, itemKey } from './constants.js';
import { githubItems } from './data.js';
import { openModal } from './modal.js';
import { saveUnseen, unseen } from './seen.js';
import { switchTab } from '../tabs.js';

// ---- Novedades entre dos actualizaciones ----

const BOT_VERDICT = { APPROVED: 'aprobada ✓', CHANGES_REQUESTED: 'pide cambios', COMMENTED: 'ha comentado' };

// Compara la foto anterior con la nueva y devuelve lo que merece aviso:
//   - PR nueva en "me piden review" (tambien cuando te la vuelven a pedir)
//   - algo nuevo asignado a mi
//   - mis PRs: pasan a "cambios pedidos" o a "aprobada", o el bot que revisa da un veredicto nuevo
//   - comentarios/reviews nuevos de otra persona (no mios ni de bots) en cualquier cosa
//     en la que participo (columnas + "involves:@me")
export function diffGithub(prev, next) {
  const events = [];
  for (const repo of next) {
    const before = prev.find((r) => r.repoLabel === repo.repoLabel);
    if (!before) continue; // repo nuevo en la config: no hay con que comparar
    const onBoard = new Set(GH_COLUMNS.flatMap(({ key }) => repo[key].items.map((i) => i.number)));
    const notified = new Set();
    const add = (type, item, text) => {
      const k = itemKey(repo.repoLabel, item);
      if (notified.has(k)) return;
      notified.add(k);
      events.push({ type, key: k, onBoard: onBoard.has(item.number), item, text });
    };

    const wasIn = (section, item) => (before[section]?.items || []).some((i) => i.number === item.number);
    for (const item of repo.reviewRequested.items) {
      if (!wasIn('reviewRequested', item)) add('review', item, `${item.author} te pide review`);
    }
    // re-reviews: viven en "Revisadas por mi" con reReview; se avisa cuando pasan a estarlo
    // (antes vivian en "Me piden review": tambien cuenta como ya avisada)
    for (const item of repo.reviewed.items) {
      if (!item.reReview) continue;
      const alreadyTurn = (before.reviewed?.items || []).some((i) => i.number === item.number && i.reReview)
        || wasIn('reviewRequested', item);
      if (alreadyTurn) continue;
      const why = item.myReview === 'CHANGES_REQUESTED' ? ' (habías pedido cambios)' : '';
      add('review', item, `${item.author} te pide que vuelvas a revisar${why}`);
    }
    for (const item of repo.assigned.items) {
      if (!wasIn('assigned', item)) add('assigned', item, 'Te la han asignado');
    }
    for (const item of repo.myPrs.items) {
      const old = before.myPrs.items.find((i) => i.number === item.number);
      const st = REVIEW_DECISIONS[item.reviewDecision];
      if (old && old.reviewDecision !== item.reviewDecision && st && item.reviewDecision !== 'REVIEW_REQUIRED') {
        add('decision', item, `Tu PR: ${st.label}`);
      }
      // el bot que revisa en la CI ("github.reviewBots") ha dado un veredicto nuevo sobre el ultimo commit
      const bot = item.botReview;
      if (old && bot && !bot.stale && bot.at !== old.botReview?.at && BOT_VERDICT[bot.state]) {
        add('decision', item, `Review automática de tu PR: ${BOT_VERDICT[bot.state]}`);
      }
    }

    const activityOf = (r) => {
      const map = new Map();
      for (const it of [...(r.watching || []), ...GH_COLUMNS.flatMap(({ key }) => r[key]?.items || [])]) {
        map.set(`${it.kind}#${it.number}`, it);
      }
      return map;
    };
    // de "Me piden review" solo interesa cuando llegan (aviso de arriba), no su actividad
    // (tambien las re-reviews: siguen siendo peticiones de review, aunque vivan en otra columna)
    const requested = new Set([...repo.reviewRequested.items, ...repo.reviewed.items.filter((i) => i.reReview)].map((i) => i.number));
    const oldActivity = activityOf(before);
    for (const [k, item] of activityOf(repo)) {
      if (requested.has(item.number)) continue;
      const old = oldActivity.get(k);
      const author = item.activity.lastAuthor;
      if (!old || item.activity.count <= old.activity.count) continue;
      if (!author || author === repo.me || isBotAuthor(author)) continue;
      add('comment', item, `Nuevo comentario de ${author}`);
    }
  }
  return events;
}

// ---- Avisos: sonido, notificacion del sistema y aviso dentro de la pagina ----

const NOTIFY_PREF = 'klawmo.ghNotify';
let notifyOn = false;
let audioCtx = null;
try { notifyOn = localStorage.getItem(NOTIFY_PREF) === 'on'; } catch { /* sin localStorage: avisos apagados */ }

export function renderNotifyBtn() {
  const btn = document.getElementById('ghNotifyBtn');
  btn.textContent = notifyOn ? '🔔 Avisos activados' : '🔕 Avisos desactivados';
  btn.classList.toggle('on', notifyOn);
}

// El navegador solo deja sonar audio tras una interaccion del usuario: el AudioContext se
// crea/reanuda en un clic (el del boton de avisos, o cualquier clic en la pagina).
function ensureAudio() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
document.addEventListener('pointerdown', () => { if (notifyOn) ensureAudio(); }, { once: true });

function playChime() {
  const ctx = ensureAudio();
  if (!ctx) return;
  const now = ctx.currentTime;
  [[880, 0], [1318.5, 0.12]].forEach(([freq, delay]) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, now + delay);
    gain.gain.linearRampToValueAtTime(0.18, now + delay + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + delay + 0.45);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now + delay);
    osc.stop(now + delay + 0.5);
  });
}

export async function toggleNotify() {
  notifyOn = !notifyOn;
  try { localStorage.setItem(NOTIFY_PREF, notifyOn ? 'on' : 'off'); } catch { /* solo dura esta sesion */ }
  if (notifyOn) {
    if ('Notification' in window && Notification.permission === 'default') {
      await Notification.requestPermission();
    }
    playChime(); // asi sabes como suena (y desbloquea el audio)
    showToast('Avisos activados', 'Sonará y saldrá una notificación cuando haya novedades.');
  }
  renderNotifyBtn();
}

function openEvent(ev) {
  window.focus();
  if (githubItems.has(ev.key)) {
    switchTab('repo');
    openModal(ev.key);
  } else {
    window.open(ev.item.url, '_blank', 'noopener');
  }
}

export function announce(events) {
  // el circulo rojo y el contador solo para lo que esta en el tablero: lo demas no se
  // podria "abrir" para marcarlo como visto (se avisa igual con el toast/notificacion)
  let changed = false;
  for (const ev of events) {
    if (!ev.onBoard) continue;
    unseen.set(ev.key, [...(unseen.get(ev.key) || []), { text: ev.text, at: Date.now() }]);
    changed = true;
  }
  if (changed) saveUnseen();
  if (!notifyOn || events.length === 0) return;

  playChime();
  const label = (ev) => `#${ev.item.number} ${ev.item.title}`;
  if (events.length > 4) {
    showToast(`${events.length} novedades en GitHub`, 'Las tienes marcadas en la pestaña Repo.', () => switchTab('repo'));
  } else {
    for (const ev of events) showToast(ev.text, label(ev), () => openEvent(ev));
  }
  if ('Notification' in window && Notification.permission === 'granted') {
    const n = events.length === 1
      ? new Notification(`klawMo · ${events[0].text}`, { body: label(events[0]), tag: events[0].key })
      : new Notification(`klawMo · ${events.length} novedades en GitHub`, { body: events.slice(0, 4).map((ev) => `${ev.text}: ${label(ev)}`).join('\n') });
    n.onclick = () => { n.close(); events.length === 1 ? openEvent(events[0]) : (window.focus(), switchTab('repo')); };
  }
}
