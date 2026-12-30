import fs from 'node:fs';
import { issueWorktreeFinder } from './branches.mjs';
import { statePath } from './config.mjs';
import { BLOCKERS, STATUS, assignedIssues, ghJson, isBotLogin, issueDetails, issueRef, overviewLoadedAt } from './github.mjs';

// Arbol de issues (icono junto a "Asignado a mi"): las epicas de lo que tengo asignado, enteras,
// con todas sus sub-issues a cualquier profundidad (tambien las cerradas y las de otros), y de cada
// una si esta bloqueada, en marcha o con PR. Solo se pide al abrir el arbol.

const PR = `number title url state isDraft author { login }
  latestOpinionatedReviews(first: 10) { nodes { state author { __typename login } } }`;
// GitHub deja anidar sub-issues hasta 8 niveles
const PARENTS = Array.from({ length: 8 }).reduce((inner) => `parent { id ${inner} }`, '');
// en trozos pequeños y a la vez GitHub contesta antes que en una sola consulta grande
const IDS_PER_CALL = 15;
const MAX_ROUNDS = 10;

const nodesQuery = (ids) => `query { nodes(ids: [${ids.map((id) => JSON.stringify(id)).join(',')}]) { ... on Issue {
  id number title url state stateReason issueType { name } repository { nameWithOwner }
  assignees(first: 5) { nodes { login } }
  ${STATUS} ${BLOCKERS}
  closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { ${PR} } }
  subIssuesSummary { total completed }
  subIssues(first: 100) { nodes { id } }
} } }`;

async function graphql(repo, query) {
  return (await ghJson(repo.path, ['api', 'graphql', '-f', `query=${query}`])).data;
}

async function byChunks(repo, ids, toQuery) {
  const chunks = [];
  for (let i = 0; i < ids.length; i += IDS_PER_CALL) chunks.push(ids.slice(i, i + IDS_PER_CALL));
  const results = await Promise.all(chunks.map((chunk) => graphql(repo, toQuery(chunk))));
  return results.flatMap((data) => data.nodes.filter((n) => n?.id));
}

// Color de la PR por sus reviews de personas, como en el tablero
function toPrRef(pr) {
  const humans = (pr.latestOpinionatedReviews?.nodes || []).filter((r) => r.author?.__typename !== 'Bot' && !isBotLogin(r.author?.login));
  const review = humans.some((r) => r.state === 'CHANGES_REQUESTED') ? 'changes' : humans.some((r) => r.state === 'APPROVED') ? 'approved' : null;
  return { number: pr.number, title: pr.title, url: pr.url, state: pr.state, isDraft: pr.isDraft, author: pr.author?.login || '?', review };
}

