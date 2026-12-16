let installPrompt = null;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener('appinstalled', () => { installPrompt = null; });
export const getInstallPrompt = () => installPrompt;
export const clearInstallPrompt = () => { installPrompt = null; window.dispatchEvent(new Event('saku-install-change')); };

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(error => console.warn('Mode offline belum aktif:', error));
  });
} else if (!import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Dev must never serve an old bundle: unregister any worker left by a preview/prod run.
  navigator.serviceWorker.getRegistrations().then(list => list.forEach(registration => registration.unregister())).catch(() => {});
}
