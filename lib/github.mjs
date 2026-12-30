import fs from 'node:fs';
import { runGh } from './exec.mjs';
import { loadConfig, statePath } from './config.mjs';
import { issueWorktree } from './branches.mjs';

// Pestaña Repo: lo que tengo pendiente en GitHub en cada repo de "repos". Se usa el "gh" del
// mismo entorno que el repo (en WSL, el de la distro), asi que "@me" es esa sesion de gh.

const NO_BOTS = '-author:app/dependabot';
const PR_FIELDS = [
  'id', 'number', 'title', 'url', 'isDraft', 'author', 'createdAt', 'updatedAt',
  'reviewDecision', 'statusCheckRollup', 'headRefName', 'baseRefName', 'labels',
  'additions', 'deletions', 'changedFiles', 'reviewRequests', 'body', 'comments', 'reviews', 'latestReviews',
  'mergeStateStatus', 'headRefOid',
].join(',');

// Bots que comentan/revisan en casi todas las PRs: no cuentan para el color de la PR ni avisan.
// Por nombre (los conocidos) y, sobre todo, por lo que dice GitHub: en GraphQL los autores que
// son apps vienen como __typename "Bot" (p. ej. aikido-pr-checks), mientras que en la salida
// de "gh pr list" no hay forma de distinguirlos. Se van acumulando en knownBots (tambien entre
// cargas), y con ellos se recalcula la actividad y el color de review al final de cada carga.
// Los nombres conocidos salen de "github.bots" en config.json.
const { github: GITHUB } = loadConfig();
const BOT_NAMES = GITHUB.bots.map((b) => b.toLowerCase());
const knownBots = new Set();
export const isBotLogin = (login) => !!login
  && (/\[bot\]$/i.test(login) || BOT_NAMES.some((b) => login.toLowerCase().includes(b)) || knownBots.has(login));
const ISSUE_FIELDS = ['id', 'number', 'title', 'url', 'author', 'createdAt', 'updatedAt', 'labels', 'body', 'comments'].join(',');
// Para vigilar actividad en lo que me implica (y no sale en las columnas) basta con esto
const WATCH_PR_FIELDS = 'number,title,url,author,updatedAt,comments,reviews';
const WATCH_ISSUE_FIELDS = 'number,title,url,author,updatedAt,comments';

const FAILED_CONCLUSIONS = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);

// statusCheckRollup mezcla CheckRun (status + conclusion) y StatusContext (state).
function summarizeChecks(rollup = []) {
  const summary = { passed: 0, failed: 0, pending: 0, failedNames: [] };
  for (const check of rollup) {
    const name = check.name || check.context || '?';
    if (check.__typename === 'StatusContext') {
      if (check.state === 'SUCCESS') summary.passed++;
      else if (check.state === 'FAILURE' || check.state === 'ERROR') { summary.failed++; summary.failedNames.push(name); }
      else summary.pending++;
    } else if (check.status !== 'COMPLETED') {
      summary.pending++;
    } else if (FAILED_CONCLUSIONS.has(check.conclusion)) {
      summary.failed++;
      summary.failedNames.push(name);
    } else {
      summary.passed++; // SUCCESS, NEUTRAL, SKIPPED
    }
  }
  return summary;
}

// Comentarios + reviews (autor y fecha), tal cual vienen de gh: la actividad se calcula con
// ellos al final de la carga, cuando ya se sabe quien es bot.
function rawActivity(item) {
  return [
    ...(item.comments || []).map((c) => ({ author: c.author?.login, at: c.createdAt })),
    ...(item.reviews || []).map((r) => ({ author: r.author?.login, at: r.submittedAt })),
  ].filter((e) => e.at).sort((a, b) => a.at.localeCompare(b.at));
}

// Cuantos comentarios/reviews de personas hay y quien escribio el ultimo. Con esto el
// navegador sabe si hay comentarios nuevos y si son de otra persona (no avisar de los mios).
function activityFrom(events) {
  const human = events.filter((e) => !isBotLogin(e.author));
  const last = human[human.length - 1];
  return { count: human.length, lastAuthor: last?.author || null, lastAt: last?.at || null };
}

const isBot = (item) => /dependabot/i.test(item.author?.login || '');

