'use strict';

/**
 * Tema visual. Se carga en el <head> (sincronico) para que la app ya pinte con el
 * tema elegido. La preferencia vive en localStorage y se aplica al instante:
 *  - cybercore: tokens.css + styles.css + cybercore.css
 *  - classic:   tokens.css + classic.css + styles.css
 *  - western:   lo de cybercore + western.css encima
 * Se elige en Configuracion > Tema (settingsView.js).
 */
(function () {
  const STORAGE_KEY = 'devlauncher.theme';
  const THEMES = [
    { id: 'cybercore', name: 'Cybercore', description: 'Negro y verde acido, paneles con cortes a 45° e iconos lineales.' },
    { id: 'classic', name: 'Clasico', description: 'El aspecto original: azul oscuro, bordes redondeados y emojis.' },
    { id: 'western', name: 'Wild West', description: 'Taberna de 1880: madera, pergaminos, laton y faroles.' }
  ];
  const skin = document.getElementById('theme-skin');
  let current = THEMES[0].id;

  function apply(id) {
    current = THEMES.some((t) => t.id === id) ? id : THEMES[0].id;
    document.documentElement.dataset.theme = current;
    // `media` en vez de `disabled`: la hoja queda cargada y el cambio no parpadea.
    skin.media = current === 'classic' ? 'not all' : 'all';
  }

  function set(id) {
    apply(id);
    try { localStorage.setItem(STORAGE_KEY, current); } catch (_) { /* queda solo por esta sesion */ }
  }

  let saved = null;
  try { saved = localStorage.getItem(STORAGE_KEY); } catch (_) { /* default */ }
  apply(saved);

  window.__theme = { THEMES, get: () => current, set };
})();
