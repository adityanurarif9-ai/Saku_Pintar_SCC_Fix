let installPrompt = null;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener('appinstalled', () => { installPrompt = null; });
export const getInstallPrompt = () => installPrompt;
export const clearInstallPrompt = () => { installPrompt = null; window.dispatchEvent(new Event('saku-install-change')); };

// Remove every cache this app created. Used by dev cleanup and by the "clear old
// cache" recovery path so a renamed asset or a stale bundle can never be served.
export async function clearAppCaches() {
  if (typeof caches === 'undefined') return;
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('sakupintar-')).map(key => caches.delete(key)));
  } catch { /* cache API unavailable (private mode, tests) */ }
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(registration => {
      // Poll for a new deployment so an open tab can pick it up without a manual reload.
      const check = () => registration.update().catch(() => {});
      setInterval(check, 60 * 60 * 1000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
      // When a new worker takes over, reload once so the tab runs the current bundle.
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading) return;
        reloading = true;
        window.location.reload();
      });
    }).catch(error => console.warn('Mode offline belum aktif:', error));
  });
} else if (!import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Dev must never serve an old bundle: unregister any worker left by a preview/prod
  // run AND drop its caches. Unregistering alone leaves the old cache entries behind,
  // which previously made a renamed module resolve to a stale (missing) URL.
  navigator.serviceWorker.getRegistrations()
    .then(list => Promise.all(list.map(registration => registration.unregister())))
    .then(clearAppCaches)
    .catch(() => {});
}