// Color de la PR segun sus reviews (de personas, no bots, ni el propio autor):
//   changes   -> rojo: alguien ha pedido cambios
//   approved  -> verde: aprobada (o, si el repo no exige reviews y reviewDecision viene
//                vacio, al menos una aprobacion)
//   commented -> amarillo: solo comentarios, o aprobaciones que aun no bastan
//   none      -> sin reviews todavia
// Trabaja sobre la PR ya convertida (toPr): se recalcula al final de la carga con los bots.
function reviewState(pr) {
  const decision = pr.reviewDecision || null; // gh devuelve "" cuando el repo no exige reviews
  const humans = pr.latestReviews.filter((r) => !isBotLogin(r.author) && r.author !== pr.author);
  const approvals = humans.filter((r) => r.state === 'APPROVED').length;
  let state = 'none';
  if (decision === 'CHANGES_REQUESTED' || humans.some((r) => r.state === 'CHANGES_REQUESTED')) state = 'changes';
  else if (decision === 'APPROVED' || (approvals > 0 && !decision)) state = 'approved';
  else if (approvals > 0 || humans.some((r) => r.state === 'COMMENTED')) state = 'commented';
  return { state, approvals, rerequested: rerequestedAfterChanges(pr) };
}

// Quien pidio cambios y ya tiene la review pedida otra vez (el autor ha movido ficha). Se mira el
// historial completo: al volver a pedirle review, GitHub lo quita de latestReviews.
function rerequestedAfterChanges(pr) {
  const pending = new Set(pr.pendingReviewers || []);
  return [...pending].filter((who) => {
    const decisive = (pr.allReviews || []).filter((r) => r.author === who && r.state !== 'COMMENTED' && r.state !== 'PENDING');
    return decisive[decisive.length - 1]?.state === 'CHANGES_REQUESTED';
  });
}

// Mi review en la PR. No vale latestReviews: cuando el autor te vuelve a pedir review, GitHub te
// quita de ahi (y la re-review parecia una review nueva). Se mira el historial completo y, como
// hace GitHub, un comentario posterior no anula una aprobacion o unos cambios pedidos.
function myReviewOf(pr, me) {
  const mine = (pr.allReviews || []).filter((r) => r.author === me && r.state !== 'PENDING');
  const decisive = mine.filter((r) => r.state !== 'COMMENTED');
  return (decisive[decisive.length - 1] || mine[mine.length - 1])?.state || null;
}

// Veredicto del bot que revisa las PRs en la CI ("github.reviewBots"): su ultima review, aparte de
// las de personas. stale: es de un commit anterior al ultimo (el bot aun no ha mirado lo nuevo)
const REVIEW_BOTS = GITHUB.reviewBots.map((b) => b.toLowerCase());
function botReviewOf(pr) {
  if (REVIEW_BOTS.length === 0) return null;
  const isReviewBot = (name) => REVIEW_BOTS.some((b) => (name || '').toLowerCase().includes(b));
  const last = (pr.reviews || []).filter((r) => r.state !== 'PENDING' && isReviewBot(r.author?.login)).at(-1);
  if (!last) return null;
  return {
    author: last.author.login,
    state: last.state, // APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED
    at: last.submittedAt || null,
    stale: !!(last.commit?.oid && pr.headRefOid && last.commit.oid !== pr.headRefOid),
  };
}

// Etiqueta de riesgo ("github.riskLabelPrefix" + nivel, p. ej. "risk:high"): el nivel, o null
const RISK_PREFIX = GITHUB.riskLabelPrefix?.toLowerCase() || null;
function riskOf(labels = []) {
  if (!RISK_PREFIX) return null;
  const label = labels.map((l) => l.name || '').find((n) => n.toLowerCase().startsWith(RISK_PREFIX));
  return label ? label.slice(RISK_PREFIX.length).trim() || null : null;
}

function toPr(pr) {
  const item = {
    kind: 'pr',
    id: pr.id,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    isDraft: pr.isDraft,
    author: pr.author?.login || '?',
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    reviewDecision: pr.reviewDecision || null,
    // si GitHub deja mergearla ya: CLEAN (si), BLOCKED (falta aprobacion/checks), DIRTY (conflictos),
    // BEHIND (rama por detras), UNSTABLE (checks no obligatorios fallando: se puede), UNKNOWN...
    mergeState: pr.mergeStateStatus || null,
    latestReviews: (pr.latestReviews || []).map((r) => ({ author: r.author?.login || '?', state: r.state })),
    // todas las reviews (en orden): para saber cual fue la mia aunque me hayan vuelto a pedir
    // review. No viaja al navegador
    allReviews: (pr.reviews || []).map((r) => ({ author: r.author?.login || '?', state: r.state })),
    checks: summarizeChecks(pr.statusCheckRollup),
    head: pr.headRefName,
    base: pr.baseRefName,
    labels: (pr.labels || []).map((l) => l.name),
    risk: riskOf(pr.labels),
    botReview: botReviewOf(pr),
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    pendingReviewers: (pr.reviewRequests || []).map((r) => r.login || r.name || r.slug).filter(Boolean),
    events: rawActivity(pr),
    body: pr.body || '',
    bodyHtml: null,
    timeline: null,
    threads: null,
    linkedIssues: [], // se rellena con el detalle (GraphQL)
  };
  return finalize(item); // valor provisional; se recalcula al final de la carga
}

