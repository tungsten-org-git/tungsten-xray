// Prevents the browser's automatic install prompt (mini-infobar) from appearing.
// Users can still install the app from the browser menu if they want.
// The old custom install bar shown after tungsten:task-done is disabled.
(function () {
  if (window.__TUNGSTEN_SINGLE_FILE__ || window.__OPENPOLYGLOT_SINGLE_FILE__) return;
  if (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) return;

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
  });
})();
