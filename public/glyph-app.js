/* glyph-app.js — shows the Glyph Animals background behind the main GramSutra app.
 * Add ONE line to public/index.html, just before </body>:
 *   <script src="/glyph-app.js" defer></script>
 * Needs /glyph-bg.js in the same folder. Change the animal below if you like.
 */
(function () {
  'use strict';
  var ANIMAL = 'owls';      // moths | rabbits | turtles | squid | owls | flyingfish | eagles
  var STRENGTH = 0.9;       // 0..1 how bright the animals are

  window.GLYPH_BG = {
    animal: ANIMAL, opacity: STRENGTH, background: '#0b1220',
    setPageBackground: false, scatterOnlyEmpty: true, alwaysAnimate: true, tweaks: { density: 1 }
  };

  // Make the app's solid layers see-through in DARK mode only (light mode keeps its normal look).
  var D = 'html:not([data-theme="light"]) ';
  var panels = ['.card', '.home-card', '.condition-panel', '.task', '.person', '.chat-log', '.mod', '.listing',
    '.modal', '.scheme', 'details', '.quick button', '.metric', '.ai-insight', 'section:not(#home) .tile']
    .map(function (s) { return D + 'main ' + s; }).join(',');
  var css =
    D + '{background:#0b1220!important}' +
    D + 'body,' + D + 'body main,' + D + 'main>section{background:transparent!important}' +
    D + '.topbar,' + D + 'header,' + D + '#nav{background:rgba(11,18,32,.74)!important;' +
      '-webkit-backdrop-filter:blur(12px) saturate(150%);backdrop-filter:blur(12px) saturate(150%)}' +
    panels + '{background:rgba(17,28,45,.55)!important;-webkit-backdrop-filter:blur(10px) saturate(140%);' +
      'backdrop-filter:blur(10px) saturate(140%)}' +
    D + 'main h1,' + D + 'main h2{text-shadow:0 0 12px rgba(11,18,32,.8)}' +
    'html[data-theme="light"] .glyph-bg-field{display:none!important}';
  var style = document.createElement('style');
  style.id = 'glyph-app-style';
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);

  // Pause the animation while light mode is on (saves battery).
  function syncTheme() {
    if (!window.GlyphBG) return;
    if (document.documentElement.getAttribute('data-theme') === 'light') window.GlyphBG.pause();
    else window.GlyphBG.resume();
  }
  new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  var s = document.createElement('script');
  s.src = '/glyph-bg.js';
  s.onload = syncTheme;
  document.body ? document.body.appendChild(s) : document.addEventListener('DOMContentLoaded', function () { document.body.appendChild(s); });
})();