// Actividad y color de review con los bots conocidos hasta ahora. Se llama al convertir y
// otra vez al final de la carga (cuando la llamada GraphQL ha podido descubrir bots nuevos).
function finalize(item) {
  item.activity = activityFrom(item.events);
  if (item.kind === 'pr' && item.latestReviews) item.review = reviewState(item);
  return item;
}

function toIssue(issue) {
  const item = {
    kind: 'issue',
    // issueType, parent y subIssues se rellenan con el detalle (GraphQL): gh issue list no los expone
    issueType: null,
    parent: null,
    subIssues: null,
    id: issue.id,
    number: issue.number,
    title: issue.title,
    url: issue.url,
    author: issue.author?.login || '?',
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    labels: (issue.labels || []).map((l) => l.name),
    risk: riskOf(issue.labels),
    blockedBy: [], // issues abiertas que la bloquean (dependencias): se rellena con el detalle
    events: rawActivity(issue),
    body: issue.body || '',
    bodyHtml: null,
    timeline: null,
    threads: null,
  };
  return finalize(item);
}

function toWatched(kind) {
  return (item) => finalize({ kind, number: item.number, title: item.title, url: item.url, events: rawActivity(item) });
}

export async function ghJson(repoPath, args) {
  return JSON.parse(await runGh(repoPath, args));
}

// Cada seccion falla por su cuenta (p. ej. un timeout de red en una sola busqueda) sin
// tumbar a las demas: devuelve { items } o { items: [], error }.
// Los fallos pasajeros de GitHub (502/503/504: tardo demasiado y corto) se reintentan una vez.
const TRANSIENT_RE = /\b50[234]\b|gateway|timed? ?out|ETIMEDOUT|ECONNRESET/i;
async function section(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return { items: await fn() };
    } catch (err) {
      const msg = String(err.stderr || err.message || err).trim().split('\n')[0];
      if (attempt === 0 && TRANSIENT_RE.test(msg)) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      return { items: [], error: msg };
    }
  }
}

// Descripcion y conversacion tal cual las pinta GitHub (bodyHTML: ya sanitizado por GitHub,
// con enlaces a issues, menciones, listas de tareas...): comentarios, reviews con su estado y
// los hilos de comentarios en el codigo. Una sola llamada GraphQL por repo para todo.
const NODE_ID_RE = /^[A-Za-z0-9_=-]+$/;
const AUTHOR = 'author { __typename login avatarUrl(size: 64) }';
const COMMENT = `${AUTHOR} createdAt bodyHTML url`;
// Status de una issue en el tablero de Projects (New, Ready, Blocked, In review...). El nombre del
// campo es "github.statusField" en config.json (JSON.stringify: va dentro de la consulta)
export const STATUS = `projectItems(first: 5) { nodes { fieldValueByName(name: ${JSON.stringify(GITHUB.statusField)}) {
  ... on ProjectV2ItemFieldSingleSelectValue { name } } } }`;
// Dependencias de GitHub ("bloqueada por"): solo si "github.blockedByDependencies"
export const BLOCKERS = GITHUB.blockedByDependencies ? 'blockedBy(first: 10) { nodes { number title url state } }' : '';
const DETAILS_QUERY = (ids) => `query { nodes(ids: [${ids.map((id) => `"${id}"`).join(',')}]) {
  ... on PullRequest {
    id bodyHTML
    comments(last: 40) { nodes { ${COMMENT} } }
    reviews(last: 40) { nodes { id ${AUTHOR} state submittedAt bodyHTML url } }
    reviewThreads(last: 50) { nodes { isResolved isOutdated path line
      comments(first: 20) { nodes { ${COMMENT} diffHunk pullRequestReview { id } } } } }
    commits(last: 30) { nodes { commit { abbreviatedOid messageHeadline committedDate url
      author { name user { login } } statusCheckRollup { state } } } }
    closingIssuesReferences(first: 5) { nodes { number title url state issueType { name } ${STATUS} ${BLOCKERS}
      parent { number title url state issueType { name } ${STATUS} ${BLOCKERS} } } }
  }
  ... on Issue {
    id bodyHTML
    issueType { name }
    parent { number title url state issueType { name } }
    subIssuesSummary { total completed }
    ${BLOCKERS}
    comments(last: 40) { nodes { ${COMMENT} } }
  }
} }`;

const avatar = (n) => n.author?.avatarUrl || null;
function login(n) {
  const name = n.author?.login || 'ghost';
  if (n.author?.__typename === 'Bot') knownBots.add(name);
  return name;
}
const bot = (n) => isBotLogin(n.author?.login);

