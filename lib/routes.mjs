import { createSessionsWorker } from './sessions-worker.mjs';
import { readChat } from './chat.mjs';
import {
  getAllBranches, getAllBranchPrs, getAllWorktreeSizes, deleteBranch, openBranchFolder, removeWorktreeAndBranch, findRepo,
} from './branches.mjs';
import { getGithubOverview, mergeSettings } from './github.mjs';
import { runGh } from './exec.mjs';
import {
  launchReview, findReviewTerminal, knownReviewTerminal, sendToReview, sendKeyToReview, focusReview, findPrTabs, findTabsForItems, findClaudeTab,
} from './orca.mjs';
import { sendJson, readJsonBody } from './http.mjs';

// Estados de merge de GitHub (mergeStateStatus) en los que se puede mergear, y por que no en el resto
const MERGEABLE = new Set(['CLEAN', 'UNSTABLE', 'HAS_HOOKS']);
const MERGE_WHY = {
  BLOCKED: 'falta una aprobación o un check obligatorio',
  DIRTY: 'tiene conflictos',
  BEHIND: 'la rama va por detrás de la base',
  DRAFT: 'es un borrador',
  UNKNOWN: 'GitHub aún lo está calculando',
};

// La API (/api/...): lo que pide la pagina. Cada ruta llama a su modulo de lib/ y contesta JSON.
// Los cerrojos de seguridad (Host, Origin, token) los pasa antes server.mjs.
export function createApi(config) {
  // sesiones de Claude Code: se leen en otro hilo (ver sessions-worker.mjs)
  const sessions = createSessionsWorker(config);
  // chat con pestañas de Orca: "repo|handle" -> sesion de Claude encontrada al abrirla (tab-chat/open)
  const tabSessions = new Map();

  // Reviews en curso: calcularlas recorre las sesiones por la ruta de WSL (~2 s). La pagina ya las
  // pide cada 5 s (/api/reviews), asi que el chat reutiliza ese calculo mientras tenga menos de un
  // minuto; solo recalcula si la review no esta (recien lanzada). Dos peticiones a la vez
  // comparten el mismo calculo.
  const REVIEWS_STALE_MS = 60 * 1000;
  const REVIEWS_RECALC_MS = 5000;
  let reviewsCache = { at: 0, list: [] };
  let reviewsInflight = null;

  function computeReviews() {
    reviewsInflight ??= sessions.getReviewActivity()
      .then((list) => { reviewsCache = { at: Date.now(), list }; return list; })
      .finally(() => { reviewsInflight = null; });
    return reviewsInflight;
  }

  async function findActiveReview(repoLabel, pr) {
    const find = () => reviewsCache.list.find((r) => r.repoLabel === repoLabel && r.pr === pr);
    const age = Date.now() - reviewsCache.at;
    if (age < REVIEWS_STALE_MS && find()) return find();
    if (age > REVIEWS_RECALC_MS) await computeReviews();
    return find();
  }

  // Precalentar el chat de las reviews en curso (su .jsonl ya leido y su pestaña de Orca ya
  // localizada): al abrir la ventana responde al momento
  async function warmReviewChats(list) {
    for (const review of list) {
      const repo = findRepo(config, review.repoLabel);
      const file = await sessions.sessionFilePath(review.sessionId).catch(() => null);
      if (!repo || !file) continue;
      try { readChat(file); } catch { /* se reintenta al abrirla */ }
      knownReviewTerminal(config, repo, review.pr, review.sessionId);
    }
  }

  return async function handleApi(req, res, url) {
    if (url.pathname === '/api/sessions' && req.method === 'GET') {
      try {
        sendJson(res, 200, await sessions.getSessionSummaries());
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    const detailMatch = url.pathname.match(/^\/api\/session\/(.+)$/);
    if (detailMatch && req.method === 'GET') {
      const detail = await sessions.getSessionDetail(decodeURIComponent(detailMatch[1])).catch(() => null);
      if (!detail) {
        sendJson(res, 404, { error: 'sesion no encontrada' });
      } else {
        sendJson(res, 200, detail);
      }
      return;
    }

    if (detailMatch && req.method === 'DELETE') {
      try {
        const deleted = await sessions.deleteSession(decodeURIComponent(detailMatch[1]));
        if (!deleted) {
          sendJson(res, 404, { error: 'sesion no encontrada' });
        } else {
          sendJson(res, 200, { ok: true });
        }
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (url.pathname === '/api/branches' && req.method === 'GET') {
      try {
        sendJson(res, 200, getAllBranches(config));
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    if (url.pathname === '/api/branch-prs' && req.method === 'GET') {
      try {
        sendJson(res, 200, await getAllBranchPrs(config));
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    if (url.pathname === '/api/github' && req.method === 'GET') {
      try {
        // ?force=1 (boton Actualizar) se salta la cache y lo recarga todo; ?fast=1 (pagina recien
        // abierta) contesta con lo que haya y lo actualiza por detras
        const flag = (name) => url.searchParams.get(name) === '1';
        sendJson(res, 200, await getGithubOverview(config, { force: flag('force'), fast: flag('fast') }));
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    if (url.pathname === '/api/reviews' && req.method === 'GET') {
      try {
        const list = await computeReviews();
        sendJson(res, 200, list);
        setImmediate(() => warmReviewChats(list).catch(() => {}));
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    const reviewMatch = url.pathname.match(/^\/api\/repo\/([^/]+)\/review$/);
    if (reviewMatch && req.method === 'POST') {
      const repo = findRepo(config, decodeURIComponent(reviewMatch[1]));
      if (!repo) {
        sendJson(res, 404, { error: 'repo no encontrado' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { error: 'JSON invalido' });
        return;
      }
      try {
        sendJson(res, 200, await launchReview(config, repo, body.pr, { mode: String(body.mode || 'review'), branch: body.branch }));
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    // Chat de una review en curso: la conversacion de su sesion y escribir en SU pestaña de Orca
    const chatMatch = url.pathname.match(/^\/api\/repo\/([^/]+)\/review\/(\d{1,7})\/(chat|send|key|focus)$/);
    if (chatMatch) {
      const [, repoLabel, prText, action] = chatMatch;
      const pr = Number(prText);
      const isRead = action === 'chat';
      if ((isRead && req.method !== 'GET') || (!isRead && req.method !== 'POST')) {
        sendJson(res, 405, { error: 'método no permitido' });
        return;
      }
      const repo = findRepo(config, decodeURIComponent(repoLabel));
      if (!repo) {
        sendJson(res, 404, { error: 'repo no encontrado' });
        return;
      }
      // solo reviews en curso (sesion viva): no se habla con cualquier sesion
      const review = await findActiveReview(repo.label, pr).catch(() => null);
      if (!review) {
        sendJson(res, 404, { error: 'esta PR no tiene una review en curso' });
        return;
      }
      try {
        if (action === 'chat') {
          const file = await sessions.sessionFilePath(review.sessionId);
          if (!file) {
            sendJson(res, 404, { error: 'no encuentro la sesión de la review' });
            return;
          }
          const chat = readChat(file);
          const from = Math.min(Math.max(0, Number(url.searchParams.get('from')) || 0), chat.messages.length);
          // sin esperar a Orca: lo ultimo que se sabe de la pestaña (null = buscandola todavia)
          const terminal = knownReviewTerminal(config, repo, pr, review.sessionId);
          sendJson(res, 200, {
            sessionId: review.sessionId, phase: review.phase, state: chat.state, terminal,
            from, total: chat.messages.length, messages: chat.messages.slice(from),
          });
          return;
        }
        const handle = await findReviewTerminal(config, repo, pr, review.sessionId);
        if (!handle) {
          sendJson(res, 409, { error: 'no encuentro la pestaña de esta review en Orca' });
          return;
        }
        if (action === 'focus') {
          await focusReview(config, repo, handle);
          sendJson(res, 200, { ok: true });
          return;
        }
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { error: 'JSON invalido' });
          return;
        }
        if (action === 'send') await sendToReview(config, repo, handle, body.text);
        else await sendKeyToReview(config, repo, handle, String(body.key || ''));
        sendJson(res, 200, { ok: true });
      } catch (err) {
        if (!isRead) console.warn(`[klawMo] review #${pr}: ${action} fallido: ${err.message}`);
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    // Chat con cualquier pestaña de Claude de la PR (la lista "Ya abiertas en Orca"): como el de la
    // review, pero con la pestaña que elijas. Orca no dice que sesion corre en cada pestaña, pero el
    // titulo de la pestaña lo pone Claude y es el mismo que guarda en su conversacion (ai-title):
    // se busca la sesion con ese titulo en la carpeta de la pestaña (o una subcarpeta), la mas
    // reciente. "open" la busca una vez y la recuerda; el resto solo vale para pestañas ya abiertas
    // asi (no se habla con cualquier pestaña: solo de Claude, de ese repo y con su sesion encontrada)
    const tabChatMatch = url.pathname.match(/^\/api\/repo\/([^/]+)\/tab-chat\/(open|chat|send|key|focus)$/);
    if (tabChatMatch) {
      const action = tabChatMatch[2];
      const isRead = action === 'open' || action === 'chat';
      if (req.method !== (isRead ? 'GET' : 'POST')) {
        sendJson(res, 405, { error: 'método no permitido' });
        return;
      }
      const repo = findRepo(config, decodeURIComponent(tabChatMatch[1]));
      if (!repo) {
        sendJson(res, 404, { error: 'repo no encontrado' });
        return;
      }
      let body = {};
      if (!isRead) {
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { error: 'JSON invalido' });
          return;
        }
      }
      const handle = String((isRead ? url.searchParams.get('handle') : body.handle) || '');
      if (!/^term_[\w-]{1,80}$/.test(handle)) {
        sendJson(res, 400, { error: 'pestaña no válida' });
        return;
      }
      const mapKey = `${repo.label}|${handle}`;
      try {
        if (action === 'open') {
          const tab = await findClaudeTab(config, repo, handle);
          if (!tab) {
            sendJson(res, 404, { error: 'esa pestaña ya no está abierta en Orca' });
            return;
          }
          const where = tab.worktreePath.replace(/\/+$/, '');
          const session = (await sessions.getSessionSummaries())
            .filter((s) => s.title === tab.title && (s.cwd === where || String(s.cwd || '').startsWith(`${where}/`)))
            .sort((a, b) => b.lastActivityMs - a.lastActivityMs)[0];
          if (!session) {
            sendJson(res, 404, { error: 'no encuentro la conversación de esa pestaña (¿aún no tiene título?)' });
            return;
          }
          tabSessions.set(mapKey, session.id);
          sendJson(res, 200, { sessionId: session.id, title: tab.title });
          return;
        }
        const sessionId = tabSessions.get(mapKey);
        if (!sessionId) {
          sendJson(res, 404, { error: 'vuelve a elegir la pestaña en la lista' });
          return;
        }
        if (action === 'chat') {
          const file = await sessions.sessionFilePath(sessionId);
          if (!file) {
            sendJson(res, 404, { error: 'no encuentro la conversación de esa pestaña' });
            return;
          }
          const chat = readChat(file);
          const from = Math.min(Math.max(0, Number(url.searchParams.get('from')) || 0), chat.messages.length);
          sendJson(res, 200, {
            sessionId, state: chat.state, terminal: true,
            from, total: chat.messages.length, messages: chat.messages.slice(from),
          });
          return;
        }
        if (action === 'focus') await focusReview(config, repo, handle);
        else if (action === 'send') await sendToReview(config, repo, handle, body.text);
        else await sendKeyToReview(config, repo, handle, String(body.key || ''));
        sendJson(res, 200, { ok: true });
      } catch (err) {
        if (!isRead) console.warn(`[klawMo] pestaña ${handle}: ${action} fallido: ${err.message}`);
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (url.pathname === '/api/worktree-sizes' && req.method === 'GET') {
      try {
        sendJson(res, 200, await getAllWorktreeSizes(config));
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // Pestañas de Claude abiertas en Orca relacionadas con una PR/issue, y saltar a una
    const tabsMatch = url.pathname.match(/^\/api\/repo\/([^/]+)\/(tabs|tab-focus|tabs-batch)$/);
    if (tabsMatch) {
      const isList = tabsMatch[2] === 'tabs';
      if (req.method !== (isList ? 'GET' : 'POST')) {
        sendJson(res, 405, { error: 'método no permitido' });
        return;
      }
      const repo = findRepo(config, decodeURIComponent(tabsMatch[1]));
      if (!repo) {
        sendJson(res, 404, { error: 'repo no encontrado' });
        return;
      }
      try {
        if (isList) {
          const number = url.searchParams.get('number') || '';
          if (!/^\d{1,7}$/.test(number)) {
            sendJson(res, 400, { error: 'número no válido' });
            return;
          }
          // la rama solo se compara y se busca entre los worktrees de git, no va a ningun comando
          const branch = url.searchParams.get('branch') || null;
          const issues = (url.searchParams.get('issues') || '').split(',').filter((n) => /^\d{1,7}$/.test(n)).slice(0, 20);
          sendJson(res, 200, await findPrTabs(config, repo, { number, branch, issues }));
          return;
        }
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { error: 'JSON invalido' });
          return;
        }
        if (tabsMatch[2] === 'tabs-batch') {
          // las tarjetas del tablero: numero, rama (solo para comparar) e issues que cierra
          const digits = (n) => /^\d{1,7}$/.test(String(n));
          const items = (Array.isArray(body.items) ? body.items : []).slice(0, 300)
            .filter((i) => digits(i?.number))
            .map((i) => ({
              number: String(i.number),
              branch: typeof i.branch === 'string' && i.branch.length < 256 ? i.branch : null,
              issues: (Array.isArray(i.issues) ? i.issues : []).filter(digits).map(String).slice(0, 20),
            }));
          sendJson(res, 200, await findTabsForItems(config, repo, items));
          return;
        }
        if (!/^term_[\w-]{1,80}$/.test(String(body.handle || ''))) {
          sendJson(res, 400, { error: 'pestaña no válida' });
          return;
        }
        await focusReview(config, repo, body.handle);
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    // Acciones sobre una PR con gh. Los permisos (que sea tuya, que se pueda...) los comprueba GitHub:
    // si no, gh falla y se devuelve su mensaje
    //   pr-ready:     de borrador a lista para revisar ("gh pr ready")
    //   pr-rerequest: volver a pedir review a quienes ya la hicieron
    //   pr-merge:     mergear con el metodo del repo, solo si GitHub dice que se puede
    const readyMatch = url.pathname.match(/^\/api\/repo\/([^/]+)\/(pr-ready|pr-rerequest|pr-merge)$/);
    if (readyMatch && req.method === 'POST') {
      const repo = findRepo(config, decodeURIComponent(readyMatch[1]));
      if (!repo) {
        sendJson(res, 404, { error: 'repo no encontrado' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { error: 'JSON invalido' });
        return;
      }
      // solo un numero: va como argumento de gh
      if (!/^\d{1,7}$/.test(String(body.pr))) {
        sendJson(res, 400, { error: 'número de PR no válido' });
        return;
      }
      const pr = String(body.pr);
      try {
        if (readyMatch[2] === 'pr-ready') {
          await runGh(repo.path, ['pr', 'ready', pr]);
          sendJson(res, 200, { ok: true });
        } else if (readyMatch[2] === 'pr-rerequest') {
          // logins de GitHub: letras, numeros y guiones. Por la API REST: a quien ya reviso se le
          // vuelve a pedir (y le llega el aviso), cosa que "gh pr edit --add-reviewer" no garantiza
          const reviewers = Array.isArray(body.reviewers) ? body.reviewers.map(String) : [];
          if (!reviewers.length || reviewers.length > 20 || !reviewers.every((r) => /^[A-Za-z0-9-]{1,39}$/.test(r))) {
            sendJson(res, 400, { error: 'revisores no válidos' });
            return;
          }
          await runGh(repo.path, ['api', '-X', 'POST', `repos/{owner}/{repo}/pulls/${pr}/requested_reviewers`,
            ...reviewers.flatMap((r) => ['-f', `reviewers[]=${r}`]), '--silent']);
          sendJson(res, 200, { ok: true });
        } else {
          // se vuelve a preguntar a GitHub justo antes: lo del navegador puede tener 30 s
          const state = JSON.parse(await runGh(repo.path, ['pr', 'view', pr, '--json', 'mergeStateStatus,state']));
          if (state.state !== 'OPEN') throw new Error('la PR ya no está abierta');
          if (!MERGEABLE.has(state.mergeStateStatus)) throw new Error(`GitHub no deja mergearla ahora (${MERGE_WHY[state.mergeStateStatus] || state.mergeStateStatus})`);
          const { method } = await mergeSettings(repo.path);
          // sin --delete-branch: gh intentaria cambiar de rama en tu carpeta local. La rama remota
          // la borra GitHub si el repo lo tiene configurado
          await runGh(repo.path, ['pr', 'merge', pr, `--${method.toLowerCase()}`]);
          sendJson(res, 200, { ok: true });
        }
      } catch (err) {
        const msg = String(err.stderr || err.message || err).trim().split('\n')[0];
        sendJson(res, 400, { error: msg || 'gh no pudo hacerlo' });
      }
      return;
    }

    const branchActionMatch = url.pathname.match(/^\/api\/repo\/([^/]+)\/(delete-branch|open-branch-folder|remove-worktree)$/);
    if (branchActionMatch && req.method === 'POST') {
      const repo = findRepo(config, decodeURIComponent(branchActionMatch[1]));
      if (!repo) {
        sendJson(res, 404, { error: 'repo no encontrado' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { error: 'JSON invalido' });
        return;
      }
      if (!body.branch) {
        sendJson(res, 400, { error: 'falta "branch"' });
        return;
      }
      try {
        if (branchActionMatch[2] === 'delete-branch') {
          sendJson(res, 200, deleteBranch(repo.path, body.branch, !!body.force));
        } else if (branchActionMatch[2] === 'remove-worktree') {
          sendJson(res, 200, removeWorktreeAndBranch(repo, body.branch, !!body.force));
        } else {
          openBranchFolder(repo, body.branch);
          sendJson(res, 200, { ok: true });
        }
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  };
}
