// Cookie-free aggregate counts for the Tungsten suite.
// Sends only the app name and one event name to the suite site counter.
// No cookies, no IDs, no personal data. Offline use and single-file builds send nothing.
// Copy this file into an app and change APP to the app id: xray, write, calc or openpolyglot.

const ENDPOINT = 'https://tungsten-suite.tungsten-org.workers.dev/api/event';
const APP = 'xray';
const VISIT_KEY = 'tungsten:last-visit-day';

function dayKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isSingleFile() {
  return Boolean(window.__TUNGSTEN_SINGLE_FILE__ || window.__OPENPOLYGLOT_SINGLE_FILE__);
}

/** Send one anonymous count. Never throws and never blocks the app. */
export function trackEvent(event) {
  try {
    if (isSingleFile()) return;
    if (!/^https?:$/.test(location.protocol)) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const body = JSON.stringify({ app: APP, event: String(event) });
    if (typeof navigator.sendBeacon === 'function' && navigator.sendBeacon(ENDPOINT, body)) return;
    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      body,
      keepalive: true
    }).catch(() => {});
  } catch (error) {
    // Counting must never break the app.
  }
}

/** Count a page open, and a return visit when the last visit was on an earlier day. */
export function trackPageView() {
  const today = dayKey();
  let previous = null;
  try {
    previous = localStorage.getItem(VISIT_KEY);
    localStorage.setItem(VISIT_KEY, today);
  } catch (error) {
    // Storage can be blocked.
  }
  trackEvent('page_view');
  if (previous && previous !== today) trackEvent('return_visit');
}