function toTimeline(node) {
  const comments = (node.comments?.nodes || []).map((c) => ({ type: 'comment', author: login(c), bot: bot(c), avatar: avatar(c), at: c.createdAt, html: c.bodyHTML, url: c.url }));
  // Se incluyen tambien las reviews "COMMENTED" sin texto: son el envoltorio de los
  // comentarios en el codigo, que el navegador cuelga de ellas (si no tienen ni texto ni
  // hilos, no se pintan)
  const reviews = (node.reviews?.nodes || [])
    .filter((r) => r.state !== 'PENDING')
    .map((r) => ({ type: 'review', id: r.id, state: r.state, author: login(r), bot: bot(r), avatar: avatar(r), at: r.submittedAt, html: r.bodyHTML, url: r.url }));
  return [...comments, ...reviews].filter((e) => e.at).sort((a, b) => a.at.localeCompare(b.at));
}

// Ultimas lineas del diff alrededor del comentario: lo justo para saber a que codigo se refiere
const DIFF_CONTEXT_LINES = 8;
function trimHunk(hunk) {
  if (!hunk) return null;
  const lines = hunk.split('\n').filter((l) => !l.startsWith('@@'));
  return lines.slice(-DIFF_CONTEXT_LINES).join('\n');
}

function toThreads(node) {
  return (node.reviewThreads?.nodes || []).map((t) => {
    const nodes = t.comments?.nodes || [];
    return {
      path: t.path,
      line: t.line,
      resolved: t.isResolved,
      outdated: t.isOutdated,
      // review en la que se abrio el hilo: el navegador lo cuelga de ella en la linea de tiempo
      reviewId: nodes[0]?.pullRequestReview?.id || null,
      diff: trimHunk(nodes[0]?.diffHunk),
      comments: nodes.map((c) => ({ author: login(c), bot: bot(c), avatar: avatar(c), at: c.createdAt, html: c.bodyHTML, url: c.url })),
    };
  });
}

// Issues que cierra la PR ("Fixes #123", "Resolves #123"... enlazadas por GitHub) con su Status en
// el tablero de Projects (New, Ready, Blocked, In review...), y lo mismo de su padre (p. ej. el use
// case de una task). Si la issue o su padre estan en "Blocked" (o lo que diga
// "github.blockedStatuses"), o con "github.blockedByDependencies" tienen alguna issue abierta en
// "bloqueada por", la PR esta bloqueada y el navegador lo marca en la tarjeta.
const BLOCKED_STATUSES = new Set(GITHUB.blockedStatuses.map((s) => s.toLowerCase()));

// Las issues abiertas que bloquean a esta (las cerradas ya no bloquean)
const openBlockers = (node) => (node.blockedBy?.nodes || [])
  .filter((b) => b && b.state === 'OPEN')
  .map((b) => ({ number: b.number, title: b.title, url: b.url }));

export function issueRef(i) {
  const statuses = (i.projectItems?.nodes || []).map((p) => p.fieldValueByName?.name).filter(Boolean);
  const blockedStatus = statuses.find((s) => BLOCKED_STATUSES.has(s.toLowerCase())) || null;
  const blockedBy = openBlockers(i);
  return {
    number: i.number,
    title: i.title,
    url: i.url,
    state: i.state,
    type: i.issueType?.name || null,
    status: statuses[0] || null,
    blockedStatus, // el Status que la bloquea, o null
    blockedBy, // issues abiertas en "bloqueada por"
    blocked: !!blockedStatus || blockedBy.length > 0,
  };
}

function toLinkedIssues(node) {
  return (node.closingIssuesReferences?.nodes || []).map((i) => ({
    ...issueRef(i),
    parent: i.parent ? issueRef(i.parent) : null,
  }));
}

// Ultimos commits de la PR con el resultado de sus checks, como en GitHub: success (✓),
// failure (✗), pending (en marcha) o null (sin checks). La ventana los intercala con los
// comentarios y reviews, para ver si despues de pedir cambios se ha subido algo. La fecha es la
// del committer: un rebase la actualiza, asi que cuenta como nuevo.
const COMMIT_CHECKS = { SUCCESS: 'success', FAILURE: 'failure', ERROR: 'failure', PENDING: 'pending', EXPECTED: 'pending' };

function toCommits(node) {
  return (node.commits?.nodes || []).map(({ commit: c }) => ({
    oid: c.abbreviatedOid,
    headline: c.messageHeadline,
    at: c.committedDate,
    url: c.url,
    author: c.author?.user?.login || c.author?.name || null,
    checks: COMMIT_CHECKS[c.statusCheckRollup?.state] || null,
  }));
}

