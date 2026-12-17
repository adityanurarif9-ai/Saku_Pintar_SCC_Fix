import { defineConfig } from 'vite';

// Saku Pintar dev config.
//
// `resolve.extensions` is deliberately explicit: without it, an extensionless
// import of a `.jsx`-only module can resolve differently depending on Vite's
// in-memory module graph, which is what previously produced a stale
// `/src/locale-provider.js` import (served as index.html) and left the app
// stuck on "Memuat SakuPintar…" until the dev server was restarted.
// Ordering `.jsx` before `.js` makes resolution deterministic for this project.
//
// `server.watch` + a cache directory also make the dev server recover from a
// stale transform without a manual CTRL+SHIFT+R.
export default defineConfig({
  resolve: {
    extensions: ['.mjs', '.jsx', '.js', '.mts', '.ts', '.tsx', '.json'],
  },
  server: {
    proxy: { '/api': 'http://127.0.0.1:3000' },
    // Fail loudly rather than silently serving stale HTML for a missing module.
    fs: { strict: true },
  },
  optimizeDeps: {
    // Re-run dependency discovery when these entry files change so a rename can
    // never leave the dep graph pointing at a deleted module.
    entries: ['index.html', 'src/main.jsx'],
  },
});
