import { runGh } from './exec.mjs';

// Pestaña Repo: lo que tengo pendiente en GitHub en cada repo de "repos". Se usa el "gh" del
// mismo entorno que el repo (en WSL, el de la distro), asi que "@me" es esa sesion de gh.

const NO_BOTS = '-author:app/dependabot';
const PR_FIELDS = [
  'id', 'number', 'title', 'url', 'isDraft', 'author', 'createdAt', 'updatedAt',
  'reviewDecision', 'statusCheckRollup', 'headRefName', 'baseRefName', 'labels',
  'additions', 'deletions', 'changedFiles', 'reviewRequests', 'body', 'comments', 'reviews', 'latestReviews',
].join(',');

// Bots que comentan/revisan en casi todas las PRs: no cuentan para el color de la PR ni avisan.
const BOT_RE =/\[bot\]$|copilot|dependabot|github-actions/i;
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

// Comentarios + reviews: cuantos hay y quien escribio el ultimo. Con esto el navegador sabe
// si hay comentarios nuevos y si son de otra persona (no avisar de los mios propios).
function summarizeActivity(item) {
  const events = [
    ...(item.comments || []).map((c) => ({ author: c.author?.login, at: c.createdAt })),
    ...(item.reviews || []).map((r) => ({ author: r.author?.login, at: r.submittedAt })),
  ].filter((e) => e.at);
  events.sort((a, b) => a.at.localeCompare(b.at));
  const last = events[events.length - 1];
  return { count: events.length, lastAuthor: last?.author || null, lastAt: last?.at || null };
}

const isBot = (item) => /dependabot/i.test(item.author?.login || '');

// Color de la PR segun sus reviews (de personas, no bots, ni el propio autor):
//   changes   -> rojo: alguien ha pedido cambios
//   approved  -> verde: aprobada (o, si el repo no exige reviews y reviewDecision viene
//                vacio, al menos una aprobacion)
//   commented -> amarillo: solo comentarios, o aprobaciones que aun no bastan
//   none      -> sin reviews todavia
function reviewState(pr) {
  const decision = pr.reviewDecision || null; // gh devuelve "" cuando el repo no exige reviews
  const humans = (pr.latestReviews || []).filter((r) => {
    const login = r.author?.login || '';
    return !BOT_RE.test(login) && login !== pr.author?.login;
  });
  const approvals = humans.filter((r) => r.state === 'APPROVED').length;
  let state = 'none';
  if (decision === 'CHANGES_REQUESTED' || humans.some((r) => r.state === 'CHANGES_REQUESTED')) state = 'changes';
  else if (decision === 'APPROVED' || (approvals > 0 && !decision)) state = 'approved';
  else if (approvals > 0 || humans.some((r) => r.state === 'COMMENTED')) state = 'commented';
  return { state, approvals };
}

function toPr(pr) {
  return {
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
    review: reviewState(pr),
    latestReviews: (pr.latestReviews || []).map((r) => ({ author: r.author?.login || '?', state: r.state })),
    checks: summarizeChecks(pr.statusCheckRollup),
    head: pr.headRefName,
    base: pr.baseRefName,
    labels: (pr.labels || []).map((l) => l.name),
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    pendingReviewers: (pr.reviewRequests || []).map((r) => r.login || r.name || r.slug).filter(Boolean),
    activity: summarizeActivity(pr),
    body: pr.body || '',
    bodyHtml: null,
    timeline: null,
    threads: null,
  };
}

function toIssue(issue) {
  return {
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
    activity: summarizeActivity(issue),
    body: issue.body || '',
    bodyHtml: null,
    timeline: null,
    threads: null,
  };
}

function toWatched(kind) {
  return (item) => ({ kind, number: item.number, title: item.title, url: item.url, activity: summarizeActivity(item) });
}

async function ghJson(repoPath, args) {
  return JSON.parse(await runGh(repoPath, args));
}

// Cada seccion falla por su cuenta (p. ej. un timeout de red en una sola busqueda) sin
// tumbar a las demas: devuelve { items } o { items: [], error }.
async function section(fn) {
  try {
    return { items: await fn() };
  } catch (err) {
    const msg = String(err.stderr || err.message || err).trim().split('\n')[0];
    return { items: [], error: msg };
  }
}

