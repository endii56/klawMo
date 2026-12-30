// Pestaña Repo: los datos de GitHub y su carga (cada 30 s y con el boton Actualizar). Tras cada
// carga avisa de las novedades, repinta el tablero y refresca la ventana de la PR si esta abierta.

import { escapeHtml } from '../core/format.js';
import { renderGithub, renderGithubStatus } from './board.js';
import { GH_COLUMNS, setBots } from './constants.js';
import { applyDemo } from './demo.js';
import { modalKey, openModal } from './modal.js';
import { announce, diffGithub } from './notify.js';
import { saveSnapshots, saveUnseen, snapshotOf, snapshots, unseen, updateRepoBadge } from './seen.js';

// Cada 30 s es barato: el servidor solo hace una consulta ligera (1 punto de la API) y
// recarga todo unicamente si algo ha cambiado o han pasado 5 min.
export const GH_REFRESH_MS = 30 * 1000;

export let githubData = null;
let githubLoading = false;
export let githubLoadedAt = null;
export let githubRefreshError = null;
// lo que hay es lo guardado de la ultima vez (servidor recien arrancado): se esta actualizando
export let githubStale = false;
const STALE_RETRY_MS = 2000;
export const githubItems = new Map(); // clave "repo#numero" -> item de las columnas (para abrir la ventana)
// issues abiertas desde el arbol que no estan en ninguna columna (de otros, cerradas...)
export const offBoardItems = new Map();

// ---- Carga y actualizacion automatica ----

// El boton Actualizar solo gira cuando lo pulsa el usuario (no en cada comprobacion de 30 s,
// que lo haria parpadear). Si se pulsa mientras corre una comprobacion automatica, la recarga
// forzada se encadena al terminar y el boton sigue girando hasta entonces.
let manualRefresh = false;
let forceQueued = false;

function renderRefreshBtn() {
  const btn = document.getElementById('ghRefreshBtn');
  btn.disabled = manualRefresh;
  btn.innerHTML = manualRefresh ? '<span class="btn-spinner" aria-hidden="true"></span>Actualizando…' : '↻ Actualizar';
}

export function refreshNow() {
  if (manualRefresh) return;
  manualRefresh = true;
  renderRefreshBtn();
  if (githubLoading) forceQueued = true;
  else loadGithub({ force: true });
}

async function fetchGithub(force) {
  const previousLoadAt = githubLoadedAt;
  try {
    // la primera vez, lo que el servidor ya tenga (fast): se pinta al momento y se actualiza enseguida
    const res = await fetch(force ? '/api/github?force=1' : githubData ? '/api/github' : '/api/github?fast=1');
    if (!res.ok) throw new Error(String(res.status));
    const next = await res.json();
    setBots(next[0]?.bots);
    const stale = next.some((repo) => repo.stale);
    applyDemo(next);
    // la primera carga solo sirve de referencia: no se avisa de lo que ya habia. Tampoco si lo
    // anterior era lo guardado de la ultima vez (lo que cambio con klawMo apagado no es "nuevo")
    const events = githubData && !githubStale ? diffGithub(githubData, next) : [];
    githubStale = stale;
    githubData = next;
    githubLoadedAt = Date.now();
    githubRefreshError = null;
    announce(events);
  } catch (err) {
    githubRefreshError = err.message;
    if (!githubData) {
      renderGithubStatus();
      document.getElementById('repoContent').innerHTML = `<div class="empty">No se pudo cargar GitHub: ${escapeHtml(err.message)}</div>`;
      return;
    }
  }
  renderGithub();
  // novedades de cosas que ya no estan en el tablero (mergeadas, cerradas...) ya no se pueden ver
  let pruned = false;
  for (const key of unseen.keys()) if (!githubItems.has(key)) { unseen.delete(key); pruned = true; }
  if (pruned) saveUnseen();
  // foto de referencia para lo que aparece por primera vez. Se fecha en la carga anterior, para
  // que lo ocurrido entre esa carga y esta (lo que ha provocado el aviso) cuente como nuevo.
  let snapsChanged = false;
  for (const [key, item] of githubItems) {
    if (snapshots.has(key)) continue;
    snapshots.set(key, snapshotOf(item, previousLoadAt || Date.now()));
    snapsChanged = true;
  }
  // y fuera las de lo que ya no esta en el tablero, pero solo si la carga fue completa: un
  // fallo de red puntual en una columna no debe hacer perder las fotos de sus tarjetas
  const complete = githubData.every((repo) => GH_COLUMNS.every(({ key }) => !repo[key].error));
  if (complete) {
    for (const key of snapshots.keys()) if (!githubItems.has(key)) { snapshots.delete(key); snapsChanged = true; }
  }
  if (snapsChanged) saveSnapshots();
  updateRepoBadge();
  // si la ventana esta abierta, se refresca con los datos nuevos
  if (modalKey && githubItems.has(modalKey)) openModal(modalKey, { refresh: true });
}

export async function loadGithub({ force = false } = {}) {
  if (githubLoading) return;
  githubLoading = true;
  if (!githubData) renderGithub();
  try {
    await fetchGithub(force);
  } finally {
    githubLoading = false;
    if (githubStale) setTimeout(() => loadGithub(), STALE_RETRY_MS);
    if (forceQueued) {
      forceQueued = false;
      loadGithub({ force: true });
    } else if (force) {
      manualRefresh = false;
      renderRefreshBtn();
    }
  }
}
