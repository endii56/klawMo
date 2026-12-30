// Ventana de la PR: animacion de abrir y cerrar desde su tarjeta.

import { modalClosing } from './modal.js';

// ---- Animacion: la tarjeta se convierte en la ventana ----
// Al abrir, la ventana sale de la tarjeta en la que has hecho clic (su posicion y tamaño) y crece
// hasta su sitio con un pequeño rebote, mientras un brillo del degradado del tema recorre el
// borde. El contenido entra despues en cascada (asi no se ve estirado mientras crece) y el chat,
// desde la derecha. Al cerrar, vuelve a encogerse hacia su tarjeta. Tecnica FLIP: se mide el
// principio y el final y se anima la diferencia con transform. Sin animaciones si el sistema
// pide movimiento reducido.
const SPRING = 'cubic-bezier(0.22, 1.18, 0.36, 1)';
let modalAnims = [];

const motionOk = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Rectangulo de la tarjeta de esa PR (o de su fila en el arbol de issues, si esta abierto) si se ve
// en pantalla (si no, no hay de donde salir)
function visibleCardRect(key) {
  const from = document.getElementById('treeModal').hidden ? '.gh-card' : '.tree-row';
  const card = key && document.querySelector(`${from}[data-key="${CSS.escape(key)}"]`);
  const r = card?.getBoundingClientRect();
  return r && r.width && r.bottom > 0 && r.top < window.innerHeight ? r : null;
}

function toRect(rect, panel) {
  const p = panel.getBoundingClientRect();
  return `translate(${rect.left - p.left}px, ${rect.top - p.top}px) scale(${rect.width / p.width}, ${rect.height / p.height})`;
}

export function stopModalAnims() {
  for (const a of modalAnims) a.cancel();
  modalAnims = [];
}

export function animateModalOpen(key) {
  if (!motionOk()) return;
  stopModalAnims();
  const modal = document.getElementById('ghModal');
  const panel = modal.querySelector('.gh-modal-panel');
  const from = visibleCardRect(key);
  const run = (el, frames, opts) => el && modalAnims.push(el.animate(frames, { fill: 'backwards', ...opts }));

  run(modal.querySelector('.gh-modal-backdrop'), [{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
  // solo transform y opacity: las dos que el navegador anima en la tarjeta grafica sin repintar
  modal.classList.add('animating');
  run(panel, from
    ? [{ transform: toRect(from, panel) }, { transform: 'none' }]
    : [{ transform: 'translateY(18px) scale(0.94)', opacity: 0 }, { transform: 'none', opacity: 1 }],
  { duration: from ? 560 : 380, easing: SPRING });
  setTimeout(() => { if (!modalClosing) modal.classList.remove('animating'); }, 900);

  // el contenido, en cascada cuando la ventana ya casi tiene su tamaño
  run(panel.querySelector('.gh-modal-head'), [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }],
    { duration: 320, delay: 170, easing: 'ease-out' });
  [...document.getElementById('ghModalBody').children].slice(0, 8).forEach((el, i) =>
    run(el, [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }],
      { duration: 420, delay: 230 + i * 55, easing: SPRING }));
  const chatPane = document.getElementById('reviewChat');
  if (!chatPane.hidden) {
    run(chatPane, [{ opacity: 0, transform: 'translateX(40px)' }, { opacity: 1, transform: 'none' }],
      { duration: 520, delay: 300, easing: SPRING });
  }

  panel.classList.remove('flash');
  void panel.offsetWidth; // para que el destello vuelva a empezar si se abre otra seguida
  panel.classList.add('flash');
  setTimeout(() => panel.classList.remove('flash'), 1800);
}

export function animateModalClose(key, done) {
  if (!motionOk()) { done(); return; }
  stopModalAnims();
  const modal = document.getElementById('ghModal');
  const panel = modal.querySelector('.gh-modal-panel');
  const to = visibleCardRect(key);
  // Para que vaya fino: solo transform y opacity (nada de redondear esquinas, que repinta toda la
  // ventana en cada fotograma), la capa grafica preparada de antemano (will-change) y el fondo sin
  // desenfoque mientras tanto (recalcularlo bajo una ventana que se mueve es carisimo)
  modal.classList.add('animating', 'closing');
  const opts = { duration: 280, easing: 'cubic-bezier(0.3, 0, 0.2, 1)', fill: 'forwards' };
  modalAnims.push(modal.querySelector('.gh-modal-backdrop').animate([{ opacity: 1 }, { opacity: 0 }], opts));
  // la ventana se desvanece mientras encoge: asi no se ve el texto aplastado y "cae" en su tarjeta
  const shrink = panel.animate(to
    ? [{ transform: 'none', opacity: 1 }, { opacity: 0.85, offset: 0.35 }, { transform: toRect(to, panel), opacity: 0 }]
    : [{ transform: 'none', opacity: 1 }, { transform: 'translateY(12px) scale(0.95)', opacity: 0 }], opts);
  modalAnims.push(shrink);
  shrink.finished.then(done, () => {}); // cancelada = se ha vuelto a abrir: no se oculta
}
