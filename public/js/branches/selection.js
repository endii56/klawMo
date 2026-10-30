// Pestaña Ramas: ramas marcadas para borrar en lote, por repo.

// Seleccion para borrado en lote, por repo. Solo entran ramas sin worktree (las que de
// verdad sobran y se borran con un simple "git branch -d") y nunca la activa ni la por defecto.
const selectedBranches = new Map();

export function selectionFor(repoLabel) {
  if (!selectedBranches.has(repoLabel)) selectedBranches.set(repoLabel, new Set());
  return selectedBranches.get(repoLabel);
}

export function isBulkDeletable(b) {
  return !b.folder && !b.isCurrent && !b.isDefault;
}
