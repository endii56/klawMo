// Pestaña Repo: fijar una tarjeta arriba o mandarla al final de su columna.

import { renderGithub } from './board.js';

// ---- Fijar arriba / mandar al final ----
// Por tarjeta (clave "repo#numero"): 'top' o 'bottom'. Se guarda en el navegador, asi que
// sobrevive a recargas y a las actualizaciones automaticas.

const PINS_PREF = 'klawmo.ghPins';
export const pins = new Map();
try { for (const [k, v] of JSON.parse(localStorage.getItem(PINS_PREF) || '[]')) pins.set(k, v); } catch { /* sin guardar */ }

// Orden en cada columna: fijadas (0) · normales (1) · mandadas al final por ti (2) · PRs cuya
// issue o padre esta cerrada (3, automatico: no cambia su aspecto ni el boton ⤓). Lo que
// fijas o mandas al final tu manda sobre lo automatico.
export const PIN_RANK = { top: 0, bottom: 2 };
export const CLOSED_RANK = 3;

export function togglePin(key, where, btn) {
  if (pins.get(key) === where) pins.delete(key);
  else pins.set(key, where); // fijar y mandar al final son excluyentes
  try { localStorage.setItem(PINS_PREF, JSON.stringify([...pins])); } catch { /* solo esta sesion */ }
  const hadFocus = btn === document.activeElement;
  renderGithub();
  // la tarjeta se ha movido: el foco vuelve al mismo boton en su nuevo sitio
  if (hadFocus) document.querySelector(`.gh-card[data-key="${CSS.escape(key)}"] .gh-pin-btn[data-pin="${where}"]`)?.focus();
}

export function pinButtons(key) {
  const state = pins.get(key);
  const btn = (where, icon, onTitle, offTitle) =>
    `<button class="gh-pin-btn${state === where ? ' on' : ''}" data-pin="${where}" aria-pressed="${state === where}" title="${state === where ? onTitle : offTitle}">${icon}</button>`;
  return `<span class="gh-card-actions">${btn('top', '📌', 'Quitar de arriba', 'Fijar arriba')}${btn('bottom', '⤓', 'Sacar del final', 'Mandar al final')}</span>`;
}
