// Shows a small "Install this app" bar after the user finishes one task.
// Uses the browser's own install prompt when the browser offers one.
// Apps dispatch the event window.dispatchEvent(new Event('tungsten:task-done')).
// Copy this file into an app and import it once, for example: import './install.js';

(function () {
  if (window.__TUNGSTEN_SINGLE_FILE__ || window.__OPENPOLYGLOT_SINGLE_FILE__) return;
  if (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) return;

  let deferred = null;
  let taskDone = false;
  let dismissed = false;

  function show() {
    if (!deferred || dismissed || document.getElementById('tungsten-install')) return;
    const bar = document.createElement('div');
    bar.id = 'tungsten-install';
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:9999;display:flex;gap:10px;align-items:center;flex-wrap:wrap;max-width:calc(100% - 24px);padding:10px 14px;border-radius:12px;background:#111b2d;color:#e7edf6;border:1px solid #26374f;box-shadow:0 8px 24px rgba(0,0,0,.35);font:14px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';
    const text = document.createElement('span');
    text.textContent = 'Install this app for quick access?';
    const install = document.createElement('button');
    install.type = 'button';
    install.textContent = 'Install';
    install.style.cssText = 'padding:6px 12px;border-radius:8px;border:0;background:#38bdf8;color:#06202d;font:inherit;font-weight:600;cursor:pointer';
    const later = document.createElement('button');
    later.type = 'button';
    later.textContent = 'Not now';
    later.style.cssText = 'padding:6px 10px;border-radius:8px;border:1px solid #26374f;background:transparent;color:#e7edf6;font:inherit;cursor:pointer';
    install.addEventListener('click', async () => {
      bar.remove();
      if (!deferred) return;
      try {
        deferred.prompt();
        await deferred.userChoice;
      } catch (error) {
        // The prompt can fail if it was already used.
      }
      deferred = null;
    });
    later.addEventListener('click', () => {
      dismissed = true;
      bar.remove();
    });
    bar.append(text, install, later);
    document.body.appendChild(bar);
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferred = event;
    if (taskDone) show();
  });
  window.addEventListener('tungsten:task-done', () => {
    taskDone = true;
    if (deferred) show();
  });
  window.addEventListener('appinstalled', () => {
    dismissed = true;
    const bar = document.getElementById('tungsten-install');
    if (bar) bar.remove();
  });
})();
