// Boton del tema de colores (Classic / 540). El tema guardado se aplica antes en index.html, para que no parpadee.

// ---- Tema de colores: Classic (azul) / 540 (negro y amarillo) ----
// Solo cambia los colores "decorativos": los que significan algo (tipos, avisos, reviews,
// checks) son los mismos en los dos temas. Se recuerda en el navegador. Las claves internas
// (azul/amarillo) no cambian para no perder la eleccion ya guardada.
const THEME_LABELS = { azul: 'Classic', amarillo: '540' };
const currentTheme = () => (document.documentElement.dataset.theme === 'amarillo' ? 'amarillo' : 'azul');

function renderThemeBtn() {
  const next = currentTheme() === 'azul' ? 'amarillo' : 'azul';
  document.getElementById('themeLabel').textContent = `Tema: ${THEME_LABELS[currentTheme()]}`;
  document.getElementById('themeBtn').title = `Cambiar al tema ${THEME_LABELS[next]}`;
}

document.getElementById('themeBtn').addEventListener('click', () => {
  const next = currentTheme() === 'azul' ? 'amarillo' : 'azul';
  if (next === 'azul') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  try { localStorage.setItem('klawmo.theme', next); } catch { /* solo esta sesion */ }
  window.applyBackgroundTheme?.();
  renderThemeBtn();
});
renderThemeBtn();
