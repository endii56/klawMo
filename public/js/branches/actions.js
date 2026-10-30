// Pestaña Ramas: acciones sobre una rama (borrar, quitar su worktree, abrir su carpeta) y borrado en lote.

import { loadBranches, sizesByRepo } from './branches.js';
import { selectionFor } from './selection.js';
import { postRepoAction } from '../core/api.js';
import { formatBytes } from '../core/format.js';
import { hideOverlay, showBusy, showOverlay, updateOverlay } from '../core/ui.js';

function formatList(files) {
  const shown = files.slice(0, 10).join('\n');
  const rest = files.length > 10 ? `\n… y ${files.length - 10} más` : '';
  return shown + rest;
}

function requestDeleteBranch(repoLabel, branch, force) {
  return postRepoAction(repoLabel, 'delete-branch', { branch, force });
}

export async function removeWorktreeAction(repoLabel, branch, folder) {
  const size = sizesByRepo?.[repoLabel]?.[branch];
  const sizeText = size ? ` (${formatBytes(size)})` : '';
  if (!confirm(`¿Eliminar el worktree${sizeText} y la rama "${branch}"?\n\nSe borra la carpeta:\n${folder}\n\nNo se puede deshacer.`)) return;

  // si no hay nada que confirmar, esta primera llamada ya borra
  showBusy('Eliminando worktree y rama…');
  try {
    let result = await postRepoAction(repoLabel, 'remove-worktree', { branch, force: false });
    if (!result.ok && result.needsConfirm) {
      hideOverlay();
      const warnings = [];
      if (result.dirtyFiles.length > 0) {
        warnings.push(`El worktree tiene ${result.dirtyFiles.length} fichero(s) sin commitear que se perderán:\n\n${formatList(result.dirtyFiles)}`);
      }
      if (result.notMerged) {
        warnings.push(`La rama "${branch}" no está fusionada: podrías perder commits que no existen en ningún otro sitio.`);
      }
      if (!confirm(`${warnings.join('\n\n')}\n\n¿Seguro que quieres eliminarlo todo igualmente?`)) return;
      showBusy('Eliminando worktree y rama…');
      result = await postRepoAction(repoLabel, 'remove-worktree', { branch, force: true });
    }
    hideOverlay();
    if (!result.ok) {
      alert('No se pudo eliminar: ' + (result.error || 'error desconocido'));
    }
    await loadBranches({ refreshPrs: false });
  } catch (err) {
    hideOverlay();
    alert('No se pudo eliminar: ' + err.message);
  }
}

export async function deleteBranchAction(repoLabel, branch, btn) {
  if (!confirm(`¿Eliminar la rama "${branch}" de "${repoLabel}" en local? Esto no se puede deshacer.`)) return;
  btn.disabled = true;
  try {
    const result = await requestDeleteBranch(repoLabel, branch, false);
    if (!result.ok && result.notMerged) {
      const sure = confirm(
        `"${branch}" no está fusionada (git no la detecta como mergeada).\n\n` +
        `Si la borras podrías perder commits que no existen en ningún otro sitio. ¿Seguro que quieres borrarla igualmente?`
      );
      if (!sure) { btn.disabled = false; return; }
      const forced = await requestDeleteBranch(repoLabel, branch, true);
      if (!forced.ok) {
        alert('No se pudo borrar la rama: ' + (forced.error || 'error desconocido'));
        btn.disabled = false;
        return;
      }
    } else if (!result.ok) {
      alert('No se pudo borrar la rama: ' + (result.error || 'error desconocido'));
      btn.disabled = false;
      return;
    }
    await loadBranches({ refreshPrs: false });
  } catch (err) {
    alert('No se pudo borrar la rama: ' + err.message);
    btn.disabled = false;
  }
}

// En serie y no en paralelo: git bloquea las refs del repo al escribir y varios "branch -d"
// a la vez pueden fallar por "cannot lock ref".
async function runBranchDeletes(repoLabel, names, force, notMerged, failed) {
  showOverlay(names.length);
  let done = 0;
  for (const name of names) {
    try {
      const result = await requestDeleteBranch(repoLabel, name, force);
      if (!result.ok && result.notMerged) notMerged.push(name);
      else if (!result.ok) failed.push(`${name}: ${result.error || 'error desconocido'}`);
    } catch (err) {
      failed.push(`${name}: ${err.message}`);
    }
    updateOverlay(++done, names.length);
  }
  hideOverlay();
}

// Primera pasada con "-d" (solo borra las fusionadas). Las no fusionadas se juntan y se
// piden en UNA segunda confirmacion, en vez de una por rama, antes de forzarlas con "-D".
export async function bulkDeleteBranches(repoLabel) {
  const names = [...selectionFor(repoLabel)];
  if (names.length === 0) return;
  if (!confirm(`¿Borrar ${names.length} rama(s) de "${repoLabel}" en local?\n\n${formatList(names)}\n\nNo se puede deshacer.`)) return;

  const notMerged = [];
  const failed = [];
  await runBranchDeletes(repoLabel, names, false, notMerged, failed);

  if (notMerged.length > 0) {
    const sure = confirm(
      `${names.length - notMerged.length - failed.length} borrada(s). Estas ${notMerged.length} no están fusionadas y NO se han borrado:\n\n${formatList(notMerged)}\n\n` +
      'Si las borras podrías perder commits que no existen en ningún otro sitio. ¿Borrarlas igualmente?'
    );
    if (sure) await runBranchDeletes(repoLabel, notMerged, true, [], failed);
  }

  selectionFor(repoLabel).clear();
  await loadBranches({ refreshPrs: false });
  if (failed.length > 0) alert(`No se pudieron borrar ${failed.length} rama(s):\n\n${formatList(failed)}`);
}

export async function openBranchFolder(repoLabel, branch) {
  try {
    const result = await postRepoAction(repoLabel, 'open-branch-folder', { branch });
    if (!result.ok) alert('No se pudo abrir la carpeta: ' + (result.error || 'error desconocido'));
  } catch (err) {
    alert('No se pudo abrir la carpeta: ' + err.message);
  }
}