// Descripcion y conversacion tal cual las pinta GitHub (bodyHTML: ya sanitizado por GitHub,
// con enlaces a issues, menciones, listas de tareas...): comentarios, reviews con su estado y
// los hilos de comentarios en el codigo. Una sola llamada GraphQL por repo para todo.
const NODE_ID_RE = /^[A-Za-z0-9_=-]+$/;
const AUTHOR = 'author { login }';
const COMMENT = `${AUTHOR} createdAt bodyHTML url`;
const DETAILS_QUERY = (ids) => `query { nodes(ids: [${ids.map((id) => `"${id}"`).join(',')}]) {
  ... on PullRequest {
    id bodyHTML
    comments(last: 40) { nodes { ${COMMENT} } }
    reviews(last: 40) { nodes { ${AUTHOR} state submittedAt bodyHTML url } }
    reviewThreads(last: 50) { nodes { isResolved isOutdated path line comments(first: 20) { nodes { ${COMMENT} } } } }
  }
  ... on Issue {
    id bodyHTML
    issueType { name }
    parent { number title url state issueType { name } }
    subIssuesSummary { total completed }
    comments(last: 40) { nodes { ${COMMENT} } }
  }
} }`;

const login = (n) => n.author?.login || 'ghost';

function toTimeline(node) {
  const comments = (node.comments?.nodes || []).map((c) => ({ type: 'comment', author: login(c), at: c.createdAt, html: c.bodyHTML, url: c.url }));
  // reviews "COMMENTED" sin texto son solo el envoltorio de comentarios en el codigo: esos
  // salen en sus hilos, aqui serian una entrada vacia
  const reviews = (node.reviews?.nodes || [])
    .filter((r) => r.state !== 'PENDING' && (r.state !== 'COMMENTED' || r.bodyHTML?.trim()))
    .map((r) => ({ type: 'review', state: r.state, author: login(r), at: r.submittedAt, html: r.bodyHTML, url: r.url }));
  return [...comments, ...reviews].filter((e) => e.at).sort((a, b) => a.at.localeCompare(b.at));
}