async function attachDetails(repoPath, items) {
  const ids = [...new Set(items.map((i) => i.id).filter((id) => id && NODE_ID_RE.test(id)))];
  if (ids.length === 0) return;
  try {
    const out = await ghJson(repoPath, ['api', 'graphql', '-f', `query=${DETAILS_QUERY(ids)}`]);
    const byId = new Map(out.data.nodes.filter(Boolean).map((n) => [n.id, n]));
    for (const item of items) {
      const node = byId.get(item.id);
      if (!node) continue;
      item.bodyHtml = node.bodyHTML ?? null;
      if (item.kind === 'issue') {
        item.issueType = node.issueType?.name || null; // Task, Use Case, Concern...
        // sub-issues de GitHub: para agrupar cada task bajo su use case en el tablero
        const p = node.parent;
        item.parent = p ? { number: p.number, title: p.title, url: p.url, state: p.state, type: p.issueType?.name || null } : null;
        const subs = node.subIssuesSummary;
        item.subIssues = subs?.total ? { total: subs.total, completed: subs.completed } : null;
        item.blockedBy = openBlockers(node);
      }
      item.timeline = toTimeline(node);
      item.threads = node.reviewThreads ? toThreads(node) : null;
      if (item.kind === 'pr') {
        item.linkedIssues = toLinkedIssues(node);
        item.commits = toCommits(node);
      }
    }
  } catch (err) {
    // sin detalle el navegador ensena el texto plano: no merece tumbar la pestaña
    console.warn(`[klawMo] no se pudo pedir el detalle (descripciones/comentarios): ${String(err.message).split('\n')[0]}`);
  }
}

const meByRepo = new Map();
async function whoAmI(repoPath) {
  if (!meByRepo.has(repoPath)) meByRepo.set(repoPath, (await runGh(repoPath, ['api', 'user', '--jq', '.login'])).trim());
  return meByRepo.get(repoPath);
}

// Como se mergea en cada repo (lo que tenga configurado en GitHub): metodo por defecto y si borra
// la rama al mergear. Para la confirmacion del navegador y para el propio merge
const mergeByRepo = new Map();
export async function mergeSettings(repoPath) {
  if (!mergeByRepo.has(repoPath)) {
    const r = JSON.parse(await runGh(repoPath, ['repo', 'view', '--json', 'viewerDefaultMergeMethod,deleteBranchOnMerge,squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed']));
    const allowed = { SQUASH: r.squashMergeAllowed, MERGE: r.mergeCommitAllowed, REBASE: r.rebaseMergeAllowed };
    const method = allowed[r.viewerDefaultMergeMethod] ? r.viewerDefaultMergeMethod : Object.keys(allowed).find((m) => allowed[m]) || 'MERGE';
    mergeByRepo.set(repoPath, { method, deleteBranch: !!r.deleteBranchOnMerge });
  }
  return mergeByRepo.get(repoPath);
}

// ---- PRs apiladas ----
// Una PR esta apilada si su rama base es la de otra PR abierta (del mismo repo: la rama de un fork
// puede llamarse igual y no es la misma). Se miran todas las abiertas y no solo las del tablero: la
// de debajo puede ser de otra persona. Devuelve solo las que estan en alguna pila, con el numero de
// la que tienen debajo (parent) o null si son la primera.
async function stackedPrs(repo) {
  const [owner, name] = (await nameWithOwner(repo.path)).split('/');
  const open = [];
  let after = null;
  do {
    const { data } = await ghJson(repo.path, ['api', 'graphql', '-f', `query=query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
      pullRequests(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: ASC }${after ? `, after: ${JSON.stringify(after)}` : ''}) {
        pageInfo { hasNextPage endCursor }
        nodes { number title url isDraft headRefName baseRefName isCrossRepository reviewDecision author { login }
          latestOpinionatedReviews(first: 10) { nodes { state author { __typename login } } } } } } }`]);
    const page = data.repository.pullRequests;
    open.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);

  // dos PRs desde la misma rama: cuenta la mas nueva
  const byHead = new Map(open.filter((p) => !p.isCrossRepository).map((p) => [p.headRefName, p.number]));
  const parentOf = (p) => { const n = byHead.get(p.baseRefName); return n === undefined || n === p.number ? null : n; };
  const parents = new Set(open.map(parentOf));
  return open.filter((p) => parentOf(p) !== null || parents.has(p.number)).map((p) => {
    // el mismo criterio que el color de las tarjetas: solo personas
    const humans = (p.latestOpinionatedReviews?.nodes || []).filter((r) => r.author?.__typename !== 'Bot' && !isBotLogin(r.author?.login));
    const has = (state) => p.reviewDecision === state || humans.some((r) => r.state === state);
    const approved = p.reviewDecision ? p.reviewDecision === 'APPROVED' : has('APPROVED');
    return {
      number: p.number, title: p.title, url: p.url, isDraft: p.isDraft, author: p.author?.login || '?',
      base: p.baseRefName, parent: parentOf(p), review: has('CHANGES_REQUESTED') ? 'changes' : approved ? 'approved' : null,
    };
  });
}

const byUpdatedDesc = (a, b) => b.updatedAt.localeCompare(a.updatedAt);

