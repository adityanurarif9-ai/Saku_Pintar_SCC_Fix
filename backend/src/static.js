import express from 'express';
import path from 'node:path';
import fs from 'node:fs';

// Directory containing the Vite production build. The Docker image copies the
// built frontend into `/app/dist`, so the path is resolved relative to the
// project root (the directory the backend process starts from) rather than the
// module location. An explicit STATIC_DIR env override wins.
export const staticDir = path.resolve(
  process.env.STATIC_DIR || path.join(process.cwd(), 'dist')
);

const indexFile = path.join(staticDir, 'index.html');
const hasBuild = fs.existsSync(indexFile);

if (!hasBuild) {
  // Keep the API-only development flow working: with no build present we simply
  // do not register the SPA handler.
  console.warn(`[static] No frontend build found at ${staticDir}. Serving API only.`);
}

// Vite emits content-hashed asset filenames under /assets, so those can be
// cached aggressively. Everything else (index.html, manifest, sw.js, logos)
// must be revalidated so a new deploy is picked up immediately.
const setHeaders = (res, filePath) => {
  const relative = path.relative(staticDir, filePath).split(path.sep).join('/');
  if (relative.startsWith('assets/')) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (relative === 'sw.js') {
    // Service worker must always be revalidated to detect new versions.
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Service-Worker-Allowed', '/');
  } else if (relative === 'index.html') {
    res.setHeader('Cache-Control', 'no-cache');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=3600');
  }
};

/**
 * Register the static frontend + SPA fallback on the Express app.
 * Must be mounted AFTER all /api routes so API 404s are never swallowed.
 */
export function mountStatic(app) {
  if (!hasBuild) return;

  // Serve the built files (assets, manifest, sw.js, icons, etc.).
  app.use(
    express.static(staticDir, {
      index: false, // we handle index.html ourselves so caching headers are explicit
      etag: true,
      lastModified: true,
      setHeaders,
      // Never fall back to index.html for a missing file in static — let the
      // SPA handler below decide (it only responds to GET navigations).
      fallthrough: true,
    })
  );

  // SPA fallback: a non-API GET for a path with NO file extension is a client
  // route, so return index.html. A request that carries an extension (.js, .css,
  // .png, .json, ...) is a missing static asset and falls through to a real 404
  // instead of silently returning HTML (which would break script loading).
  // /api/* is excluded so unknown API routes keep their JSON 404.
  app.get(/^(?!\/api\/).*/, (req, res, next) => {
    if (path.extname(req.path)) return next();
    res.setHeader('Cache-Control', 'no-cache');
    // Resolve inside the allowed static root. Sending an absolute filename can
    // be rejected as a dotfile when a checkout lives under .codex/.config.
    res.sendFile('index.html', { root: staticDir });
  });
}
