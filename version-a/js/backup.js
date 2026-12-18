// Shared backup contract for every Tungsten app.
//
//   { "app": "tungsten-<name>", "version": 1, "state": { ... } }
//
// The same module is copied into each app, so export, import and reset behave
// the same everywhere. No dependencies. Works from file:// and offline.

export const BACKUP_VERSION = 1;

const PLAIN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The storage app id for an app name, for example "tungsten-calc". */
export function backupAppId(name) {
  const clean = String(name || '').trim().toLowerCase().replace(/^tungsten-/, '');
  return `tungsten-${clean}`;
}

/** Build the backup object. Keep the key order stable for readable files. */
export function createBackup(app, state) {
  return { app: backupAppId(app), version: BACKUP_VERSION, state };
}

/** Pretty JSON text for a backup file. */
export function serializeBackup(app, state) {
  return JSON.stringify(createBackup(app, state), null, 2);
}

/**
 * Validate backup text and return its state.
 * Throws an Error with a plain, user-facing message on any mismatch.
 * `aliases` accepts older app ids, for example "openpolyglot".
 */
export function parseBackup(app, text, { label = 'Tungsten', aliases = [] } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(String(text ?? ''));
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  if (!isPlainObject(parsed)) throw new Error(`That file is not a ${label} backup.`);
  const expected = [backupAppId(app), ...aliases.map((alias) => String(alias).toLowerCase())];
  const appId = String(parsed.app || '').toLowerCase();
  if (!expected.includes(appId) || parsed.version !== BACKUP_VERSION || !isPlainObject(parsed.state)) {
    throw new Error(`That file is not a ${label} backup.`);
  }
  return parsed.state;
}

/** True when a parsed value already uses the shared envelope. */
export function isBackupEnvelope(value) {
  return isPlainObject(value)
    && typeof value.app === 'string' && value.app.startsWith('tungsten-')
    && value.version === BACKUP_VERSION
    && isPlainObject(value.state);
}

/** Trigger a browser download for text. Works in browsers and from file://. */
export function downloadText(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** Download a backup file named <app>-backup-<date>.json. */
export function exportBackupFile(app, state) {
  const id = backupAppId(app);
  const date = new Date().toISOString().slice(0, 10);
  downloadText(`${id.replace(/^tungsten-/, 'tungsten-')}-backup-${date}.json`, serializeBackup(app, state), 'application/json');
}

/* ---------- JSON / CSV export helper (transactions, tables, documents) ---------- */

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Rows may be arrays (in column order) or objects (keyed by column id). */
export function toCsv(rows, columns) {
  const cols = (columns || []).map((column) => (typeof column === 'string' ? { key: column, label: column } : column));
  const header = cols.map((column) => csvCell(column.label ?? column.key)).join(',');
  const lines = (rows || []).map((row) => cols.map((column) => {
    if (Array.isArray(row)) return csvCell(row[cols.indexOf(column)]);
    return csvCell(row?.[column.key]);
  }).join(','));
  return [header, ...lines].join('\r\n');
}

/** Build a JSON or CSV file body from rows. `data` is used as-is for JSON. */
export function buildExport(format, { data, rows, columns }) {
  if (format === 'csv') return { text: toCsv(rows || data || [], columns), mime: 'text/csv', ext: 'csv' };
  return { text: JSON.stringify(data ?? rows ?? [], null, 2), mime: 'application/json', ext: 'json' };
}

/** Download rows/data as JSON or CSV. */
export function exportDataFile(format, basename, payload) {
  const file = buildExport(format, payload);
  downloadText(`${basename}.${file.ext}`, file.text, file.mime);
  return file;
}

/** Read a File or Blob as text. */
export function readFileText(file) {
  if (typeof file?.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error || new Error('Could not read that file.'));
    reader.readAsText(file);
  });
}