async function repoOverview(repo) {
  const prList = (search, extra = [], fields = PR_FIELDS) =>
    ghJson(repo.path, ['pr', 'list', '--limit', '50', '--json', fields, ...extra, ...(search ? ['--search', search] : [])]);
  const issueList = (extra, fields = ISSUE_FIELDS) =>
    ghJson(repo.path, ['issue', 'list', '--limit', '50', '--json', fields, ...extra]);

  const [me, merge, reviewRequested, myPrs, reviewedRaw, commentedRaw, assignedIssues, assignedPrs, watchPrs, watchIssues, stacks] = await Promise.all([
    whoAmI(repo.path).catch(() => null),
    mergeSettings(repo.path).catch(() => null),
    section(async () => (await prList(`review-requested:@me ${NO_BOTS}`)).filter((p) => !isBot(p)).map(toPr).sort(byUpdatedDesc)),
    section(async () => {
      const prs = (await prList(null, ['--author', '@me'])).map(toPr);
      // primero las que tienen cambios pedidos: son las que me toca mover a mi
      const rank = (p) => (p.review.state === 'changes' ? 0 : 1);
      return prs.sort((a, b) => rank(a) - rank(b) || byUpdatedDesc(a, b));
    }),
    // PRs abiertas de otros que ya he revisado: por si me han contestado o han cambiado algo
    section(async () => (await prList(`reviewed-by:@me -author:@me ${NO_BOTS}`)).filter((p) => !isBot(p)).map(toPr).sort(byUpdatedDesc)),
    // ...y en las que solo he comentado (sin review): tambien van en "Revisadas por mi"
    section(async () => (await prList(`commenter:@me -author:@me ${NO_BOTS}`)).filter((p) => !isBot(p)).map(toPr)),
    section(async () => (await issueList(['--assignee', '@me'])).filter((i) => !isBot(i)).map(toIssue)),
    section(async () => (await prList(NO_BOTS, ['--assignee', '@me'])).filter((p) => !isBot(p)).map(toPr)),
    // "involves:@me" = soy autor, asignado, mencionado o he comentado: no sale en las
    // columnas, solo sirve para avisar de comentarios nuevos en cosas en las que participo
    section(async () => (await prList(`involves:@me ${NO_BOTS}`, [], WATCH_PR_FIELDS)).filter((p) => !isBot(p)).map(toWatched('pr'))),
    section(async () => (await issueList(['--search', 'involves:@me'], WATCH_ISSUE_FIELDS)).filter((i) => !isBot(i)).map(toWatched('issue'))),
    section(() => stackedPrs(repo)),
  ]);

  // "Asignado a mi" = issues + PRs asignadas, sin repetir las mias (ya salen en "Mis PRs")
  const mine = new Set(myPrs.items.map((p) => p.number));
  const assigned = {
    items: [...assignedIssues.items, ...assignedPrs.items.filter((p) => !mine.has(p.number))].sort(byUpdatedDesc),
    error: [assignedIssues.error, assignedPrs.error].filter(Boolean).join(' · ') || undefined,
  };

  // mi ultima review en cada PR, para ensenarla en la tarjeta
  for (const pr of [...reviewRequested.items, ...reviewedRaw.items]) {
    pr.myReview = myReviewOf(pr, me);
  }
  // Re-review: me piden review de una que ya revise (p. ej. tras pedir cambios). No va en
  // "Me piden review" (eso es para las nuevas) sino en "Revisadas por mi", marcada como que
  // me toca. Si la busqueda reviewed-by tambien la trae, se usa esta copia (la marcada).
  const reReviews = reviewRequested.items.filter((p) => p.myReview);
  for (const pr of reReviews) pr.reReview = true;
  const reReviewNumbers = new Set(reReviews.map((p) => p.number));
  reviewRequested.items = reviewRequested.items.filter((p) => !reReviewNumbers.has(p.number));
  // Las que solo he comentado se suman a las revisadas, salvo que ya esten (revisadas o re-review)
  // o que me pidan review y aun no la haya hecho: esas siguen en "Me piden review"
  const inReviewed = new Set([...reReviewNumbers, ...reviewedRaw.items.map((p) => p.number)]);
  const requestedNumbers = new Set(reviewRequested.items.map((p) => p.number));
  const commentedOnly = commentedRaw.items.filter((p) => !inReviewed.has(p.number) && !requestedNumbers.has(p.number));
  for (const pr of commentedOnly) pr.myReview = 'COMMENTED'; // "tú 💬" en la tarjeta
  const reviewed = {
    items: [...reReviews, ...[...reviewedRaw.items.filter((p) => !reReviewNumbers.has(p.number)), ...commentedOnly].sort(byUpdatedDesc)],
    error: [reviewedRaw.error, commentedRaw.error].filter(Boolean).join(' · ') || undefined,
  };

  await attachDetails(repo.path, [...reviewRequested.items, ...myPrs.items, ...reviewed.items, ...assigned.items]);

  // La llamada GraphQL puede haber descubierto bots nuevos (autores __typename "Bot"): se
  // recalculan actividad y color de review sin ellos, y se reordenan mis PRs por si alguna
  // estaba "con cambios" solo por un bot. El crudo (events) no viaja al navegador.
  const watching = [...watchPrs.items, ...watchIssues.items];
  const all = [...reviewRequested.items, ...myPrs.items, ...reviewed.items, ...assigned.items, ...watching];
  for (const item of all) {
    if (!item.events) continue;
    finalize(item);
    delete item.events;
    delete item.allReviews;
  }
  // issues asignadas sin worktree local: se pueden empezar con /resolve-task (boton ▶)
  for (const item of assigned.items) {
    if (item.kind !== 'issue') continue;
    try { item.hasWorktree = !!issueWorktree(repo, item.number); } catch { item.hasWorktree = null; }
  }
  const rank = (p) => (p.review.state === 'changes' ? 0 : 1);
  myPrs.items.sort((a, b) => rank(a) - rank(b) || byUpdatedDesc(a, b));

  return {
    repoLabel: repo.label,
    me,
    merge,
    reviewRequested,
    myPrs,
    reviewed,
    assigned,
    watching,
    stacks,
  };
}