// GitHub solo enlaza una PR con su issue si va contra la rama principal. Las apiladas (contra la
// rama de otra PR) no salen, asi que se lee tambien el "Resolves #N" de las PRs abiertas
const CLOSES_RE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)/gi;
async function openPrsByIssue(repo, nwo) {
  const [owner, name] = nwo.split('/');
  const byIssue = new Map();
  let after = null;
  do {
    const data = await graphql(repo, `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
      pullRequests(states: OPEN, first: 100${after ? `, after: ${JSON.stringify(after)}` : ''}) {
        pageInfo { hasNextPage endCursor } nodes { ${PR} body } } } }`);
    const page = data.repository.pullRequests;
    for (const pr of page.nodes) {
      const text = (pr.body || '').replace(/<!--[\s\S]*?-->/g, '');
      for (const issue of new Set([...text.matchAll(CLOSES_RE)].map((m) => Number(m[1])))) {
        byIssue.set(issue, [...(byIssue.get(issue) || []), toPrRef(pr)]);
      }
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return byIssue;
}

const parentsQuery = (ids) => `query { nodes(ids: [${ids.map((id) => JSON.stringify(id)).join(',')}]) { ... on Issue { id ${PARENTS} } } }`;

// knownIds: las issues del arbol anterior. Pidiendolas ya en la primera ronda casi nunca hace falta
// una segunda (solo si hay sub-issues nuevas)
async function loadTree(repo, knownIds = []) {
  const assigned = await assignedIssues(repo);
  if (!assigned.length) return { tree: { roots: [], at: Date.now() }, ids: [] };
  const assignedIds = assigned.map((i) => i.id);
  // "owner/repo" sale de la url de cualquiera de ellas: preguntarselo a gh son ~600 ms mas
  const nwo = new URL(assigned[0].url).pathname.split('/').slice(1, 3).join('/');

  // todo lo que no depende de nada, a la vez: las issues que ya se conocen, de cada asignada el
  // camino hasta su epica, y las PRs
  const raw = new Map();
  const fetchNodes = async (ids) => {
    for (const n of await byChunks(repo, ids, nodesQuery)) raw.set(n.id, n);
  };
  const [chains, prsByIssue] = await Promise.all([
    byChunks(repo, assignedIds, parentsQuery),
    openPrsByIssue(repo, nwo),
    fetchNodes([...new Set([...assignedIds, ...knownIds])]),
  ]);
  const roots = new Set();
  const wanted = new Set();
  for (const chain of chains) {
    let node = chain;
    while (node.parent) { node = node.parent; wanted.add(node.id); }
    roots.add(node.id);
  }
  // y bajar por lo que falte
  for (let round = 0; round < MAX_ROUNDS; round++) {
    for (const n of raw.values()) for (const c of n.subIssues.nodes) if (c) wanted.add(c.id);
    const missing = [...wanted].filter((id) => !raw.has(id));
    if (!missing.length) break;
    await fetchNodes(missing);
    for (const id of missing) wanted.delete(id); // las que no se pueden ver no se vuelven a pedir
  }

  const worktreeOf = issueWorktreeFinder(repo);
  const ids = [];
  const build = (id) => {
    const n = raw.get(id);
    if (!n) return null; // de un repo que no puedo ver
    ids.push(id);
    const external = n.repository.nameWithOwner !== nwo;
    const prs = new Map(n.closedByPullRequestsReferences.nodes.filter(Boolean).map((pr) => [pr.url, toPrRef(pr)]));
    if (!external) for (const pr of prsByIssue.get(n.number) || []) prs.set(pr.url, pr);
    return {
      id,
      ...issueRef(n),
      stateReason: n.stateReason,
      repo: external ? n.repository.nameWithOwner : null, // sub-issue de otro repo
      assignees: n.assignees.nodes.map((a) => a.login),
      prs: [...prs.values()].filter((pr) => pr.state !== 'CLOSED'), // cerradas sin mergear: no cuentan
      subIssues: { total: n.subIssuesSummary.total, completed: n.subIssuesSummary.completed },
      hasWorktree: !external && n.state === 'OPEN' && !!worktreeOf(n.number),
      children: n.subIssues.nodes.filter(Boolean).map((c) => build(c.id)).filter(Boolean),
    };
  };
  // primero las epicas; las issues sueltas (sin padre ni hijas), al final
  const trees = [...roots].map(build).filter(Boolean);
  trees.sort((a, b) => !!b.children.length - !!a.children.length || b.number - a.number);
  return { tree: { roots: trees, at: Date.now() }, ids };
}

// Abrir y cerrar el arbol seguido no repite las consultas (~1 s). El ultimo se guarda en
// .klawmo/issue-tree.json: la pagina lo pinta al momento (fast) mientras llega el de ahora
const MAX_AGE_MS = 60 * 1000;
const CACHE_FILE = statePath('issue-tree.json');
const cache = new Map(); // repo.label -> { tree, ids, details, inflight }
try {
  for (const [label, { tree, ids }] of Object.entries(JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')))) {
    if (Array.isArray(tree?.roots) && tree.roots.every((n) => n.id) && Array.isArray(ids)) cache.set(label, { tree, ids });
  }
} catch {
  // primera vez o fichero roto: se carga de GitHub
}

function saveCache() {
  const out = {};
  for (const [label, { tree, ids }] of cache) if (tree) out[label] = { tree, ids };
  fs.promises.writeFile(CACHE_FILE, JSON.stringify(out)).catch(() => { /* solo se pierde el atajo */ });
}

// fast: lo ultimo que haya, sin preguntar a GitHub (null si no hay nada)
export async function getIssueTree(repo, { force = false, fast = false } = {}) {
  if (!cache.has(repo.label)) cache.set(repo.label, {});
  const entry = cache.get(repo.label);
  if (fast) return entry.tree || null;
  if (!force && entry.tree && Date.now() - entry.tree.at < MAX_AGE_MS) return entry.tree;
  entry.inflight ??= loadTree(repo, entry.ids)
    .then((loaded) => { Object.assign(entry, loaded); saveCache(); preloadDetails(repo, entry); return entry.tree; })
    .finally(() => { entry.inflight = null; });
  return entry.inflight;
}

// La pagina pregunta por el tablero cada 30 s: si se ha vuelto a cargar desde el ultimo arbol, se
// prepara el nuevo por detras. Asi, al abrirlo, ya esta
export function warmIssueTree(repo) {
  const tree = cache.get(repo.label)?.tree;
  if (tree && tree.at >= overviewLoadedAt(repo)) return;
  getIssueTree(repo, { force: true }).catch(() => { /* se reintenta en la siguiente */ });
}

// ---- Detalle de las issues del arbol que no estan en el tablero ----
// Se piden todas juntas en cuanto hay arbol, para que al pulsar una se abra al momento. En una epica
// enorme, solo las primeras: el resto, al pulsarlas
const MAX_PRELOADED = 60;
const flatten = (nodes) => nodes.flatMap((n) => [n, ...flatten(n.children)]);

async function preloadDetails(repo, entry) {
  try {
    const onBoard = new Set((await assignedIssues(repo)).map((i) => i.number));
    const ids = flatten(entry.tree.roots).filter((n) => !n.repo && !onBoard.has(n.number)).slice(0, MAX_PRELOADED).map((n) => n.id);
    const chunks = [];
    for (let i = 0; i < ids.length; i += IDS_PER_CALL) chunks.push(ids.slice(i, i + IDS_PER_CALL));
    const items = (await Promise.all(chunks.map((chunk) => issueDetails(repo, chunk)))).flat();
    entry.details = new Map(items.map((i) => [i.number, i]));
  } catch { /* se pediran al pulsarlas */ }
}

export async function getTreeIssue(repo, number) {
  const entry = cache.get(repo.label);
  const ready = entry?.details?.get(number);
  if (ready) return ready;
  const node = flatten(entry?.tree?.roots || []).find((n) => !n.repo && n.number === number);
  const [item] = node ? await issueDetails(repo, [node.id]) : [];
  if (!item) throw new Error('esa issue no está en el árbol: actualízalo');
  return item;
}
