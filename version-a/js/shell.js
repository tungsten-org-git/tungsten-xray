// Shared Tungsten shell behaviour: icons, theme, toast, modal, offline status
// pill, "Download Offline HTML" and standard backup/restore/reset controls.
// No dependencies. Works from file:// and offline.
import { downloadText, exportBackupFile, parseBackup, readFileText } from './backup.js';

const ICON_PATHS = {
  wifi: '<path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.5a9.5 9.5 0 0 1 13 0"/><path d="M8.7 16a5 5 0 0 1 6.6 0"/><circle cx="12" cy="19.4" r="1" fill="currentColor" stroke="none"/>',
  'wifi-off': '<path d="m3 3 18 18"/><path d="M8.7 16a5 5 0 0 1 6.6 0"/><path d="M5.5 12.5a9.5 9.5 0 0 1 4-2.3"/><path d="M14.5 10.5a9.5 9.5 0 0 1 4 2"/><path d="M2.5 9a14 14 0 0 1 4.2-2.9"/><path d="M10.5 5.2A14 14 0 0 1 21.5 9"/><circle cx="12" cy="19.4" r="1" fill="currentColor" stroke="none"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 7.8v.3"/>',
  download: '<path d="M12 3.5v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4.5 19.5h15"/>',
  upload: '<path d="M12 15.5v-11"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M4.5 19.5h15"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.9 2.9l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.9-2.9l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.9-2.9l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.9 2.9l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  rotate: '<path d="M3.8 12a8.2 8.2 0 1 0 2.4-5.8"/><path d="M3.5 4.5V9H8"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>'
};

