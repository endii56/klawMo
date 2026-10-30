// Pestaña Repo: modo demo (?demo=...) para ver casos dificiles de reproducir.

// ---- Modo demo (?demo=rereview, ?demo=blocked o ?demo=rereview,blocked) ----
// Para ver casos dificiles de reproducir: los simula, solo en este navegador y sobre los datos
// ya recibidos. No toca GitHub ni el servidor; se quita quitando el parametro de la URL.
//   rereview: te han vuelto a pedir review de una PR en la que pediste cambios
//   blocked:  una de tus PRs cierra una issue que esta en "Blocked" en el tablero
export const DEMOS = new Set((new URLSearchParams(location.search).get('demo') || '').split(',').map((s) => s.trim()).filter(Boolean));
export let demoNote = '';

function demoReReview(repo) {
  let pr = repo.reviewed.items.find((p) => !p.reReview);
  if (!pr && repo.reviewRequested.items.length) {
    pr = repo.reviewRequested.items.shift();
    repo.reviewed.items.push(pr);
  }
  if (!pr) return null;
  Object.assign(pr, {
    reReview: true,
    myReview: 'CHANGES_REQUESTED',
    review: { state: 'changes', approvals: 0 },
    reviewDecision: 'CHANGES_REQUESTED',
  });
  repo.reviewed.items = [pr, ...repo.reviewed.items.filter((p) => p !== pr)];
  return `re-review en #${pr.number}`;
}

function demoBlocked(repo) {
  const pr = [...repo.myPrs.items, ...repo.reviewRequested.items, ...repo.reviewed.items].find((p) => p.kind === 'pr' && !p.reReview);
  if (!pr) return null;
  const linked = pr.linkedIssues?.[0];
  const fake = linked
    ? { ...linked, status: 'Blocked', blocked: true }
    : { number: 9999, title: 'Issue de ejemplo', url: pr.url, state: 'OPEN', type: 'Task', status: 'Blocked', blocked: true };
  pr.linkedIssues = [fake, ...(pr.linkedIssues || []).slice(1)];
  return `bloqueada #${pr.number} (por #${fake.number})`;
}

export function applyDemo(data) {
  if (DEMOS.size === 0) return;
  const notes = [];
  for (const repo of data) {
    if (DEMOS.has('rereview')) notes.push(demoReReview(repo));
    if (DEMOS.has('blocked')) notes.push(demoBlocked(repo));
  }
  const done = notes.filter(Boolean);
  demoNote = done.length
    ? `Demo: ${done.join(' · ')} (quita ?demo de la URL para volver)`
    : 'Demo: no hay PRs con las que simular';
}