function toThreads(node) {
  return (node.reviewThreads?.nodes || []).map((t) => ({
    path: t.path,
    line: t.line,
    resolved: t.isResolved,
    outdated: t.isOutdated,
    comments: (t.comments?.nodes || []).map((c) => ({ author: login(c), at: c.createdAt, html: c.bodyHTML, url: c.url })),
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
      }
      item.timeline = toTimeline(node);
      item.threads = node.reviewThreads ? toThreads(node) : null;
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

const byUpdatedDesc = (a, b) => b.updatedAt.localeCompare(a.updatedAt);

async function repoOverview(repo) {
  const prList = (search, extra = [], fields = PR_FIELDS) =>
    ghJson(repo.path, ['pr', 'list', '--limit', '50', '--json', fields, ...extra, ...(search ? ['--search', search] : [])]);
  const issueList = (extra, fields = ISSUE_FIELDS) =>
    ghJson(repo.path, ['issue', 'list', '--limit', '50', '--json', fields, ...extra]);

  const [me, reviewRequested, myPrs, reviewedRaw, assignedIssues, assignedPrs, watchPrs, watchIssues] = await Promise.all([
    whoAmI(repo.path).catch(() => null),
    section(async () => (await prList(`review-requested:@me ${NO_BOTS}`)).filter((p) => !isBot(p)).map(toPr).sort(byUpdatedDesc)),
    section(async () => {
      const prs = (await prList(null, ['--author', '@me'])).map(toPr);
      // primero las que tienen cambios pedidos: son las que me toca mover a mi
      const rank = (p) => (p.review.state === 'changes' ? 0 : 1);
      return prs.sort((a, b) => rank(a) - rank(b) || byUpdatedDesc(a, b));
    }),
    // PRs abiertas de otros que ya he revisado: por si me han contestado o han cambiado algo
    section(async () => (await prList(`reviewed-by:@me -author:@me ${NO_BOTS}`)).filter((p) => !isBot(p)).map(toPr).sort(byUpdatedDesc)),
    section(async () => (await issueList(['--assignee', '@me'])).filter((i) => !isBot(i)).map(toIssue)),
    section(async () => (await prList(NO_BOTS, ['--assignee', '@me'])).filter((p) => !isBot(p)).map(toPr)),
    // "involves:@me" = soy autor, asignado, mencionado o he comentado: no sale en las
    // columnas, solo sirve para avisar de comentarios nuevos en cosas en las que participo
    section(async () => (await prList(`involves:@me ${NO_BOTS}`, [], WATCH_PR_FIELDS)).filter((p) => !isBot(p)).map(toWatched('pr'))),
    section(async () => (await issueList(['--search', 'involves:@me'], WATCH_ISSUE_FIELDS)).filter((i) => !isBot(i)).map(toWatched('issue'))),
  ]);

  // "Asignado a mi" = issues + PRs asignadas, sin repetir las mias (ya salen en "Mis PRs")
  const mine = new Set(myPrs.items.map((p) => p.number));
  const assigned = {
    items: [...assignedIssues.items, ...assignedPrs.items.filter((p) => !mine.has(p.number))].sort(byUpdatedDesc),
    error: [assignedIssues.error, assignedPrs.error].filter(Boolean).join(' · ') || undefined,
  };

  // si me han vuelto a pedir review de una que ya revise, sale solo en "Me piden review"
  const requested = new Set(reviewRequested.items.map((p) => p.number));
  const reviewed = { ...reviewedRaw, items: reviewedRaw.items.filter((p) => !requested.has(p.number)) };

  // mi ultima review en cada PR, para ensenarla en la tarjeta
  for (const pr of [...reviewRequested.items, ...reviewed.items]) {
    pr.myReview = pr.latestReviews.find((r) => r.author === me)?.state || null;
  }
  // si me piden review de una que ya revise, es una re-review (p. ej. tras pedir cambios)
  for (const pr of reviewRequested.items) pr.reReview = !!pr.myReview;

  await attachDetails(repo.path, [...reviewRequested.items, ...myPrs.items, ...reviewed.items, ...assigned.items]);

  return {
    repoLabel: repo.label,
    me,
    reviewRequested,
    myPrs,
    reviewed,
    assigned,
    watching: [...watchPrs.items, ...watchIssues.items],
  };
}

// ---- Cache con comprobacion ligera ----
// El navegador pregunta cada 30 s. Recargarlo todo cada vez (8 llamadas a gh, ~6 s y bastante
// cupo de la API de GitHub) seria excesivo, asi que primero se hace UNA consulta barata (1 punto
// de la API) con el numero y la fecha de actualizacion de todo lo que me implica. Solo si eso
// cambia, o la ultima carga completa tiene mas de 5 min (el estado de los checks no cambia la
// fecha de la PR), se rehace la carga completa; si no, se devuelve la anterior.

const FULL_MAX_AGE_MS = 5 * 60 * 1000;
const cache = new Map(); // repo.label -> { data, signature, fullAt, inflight }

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

async function cachedOverview(repo, force) {
  if (!cache.has(repo.label)) cache.set(repo.label, {});
  const entry = cache.get(repo.label);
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
        && Date.now() - entry.fullAt < FULL_MAX_AGE_MS;
      if (stillFresh) return entry.data;

      const data = await repoOverview(repo);
      // una carga con alguna seccion fallida (p. ej. timeout de red) no se da por buena:
      // sin firma, la siguiente comprobacion vuelve a cargar todo
      const failed = ['reviewRequested', 'myPrs', 'reviewed', 'assigned'].some((k) => data[k].error);
      Object.assign(entry, { data, signature: failed ? null : signature, fullAt: Date.now() });
      return data;
    } finally {
      entry.inflight = null;
    }
  })();
  return entry.inflight;
}

export function getGithubOverview(config, { force = false } = {}) {
  return Promise.all((config.repos || []).map((repo) => cachedOverview(repo, force)));
}