export function icon(name, className = 'icon') {
  const path = ICON_PATHS[name] || ICON_PATHS.info;
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

export function esc(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

/* ---------- Theme ---------- */
export function resolveTheme(theme) {
  if (theme === 'dark' || theme === 'light') return theme;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** Apply a theme choice ("light", "dark" or "system") to <html data-theme>. */
export function applyTheme(theme) {
  const resolved = resolveTheme(theme);
  document.documentElement.dataset.theme = resolved;
  return resolved;
}

/**
 * Wire the shell chrome. Options:
 *   themeKey     localStorage key for the theme (default "tungsten.theme")
 *   defaultTheme "light" | "system" (default "light")
 *   offlineFile  relative URL of the Version B file (default "../version-b/index.html")
 *   filename     download name for "Download Offline HTML" (default from app id)
 *   app          app id used for the file name, for example "write"
 */
export function initShell(options = {}) {
  const config = {
    themeKey: 'tungsten.theme',
    defaultTheme: 'light',
    offlineFile: '../version-b/index.html',
    filename: '',
    app: '',
    ...options
  };

  // Theme toggle buttons: [data-shell="theme"]. A data-theme-icon host swaps sun/moon.
  const readTheme = () => {
    try {
      return localStorage.getItem(config.themeKey) || config.defaultTheme;
    } catch {
      return config.defaultTheme;
    }
  };
  let theme = readTheme();
  const syncThemeButton = () => {
    const resolved = applyTheme(theme);
    document.querySelectorAll('[data-shell="theme"]').forEach((button) => {
      const host = button.querySelector('[data-theme-icon]') || button;
      host.innerHTML = icon(resolved === 'dark' ? 'sun' : 'moon');
      const next = resolved === 'dark' ? 'light' : 'dark';
      button.setAttribute('aria-label', `Switch to ${next} mode`);
      button.title = `Switch to ${next} mode`;
      const label = button.querySelector('[data-shell-label]');
      if (label) label.textContent = resolved === 'dark' ? 'Light' : 'Dark';
    });
  };
  syncThemeButton();
  document.querySelectorAll('[data-shell="theme"]').forEach((button) => {
    button.addEventListener('click', () => {
      theme = resolveTheme(theme) === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(config.themeKey, theme);
      } catch {
        // Private mode: the theme still applies for this session.
      }
      syncThemeButton();
      document.dispatchEvent(new CustomEvent('tungsten:theme', { detail: { theme } }));
    });
  });
  try {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      if (theme !== 'light' && theme !== 'dark') syncThemeButton();
    };
    if (media.addEventListener) media.addEventListener('change', onChange);
    else if (media.addListener) media.addListener(onChange);
  } catch {
    // matchMedia is optional.
  }

  // Mobile sidebar menu, when the page uses the standard sidebar shell.
  const menu = document.querySelector('[data-shell="menu"]');
  if (menu) {
    menu.addEventListener('click', () => {
      const open = !document.body.classList.contains('nav-open');
      document.body.classList.toggle('nav-open', open);
      menu.setAttribute('aria-expanded', String(open));
      const scrim = document.getElementById('sidebar-scrim');
      if (scrim) scrim.hidden = !open;
    });
    const scrim = document.getElementById('sidebar-scrim');
    if (scrim) {
      scrim.addEventListener('click', () => {
        document.body.classList.remove('nav-open');
        menu.setAttribute('aria-expanded', 'false');
        scrim.hidden = true;
      });
    }
  }

  wireOfflinePill();
  wireOfflineDownload({ file: config.offlineFile, filename: config.filename, app: config.app });

  return {
    get theme() {
      return theme;
    },
    setTheme(next) {
      theme = next;
      syncThemeButton();
    }
  };
}

/* ---------- Offline status pill ---------- */
export function wireOfflinePill() {
  const pills = Array.from(document.querySelectorAll('#net-pill, [data-net-pill]'));
  const update = (announce = false) => {
    const online = navigator.onLine !== false;
    pills.forEach((pill) => {
      pill.classList.toggle('is-offline', !online);
      pill.title = online
        ? 'Online. Local data still lives on this device.'
        : 'Offline. Everything on this device keeps working.';
      const host = pill.querySelector('[data-net-icon]');
      if (host) host.innerHTML = icon(online ? 'wifi' : 'wifi-off');
    });
    if (announce) toast(online ? 'Back online. Local features keep working.' : 'You are offline. Local features keep working.');
  };
  update(false);
  window.addEventListener('online', () => update(true));
  window.addEventListener('offline', () => update(true));
  return { update };
}

/* ---------- Download Offline HTML ---------- */
export function offlineHtmlText() {
  if (window.__TUNGSTEN_SINGLE_FILE__) {
    // In the single-file build, the open document is already the complete app.
    return `<!DOCTYPE html>\n${document.documentElement.outerHTML}`;
  }
  return null;
}

export async function downloadOfflineHtml({ file = '../version-b/index.html', filename } = {}) {
  let html = offlineHtmlText();
  if (!html) {
    const response = await fetch(new URL(file, document.baseURI), { cache: 'no-store' });
    if (!response.ok) throw new Error(`Could not load the offline file (${response.status}).`);
    html = await response.text();
  }
  const name = filename || `${document.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tungsten-app'}.html`;
  downloadText(name, html, 'text/html');
  return name;
}

export function wireOfflineDownload({ file, filename, app } = {}) {
  const name = filename || (app ? `tungsten-${String(app).replace(/^tungsten-/, '')}.html` : undefined);
  document.querySelectorAll('[data-shell="offline-html"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const original = button.disabled;
      button.disabled = true;
      try {
        const saved = await downloadOfflineHtml({ file, filename: name });
        toast(`Offline copy downloaded: ${saved}. Open it any time, even without a network.`);
      } catch (error) {
        toast(error?.message || 'Could not create the offline copy. Use Version B from the repository instead.');
      } finally {
        button.disabled = original;
      }
    });
  });
}

/* ---------- Toast ---------- */
let toastTimer = null;

export function toast(message, { duration = 3400 } = {}) {
  if (!message) return;
  let region = document.getElementById('toast-region');
  if (!region) {
    region = document.createElement('div');
    region.id = 'toast-region';
    region.className = 'toast-region';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    document.body.appendChild(region);
  }
  region.innerHTML = `<div class="toast">${icon('info')}<span>${esc(message)}</span></div>`;
  region.classList.add('is-visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => region.classList.remove('is-visible'), duration);
}

/* ---------- Modal ---------- */
let activeClose = null;
let returnFocus = null;

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
  document.body.classList.remove('modal-open');
  activeClose = null;
  if (returnFocus && typeof returnFocus.focus === 'function') returnFocus.focus({ preventScroll: true });
  returnFocus = null;
}

