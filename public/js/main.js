// Arranque de la pagina. Cada modulo, al cargarse, solo engancha sus botones y lee lo que tenga
// guardado en el navegador; lo que se pone en marcha (cargas y sondeos periodicos) esta aqui, en
// un solo sitio.

import './background.js';
import './theme.js';
import { moveTabIndicator } from './tabs.js';
import { refresh } from './sessions/sessions.js';
import './branches/branches.js';
import { GH_REFRESH_MS, githubData, loadGithub } from './repo/data.js';
import { AGENTS_POLL_MS, pollAgents } from './repo/agents.js';
import { updateRepoBadge } from './repo/seen.js';
import { renderNotifyBtn } from './repo/notify.js';
import { REVIEW_POLL_MS, pollReviews } from './repo/reviews.js';
import { chat } from './repo/chat.js';
import './repo/board.js';
import './repo/modal.js';

renderNotifyBtn();
updateRepoBadge();
moveTabIndicator({ animate: false });
// Se carga al abrir la pagina (para el contador de la pestaña) y luego cada 30 s, este
// donde este el usuario: si no, no se podria avisar de novedades.
loadGithub();
setInterval(() => loadGithub(), GH_REFRESH_MS);
// reviews en curso: barato (lee sesiones locales), asi que mucho mas a menudo que GitHub
// Con el chat de una review abierto, el servidor (que atiende de uno en uno) se deja para el chat:
// la lista de sesiones no se ve y se pausa, y las reviews en curso se miran cada 15 s en vez de 5
let reviewTicks = 0;
pollReviews();
setInterval(() => {
  if (!chat || ++reviewTicks % 3 === 0) pollReviews();
}, REVIEW_POLL_MS);

// 🤖 en las tarjetas con una pestaña de Claude abierta en Orca. La primera vez, en cuanto haya
// tablero; luego cada 20 s (y al volver a la pagina, que con ella oculta no se consulta)
// Con el chat de una review abierto no se consulta: el servidor se deja para el chat
const firstAgents = setInterval(() => { if (githubData) { clearInterval(firstAgents); pollAgents(); } }, 1000);
setInterval(() => { if (!chat) pollAgents(); }, AGENTS_POLL_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !chat) pollAgents(); });

// la lista de sesiones solo se pide con su pestaña a la vista (al entrar se carga al momento,
// ver tabs.js): leerlas es lo que mas le cuesta al servidor y fuera de ella no se ve nada
setInterval(() => {
  if (!chat && !document.hidden && !document.getElementById('sessionsCard').hidden) refresh();
}, 2000);
