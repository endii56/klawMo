import { createSessionsWorker } from './sessions-worker.mjs';
import { readChat } from './chat.mjs';
import {
  getAllBranches, getAllBranchPrs, getAllWorktreeSizes, deleteBranch, openBranchFolder, removeWorktreeAndBranch, findRepo,
} from './branches.mjs';
import { getGithubOverview } from './github.mjs';
import { runGh } from './exec.mjs';
import {
  launchReview, findReviewTerminal, knownReviewTerminal, sendToReview, sendKeyToReview, focusReview,
} from './orca.mjs';
import { sendJson, readJsonBody } from './http.mjs';

// La API (/api/...): lo que pide la pagina. Cada ruta llama a su modulo de lib/ y contesta JSON.
// Los cerrojos de seguridad (Host, Origin, token) los pasa antes server.mjs.
export function createApi(config) {
  // sesiones de Claude Code: se leen en otro hilo (ver sessions-worker.mjs)
  const sessions = createSessionsWorker(config);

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
        sendJson(res, 200, await launchReview(config, repo, body.pr, { self: body.self === true }));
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

    if (url.pathname === '/api/worktree-sizes' && req.method === 'GET') {
      try {
        sendJson(res, 200, await getAllWorktreeSizes(config));
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // Pasar una PR de borrador a lista para revisar ("gh pr ready"). Que sea tuya y este en
    // borrador lo comprueba GitHub: si no, gh falla y se devuelve su mensaje
    const readyMatch = url.pathname.match(/^\/api\/repo\/([^/]+)\/pr-ready$/);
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
      try {
        await runGh(repo.path, ['pr', 'ready', String(body.pr)]);
        sendJson(res, 200, { ok: true });
      } catch (err) {
        const msg = String(err.stderr || err.message || err).trim().split('\n')[0];
        sendJson(res, 400, { error: msg || 'gh no pudo pasarla a ready' });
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
