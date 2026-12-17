// Centralised theme management for Saku Pintar.
// Three modes: light | dark | system. Persisted to localStorage so the theme is
// applied before React renders (no white flash) and survives reloads / restarts.
const STORAGE_KEY = 'sakupintar:theme:v1';
const VALID = ['light', 'dark', 'system'];
const mediaQuery = '(prefers-color-scheme: dark)';

function safeGet() {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}
function safeSet(value) {
  try { localStorage.setItem(STORAGE_KEY, value); return true; } catch { return false; }
}

export function getStoredTheme() {
  const stored = safeGet();
  return VALID.includes(stored) ? stored : 'system';
}

export function systemPrefersDark() {
  try { return window.matchMedia(mediaQuery).matches; } catch { return false; }
}

export function resolveTheme(mode) {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return systemPrefersDark() ? 'dark' : 'light';
}

export function applyTheme(mode = getStoredTheme()) {
  const resolved = resolveTheme(mode);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themeMode = mode;
  root.style.colorScheme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0b1220' : '#ffffff');
  return resolved;
}

export function setThemeMode(mode) {
  if (!VALID.includes(mode)) mode = 'system';
  safeSet(mode);
  return applyTheme(mode);
}

/**
 * Subscribe to OS-level colour scheme changes. Returns an unsubscribe function.
 * When mode is 'system' the DOM is updated live; light/dark stay pinned.
 */
export function watchSystemTheme() {
  let mq;
  try { mq = window.matchMedia(mediaQuery); } catch { return () => {}; }
  const onChange = () => { if (getStoredTheme() === 'system') applyTheme('system'); };
  if (mq.addEventListener) mq.addEventListener('change', onChange);
  else if (mq.addListener) mq.addListener(onChange);
  return () => {
    if (mq.removeEventListener) mq.removeEventListener('change', onChange);
    else if (mq.removeListener) mq.removeListener(onChange);
  };
}

// Apply as early as this module is imported (guards against SSR / tests).
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  applyTheme();
  watchSystemTheme();
}
