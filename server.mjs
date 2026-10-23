import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.mjs';
import { getSessionSummaries, getSessionDetail, deleteSession, getReviewActivity } from './lib/sessions.mjs';
import {
  getAllBranches, getAllBranchPrs, getAllWorktreeSizes, deleteBranch, openBranchFolder, removeWorktreeAndBranch, findRepo,
} from './lib/branches.mjs';
import { getGithubOverview } from './lib/github.mjs';
import { launchReview } from './lib/orca.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const config = loadConfig();
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'));

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(indexHtml);
    return;
  }

  if (url.pathname === '/api/sessions' && req.method === 'GET') {
    try {
      sendJson(res, 200, getSessionSummaries(config));
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  const detailMatch = url.pathname.match(/^\/api\/session\/(.+)$/);
  if (detailMatch && req.method === 'GET') {
    const detail = getSessionDetail(decodeURIComponent(detailMatch[1]), config);
    if (!detail) {
      sendJson(res, 404, { error: 'sesion no encontrada' });
    } else {
      sendJson(res, 200, detail);
    }
    return;
  }

  if (detailMatch && req.method === 'DELETE') {
    try {
      const deleted = deleteSession(decodeURIComponent(detailMatch[1]), config);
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
      // ?force=1 (boton Actualizar) se salta la cache y lo recarga todo
      sendJson(res, 200, await getGithubOverview(config, { force: url.searchParams.get('force') === '1' }));
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  if (url.pathname === '/api/reviews' && req.method === 'GET') {
    try {
      sendJson(res, 200, getReviewActivity(config));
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
      sendJson(res, 200, await launchReview(config, repo, body.pr));
    } catch (err) {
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
});

server.listen(config.port, () => {
  console.log(`[klawMo] escuchando en http://localhost:${config.port}`);
  for (const source of config.sources) {
    console.log(`[klawMo] fuente "${source.label}": ${source.path}`);
  }
});