// ---- Cache con comprobacion ligera ----
// El navegador pregunta cada 30 s. Recargarlo todo cada vez (8 llamadas a gh, ~6 s y bastante
// cupo de la API de GitHub) seria excesivo, asi que primero se hace UNA consulta barata (1 punto
// de la API) con el numero y la fecha de actualizacion de todo lo que me implica. Solo si eso
// cambia, o la ultima carga completa tiene mas de 5 min (el estado de los checks no cambia la
// fecha de la PR), se rehace la carga completa; si no, se devuelve la anterior.

const FULL_MAX_AGE_MS = 5 * 60 * 1000;
const cache = new Map(); // repo.label -> { data, signature, fullAt, checkedAt, inflight, fromDisk }
// una comprobacion recien hecha vale para la peticion que llega justo despues (la del reintento)
const RECHECK_MS = 5000;

// ---- La ultima carga, guardada en disco ----
// La primera carga completa tarda (~10 s: varias busquedas a GitHub). Para no esperarla en cada
// arranque, cada carga buena se guarda en .klawmo/github-cache.json. Al arrancar se
// contesta al momento con lo guardado, marcado como "stale", mientras se actualiza por detras;
// la pagina vuelve a preguntar a los pocos segundos y ya recibe lo nuevo. Lo mismo cuando la
// pagina se abre (fast): si el servidor ya tiene algo en memoria, se pinta sin esperar a GitHub.
const CACHE_FILE = statePath('github-cache.json', 'github-cache.json');
try {
  for (const [label, saved] of Object.entries(JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')))) {
    if (saved?.data) cache.set(label, { data: saved.data, signature: saved.signature, fullAt: saved.fullAt, fromDisk: true });
  }
} catch {
  // primera vez o fichero roto: se carga de GitHub como siempre
}

function saveCache() {
  const out = {};
  for (const [label, entry] of cache) if (entry.data) out[label] = { data: entry.data, signature: entry.signature, fullAt: entry.fullAt };
  fs.promises.writeFile(CACHE_FILE, JSON.stringify(out)).catch(() => { /* solo se pierde el atajo */ });
}

const nwoByRepo = new Map();
async function nameWithOwner(repoPath) {
  if (!nwoByRepo.has(repoPath)) {
    nwoByRepo.set(repoPath, (await runGh(repoPath, ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'])).trim());
  }
  return nwoByRepo.get(repoPath);
}

async function changeSignature(repo) {
  const [me, nwo] = await Promise.all([whoAmI(repo.path), nameWithOwner(repo.path)]);
  const search = (alias, filter) =>
    `${alias}: search(query: ${JSON.stringify(`repo:${nwo} is:open ${filter}`)}, type: ISSUE, first: 100) { ...f }`;
  const query = `query {
    ${search('involves', `involves:${me}`)}
    ${search('requested', `is:pr review-requested:${me}`)}
    ${search('reviewed', `is:pr reviewed-by:${me}`)}
  }
  fragment f on SearchResultItemConnection { issueCount nodes { ... on PullRequest { number updatedAt } ... on Issue { number updatedAt } } }`;
  const { data } = await ghJson(repo.path, ['api', 'graphql', '-f', `query=${query}`]);
  return ['involves', 'requested', 'reviewed']
    .map((k) => `${k}:${data[k].issueCount}:${data[k].nodes.map((n) => `${n.number}@${n.updatedAt}`).sort().join(',')}`)
    .join('|');
}

async function cachedOverview(repo, force, fast) {
  if (!cache.has(repo.label)) cache.set(repo.label, {});
  const entry = cache.get(repo.label);
  if (!force && entry.data && !entry.fromDisk && Date.now() - entry.checkedAt < RECHECK_MS) return entry.data;
  // recien arrancado o pagina recien abierta: lo que haya, al momento, y a actualizarlo por detras
  if ((entry.fromDisk || fast) && entry.data && !force) {
    revalidate(repo, entry, false).catch(() => { /* se reintenta en la siguiente peticion */ });
    return { ...entry.data, stale: true };
  }
  return revalidate(repo, entry, force);
}

function revalidate(repo, entry, force) {
  // si llegan dos peticiones a la vez (pestaña + temporizador) comparten la misma carga
  if (entry.inflight) return entry.inflight;
  entry.inflight = (async () => {
    try {
      let signature = null;
      try {
        signature = await changeSignature(repo);
      } catch (err) {
        console.warn(`[klawMo] comprobación rápida de "${repo.label}" fallida, se recarga todo: ${String(err.message).split('\n')[0]}`);
      }
      const stillFresh = !force && entry.data && signature && signature === entry.signature
        && Date.now() - entry.fullAt < FULL_MAX_AGE_MS
        && entry.data.stacks; // una copia guardada antes de que hubiera pilas no vale como reciente
      if (stillFresh) {
        Object.assign(entry, { fromDisk: false, checkedAt: Date.now() });
        return entry.data;
      }

      const data = await repoOverview(repo);
      // una carga con alguna seccion fallida (p. ej. timeout de red) no se da por buena:
      // sin firma, la siguiente comprobacion vuelve a cargar todo
      const failed = ['reviewRequested', 'myPrs', 'reviewed', 'assigned', 'stacks'].some((k) => data[k].error);
      // la columna que falla no se queda vacia: se ensena lo de la carga anterior, avisando
      for (const k of ['reviewRequested', 'myPrs', 'reviewed', 'assigned', 'watching', 'stacks']) {
        const prev = entry.data?.[k];
        if (data[k]?.error && prev?.items?.length) data[k] = { ...data[k], items: prev.items, error: `${data[k].error} (se ve lo de la carga anterior)` };
      }
      Object.assign(entry, { data, signature: failed ? null : signature, fullAt: Date.now(), checkedAt: Date.now(), fromDisk: false });
      if (!failed) saveCache();
      return data;
    } finally {
      entry.inflight = null;
    }
  })();
  return entry.inflight;
}

// ---- Arbol de issues (ver issue-tree.mjs) ----

// Mis issues asignadas, de la ultima carga del tablero
export async function assignedIssues(repo) {
  const { assigned } = await cachedOverview(repo, false, true);
  return assigned.items.filter((i) => i.kind === 'issue' && NODE_ID_RE.test(i.id));
}

// Cuando fue la ultima carga completa del tablero (algo mio cambio, o pasaron 5 min)
export const overviewLoadedAt = (repo) => cache.get(repo.label)?.fullAt || 0;

// Issues sueltas con el mismo detalle que las del tablero: las del arbol que no estan en "Asignado
// a mi" (de otros, sin asignar o cerradas). Los datos y el detalle se piden a la vez
export async function issueDetails(repo, ids) {
  if (!ids.length) return [];
  const details = ids.map((id) => ({ id, kind: 'issue' }));
  const [{ data }] = await Promise.all([
    ghJson(repo.path, ['api', 'graphql', '-f', `query=query { nodes(ids: [${ids.map((id) => JSON.stringify(id)).join(',')}]) { ... on Issue {
      id number title url state createdAt updatedAt body author { login } labels(first: 20) { nodes { name } }
      comments(last: 40) { nodes { author { login } createdAt } } } } }`]),
    attachDetails(repo.path, details),
  ]);
  const byId = new Map(details.map((d) => [d.id, d]));
  return data.nodes.filter((n) => n?.id).map((n) => {
    const item = finalize({ ...toIssue({ ...n, labels: n.labels.nodes, comments: n.comments.nodes }), state: n.state, ...byId.get(n.id) });
    delete item.events;
    return item;
  });
}

// Cada repo lleva tambien la lista de bots de config.json: el navegador la usa para no contar
// como personas a los autores que no vienen marcados como bot (y no se guarda en la cache)
export async function getGithubOverview(config, { force = false, fast = false } = {}) {
  const repos = await Promise.all((config.repos || []).map((repo) => cachedOverview(repo, force, fast)));
  // y como se apilan las issues en el tablero ("github.hierarchy")
  return repos.map((data) => ({ ...data, bots: GITHUB.bots, hierarchy: GITHUB.hierarchy }));
}