export function openModal({ title, html, onMount }) {
  let root = document.getElementById('modal-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'modal-root';
    document.body.appendChild(root);
  }
  returnFocus = document.activeElement;
  root.innerHTML = `<div class="modal-backdrop" data-modal-backdrop>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1">
      <header class="modal__head"><h2 id="modal-title">${esc(title)}</h2><button type="button" class="icon-btn" data-modal-close aria-label="Close dialog">${icon('x')}</button></header>
      <div class="modal__body">${html}</div>
    </div>
  </div>`;
  document.body.classList.add('modal-open');
  const modal = root.querySelector('.modal');
  const closeButton = root.querySelector('[data-modal-close]');
  const backdrop = root.querySelector('[data-modal-backdrop]');
  closeButton.addEventListener('click', closeModal);
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) closeModal();
  });
  activeClose = closeModal;
  onMount?.(modal, closeModal);
  modal.focus({ preventScroll: true });
  modal.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const focusable = Array.from(modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter((el) => !el.disabled && el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  return closeModal;
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && activeClose) {
    activeClose();
    return;
  }
  if (event.key === 'Escape' && document.body.classList.contains('nav-open')) {
    document.body.classList.remove('nav-open');
    const scrim = document.getElementById('sidebar-scrim');
    if (scrim) scrim.hidden = true;
    const menu = document.querySelector('[data-shell="menu"]');
    if (menu) menu.setAttribute('aria-expanded', 'false');
  }
});

/* ---------- Standard backup controls ---------- */
/**
 * Wire the shared Export / Import / Reset buttons inside `root`.
 *   app        short app id, for example "calc"
 *   label      human app name used in messages, for example "Tungsten Calculator"
 *   getState   () => plain object saved into the backup
 *   applyState (state) => void; normalize and persist an imported state
 *   onReset    () => void; reset the app to defaults and persist
 *   aliases    older app ids accepted on import
 */
export function mountBackupControls(root, { app, label, getState, applyState, onReset, aliases = [] }) {
  if (!root) return;
  root.querySelectorAll('[data-backup-export]').forEach((button) => {
    button.addEventListener('click', () => {
      try {
        exportBackupFile(app, getState());
        toast('Backup downloaded as JSON.');
      } catch (error) {
        toast(error?.message || 'Could not create the backup file.');
      }
    });
  });

  let input = root.querySelector('input[data-backup-file]');
  if (!input) {
    input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.hidden = true;
    input.dataset.backupFile = '';
    root.appendChild(input);
  }
  root.querySelectorAll('[data-backup-import]').forEach((button) => {
    button.addEventListener('click', () => {
      input.value = '';
      input.click();
    });
  });
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const text = await readFileText(file);
      const state = parseBackup(app, text, { label, aliases });
      await applyState(state);
      toast('Backup imported. Your data has been restored.');
    } catch (error) {
      toast(error?.message || 'Could not import that backup.');
    }
  });

  root.querySelectorAll('[data-backup-reset]').forEach((button) => {
    button.addEventListener('click', () => {
      openModal({
        title: 'Reset all data?',
        html: `<p class="modal-lead">This erases the saved settings and data for ${esc(label)} on this device. Export a backup first if you may want it back.</p>
          <div class="modal-actions">
            <button type="button" class="btn btn--secondary" data-reset-cancel>Cancel</button>
            <button type="button" class="btn btn--danger" data-reset-confirm>Reset everything</button>
          </div>`,
        onMount(modal, close) {
          modal.querySelector('[data-reset-cancel]')?.addEventListener('click', close);
          modal.querySelector('[data-reset-confirm]')?.addEventListener('click', () => {
            onReset();
            close();
            toast('All local data was reset.');
          });
        }
      });
    });
  });
}

/** Standard settings section markup for the backup row. */
export function backupSectionHtml() {
  return `<section class="settings-section">
    <h3>${icon('download')} Backup &amp; reset</h3>
    <p class="settings-about">Settings and data live in this browser only. The backup is one JSON file: <code>{ app: "tungsten-&lt;name&gt;", version: 1, state }</code>.</p>
    <div class="modal-actions modal-actions--left">
      <button type="button" class="btn btn--secondary btn--sm" data-backup-export>${icon('download')} Export JSON</button>
      <button type="button" class="btn btn--secondary btn--sm" data-backup-import>${icon('upload')} Import backup</button>
      <button type="button" class="btn btn--ghost btn--sm btn--danger-text" data-backup-reset>${icon('rotate')} Reset all data</button>
    </div>
  </section>`;
}
