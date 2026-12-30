// Pestaña Repo: PRs apiladas (una PR cuya rama base es la de otra PR abierta). El servidor manda en
// "stacks" todas las PRs abiertas que forman parte de alguna pila, tambien las de otros, cada una
// con el numero de la que tiene debajo ("parent"). Aqui se pintan en la tarjeta y en la ventana.

import { escapeHtml } from '../core/format.js';
import { REVIEW_STATES, itemKey, repoLabelOfKey } from './constants.js';
import { githubData, githubItems } from './data.js';

const stackPrs = (key) => (githubData || []).find((r) => r.repoLabel === repoLabelOfKey(key))?.stacks?.items || [];

// En la tarjeta: sobre cual va, y cuantas van directamente encima
export function stackPills(key, item) {
  if (item.kind !== 'pr') return '';
  const prs = stackPrs(key);
  const below = prs.find((p) => p.number === prs.find((q) => q.number === item.number)?.parent);
  const above = prs.filter((p) => p.parent === item.number);
  const pill = (text, title) => `<span class="gh-pill stack" title="${escapeHtml(title)}">${text}</span>`;
  const line = (p) => `#${p.number} ${p.title} (${p.author})`;
  return (below ? pill(`↳ sobre #${below.number}`, `Apilada: sale de la rama de otra PR abierta\n${line(below)}`) : '')
    + (above.length ? pill(`↑ ${above.length} encima`, `PRs apiladas sobre esta:\n${above.map(line).join('\n')}`) : '');
}

// En la ventana: la pila entera como un arbol, desde la rama de la que sale. null si no esta en ninguna
export function stackTree(key, item) {
  const prs = stackPrs(key);
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  let root = byNumber.get(item.number);
  if (!root) return null;
  const seen = new Set([root.number]);
  while (byNumber.has(root.parent) && !seen.has(root.parent)) {
    root = byNumber.get(root.parent);
    seen.add(root.number);
  }
  const drawn = new Set(); // dos ramas que se apuntan entre si no pueden dar vueltas sin fin
  const row = (p, depth) => {
    if (drawn.has(p.number)) return '';
    drawn.add(p.number);
    const prKey = itemKey(repoLabelOfKey(key), p);
    const onBoard = githubItems.get(prKey);
    // en el tablero, el mismo estado que su tarjeta
    const st = REVIEW_STATES[onBoard ? onBoard.review?.state : p.review];
    const current = p.number === item.number;
    const text = `#${p.number} ${escapeHtml(p.title)}`;
    return `<div class="gh-stack-pr${current ? ' current' : ''}" style="--depth: ${depth}">↳ ${current
      ? `<b aria-current="true">${text}</b> <span class="ago">(esta)</span>`
      : `<a class="ext-link" href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer" data-pr-key="${escapeHtml(prKey)}" title="${onBoard ? 'Abrir aquí' : 'Abrir en GitHub'}">${text}</a>`}
      <span class="ago">${escapeHtml(p.author)}</span>${p.isDraft ? ' <span class="gh-pill draft">✏️ borrador</span>' : ''}${st ? ` <span class="gh-pill ${st.cls}">${st.label}</span>` : ''}</div>`
      + prs.filter((c) => c.parent === p.number).map((c) => row(c, depth + 1)).join('');
  };
  return `<code>${escapeHtml(root.base)}</code>${row(root, 0)}`;
}
