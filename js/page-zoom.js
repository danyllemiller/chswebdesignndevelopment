// js/page-zoom.js
// Zoom ONE page at a time (teacher 2026-12-01). Browsers remember zoom per website, so zooming
// any page on the site zoomed every page. For teacher/admin accounts, this takes over the zoom
// keys (Ctrl/Cmd + = / + / - / 0) and Ctrl + scroll (trackpad pinch): it zooms only the current
// page with CSS zoom and remembers that page's level (localStorage, per path).
//
// - Students keep normal browser zoom on purpose: a student who needs everything bigger sets it
//   once for the whole site, and per-page zoom would make them redo it on every page.
// - Pages with a code editor or a canvas game keep normal browser zoom (CSS zoom can throw off
//   where clicks land in those).
// - Ctrl/Cmd+0 on a page at 100% passes through to the browser, so an old site-wide zoom can still
//   be reset. The browser's menu zoom buttons can't be intercepted and still zoom the whole site.
// Injected sitewide by loader.js.
(function () {
  let user = {};
  try { user = JSON.parse(localStorage.getItem('user') || '{}') || {}; } catch (e) { /* not logged in */ }
  const staff = ['admin', 'teacher'].includes(String(user.role || '').toLowerCase()) || user.section_id === 'Teacher';
  if (!staff || !('zoom' in document.documentElement.style)) return;

  const KEY = 'pageZoom:' + location.pathname;
  const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  let zoom = Number(localStorage.getItem(KEY)) || 1;
  const skip = () => !!document.querySelector('.monaco-editor, .CodeMirror, canvas#gameCanvas, [data-no-page-zoom]');

  let toastEl = null, toastTimer = null;
  function toast() {
    if (!document.body) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'no-print';
      toastEl.setAttribute('role', 'status');
      toastEl.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:1070;background:#1f2a44;color:#fff;padding:8px 14px;border-radius:8px;font:600 14px system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25);pointer-events:none;';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = `Zoom ${Math.round(zoom * 100)}% · this page only${zoom !== 1 ? ' · Ctrl+0 resets' : ''}`;
    toastEl.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.display = 'none'; }, 1600);
  }
  function apply(show) {
    document.documentElement.style.zoom = zoom === 1 ? '' : String(zoom);
    if (zoom === 1) localStorage.removeItem(KEY); else localStorage.setItem(KEY, String(zoom));
    if (show) toast();
  }
  function step(dir) {
    let i = STEPS.reduce((best, s, k) => (Math.abs(s - zoom) < Math.abs(STEPS[best] - zoom) ? k : best), 0);
    i = Math.max(0, Math.min(STEPS.length - 1, i + dir));
    zoom = STEPS[i];
    apply(true);
  }

  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || skip()) return;
    if (e.key === '=' || e.key === '+') { e.preventDefault(); step(1); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); step(-1); }
    else if (e.key === '0' && zoom !== 1) { e.preventDefault(); zoom = 1; apply(true); }
  }, true);

  // Trackpad pinch and Ctrl + mouse wheel arrive as wheel events with ctrlKey set.
  let wheelSum = 0;
  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey || skip()) return;
    e.preventDefault();
    wheelSum += e.deltaY;
    if (Math.abs(wheelSum) >= 40) { step(wheelSum < 0 ? 1 : -1); wheelSum = 0; }
  }, { passive: false });

  apply(false);
  // Test hook (headless checks only).
  window.__pageZoom = { get zoom() { return zoom; } };
})();
