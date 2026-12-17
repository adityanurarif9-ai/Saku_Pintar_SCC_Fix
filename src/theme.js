// SakuPintar ships a single Light theme.
//
// Dark mode was removed: there is no theme switcher, no `data-theme` attribute and
// no `prefers-color-scheme` detection any more. This module only makes sure the
// document is pinned to Light Mode (so native controls — inputs, scrollbars,
// autofill — also render light) and migrates any stored dark-mode preference from
// earlier versions to the light default.

// Key used by the removed theme switcher. Kept here only so legacy values can be
// cleaned up; the value is never read to decide a theme.
const LEGACY_STORAGE_KEY = 'sakupintar:theme:v1';
const LIGHT_BACKGROUND = '#ffffff';

export function applyLightTheme() {
  if (typeof document === 'undefined') return 'light';
  const root = document.documentElement;
  if (!root) return 'light';
  // Drop any theme attributes a cached/older build may have left behind.
  delete root.dataset.theme;
  delete root.dataset.themeMode;
  root.style.colorScheme = 'light';
  const meta = document.querySelector && document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', LIGHT_BACKGROUND);
  return 'light';
}

/**
 * Remove a stored dark-mode preference from previous releases.
 * Safe to call on every boot: it never throws (private mode / blocked storage) and
 * never touches account, wallet or language data.
 */
export function clearStoredThemePreference() {
  try { localStorage.removeItem(LEGACY_STORAGE_KEY); } catch { /* storage may be blocked */ }
  return 'light';
}

// Apply as early as this module is imported (guards against SSR / tests).
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  clearStoredThemePreference();
  applyLightTheme();
}
