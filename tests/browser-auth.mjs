// Browser-level regression tests for the startup loading / auth gate deadlock.
//
// Requires the dev stack (Vite on :5173 + API on :3000) to be running.
// Usage: node tests/browser-auth.mjs
//
// These tests use Playwright to prove that the login screen actually renders
// after the runtime bootstrap completes — the original bug left it stuck on
// "Memuat SakuPintar…" forever.

import { chromium } from 'playwright';

const WEB = process.env.WEB_URL || 'http://127.0.0.1:5173';
const API = process.env.API_URL || 'http://127.0.0.1:3000';
const ADMIN_EMAIL = process.env.TEST_ADMIN_EMAIL || 'admin-test@saku.local';
const ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD || 'TestAdmin123!';
const USER_EMAIL = process.env.TEST_USER_EMAIL || 'user-test@saku.local';
const USER_PASSWORD = process.env.TEST_USER_PASSWORD || 'TestUser123!';

let failures = 0;
const results = [];

function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail });
  if (!condition) { failures += 1; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
  else console.log(`  ✓ ${name}`);
}

async function apiLogin(email, password) {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return { status: res.status, cookies };
}

async function apiSetMaintenance(enabled, message) {
  const admin = await apiLogin(ADMIN_EMAIL, ADMIN_PASSWORD);
  const cookie = admin.cookies.map(c => c.split(';')[0]).join('; ');
  const res = await fetch(`${API}/api/admin/maintenance`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ enabled, message }),
  });
  return res.status;
}

// Loading screen markers rendered by LoadingScreen.jsx / index.html fallback.
const LOADING_MARKERS = ['Memuat SakuPintar', 'Memeriksa sesi akunmu', 'Menyiapkan profil', 'Menyiapkan SakuPintar', 'Menunggu konfirmasi runtime'];

// Wait for the app to leave any loading screen and render a terminal state
// (login, dashboard, maintenance, or a connection/retry screen).
async function settle(page, timeout = 20000) {
  await page.waitForFunction((markers) => {
    const text = document.body.innerText || '';
    if (markers.some(m => text.includes(m))) return false;
    return text.includes('Masuk ke SakuPintar') || text.includes('Saldo') || text.includes('Dashboard')
      || text.includes('Belum terhubung') || text.includes('Sebentar, kami') || text.includes('perawatan')
      || text.includes('Selamat') || text.includes('dompet');
  }, LOADING_MARKERS, { timeout });
}

const browser = await chromium.launch();

async function newPage() {
  const context = await browser.newContext();
  const page = await context.newPage();
  return { context, page };
}

try {
  // ---------------------------------------------------------------------------
  console.log('\n[1] Fresh user, no session → login screen renders');
  {
    const { context, page } = await newPage();
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const text = await page.locator('body').innerText();
    check('login screen visible (not stuck loading)', text.includes('Masuk ke SakuPintar'));
    check('loading text gone', !text.includes('Memuat SakuPintar'));
    check('email input present', await page.locator('input[type=email]').count() > 0);
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[2] Backend offline → service-unavailable screen with retry, no fake login');
  {
    const { context, page } = await newPage();
    await page.route('**/api/**', route => route.abort());
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const text = await page.locator('body').innerText();
    check('shows connection failure screen', /Belum terhubung|koneksi|tidak dapat terhubung/i.test(text));
    check('does NOT show login form', !text.includes('Masuk ke SakuPintar'));
    check('retry button present', await page.getByRole('button', { name: /Coba Lagi/i }).count() > 0);
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[3] Runtime endpoint fails (500) → still resolves, no infinite loading');
  {
    const { context, page } = await newPage();
    await page.route('**/api/runtime/status', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, message: 'boom' }) }));
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const text = await page.locator('body').innerText();
    check('not stuck on loading', !text.includes('Memuat SakuPintar'));
    check('shows a recovery/connection screen (fail-safe)', /Belum terhubung|perawatan/i.test(text));
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[4] Runtime endpoint returns malformed JSON → still resolves');
  {
    const { context, page } = await newPage();
    await page.route('**/api/runtime/status', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true,"data":{"maintenance":"not-a-boolean"}}' }));
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const text = await page.locator('body').innerText();
    check('not stuck on loading', !text.includes('Memuat SakuPintar'));
    check('fail-safe screen shown', /Belum terhubung|perawatan/i.test(text));
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[5] API timeout (hanging /api/auth/me) → resolves, no infinite loading');
  {
    const { context, page } = await newPage();
    await page.route('**/api/auth/me', async route => { /* never fulfill */ });
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    // The client has a 12s timeout; allow slightly more for the terminal state.
    await settle(page, 20000);
    const text = await page.locator('body').innerText();
    check('not stuck on loading after timeout', !LOADING_MARKERS.some(m => text.includes(m)));
    check('shows timeout/connection message', /koneksi|terhubung|terlalu lambat/i.test(text));
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[6] Login → dashboard, then reload keeps session');
  {
    const { context, page } = await newPage();
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    await page.fill('input[type=email]', USER_EMAIL);
    await page.fill('input[type=password]', USER_PASSWORD);
    await page.getByRole('button', { name: /^Masuk$/ }).click();
    // Dashboard should appear without a manual refresh.
    await page.waitForFunction(() => {
      const t = document.body.innerText;
      return t.includes('Dashboard') || t.includes('Saldo') || t.includes('Selamat') || t.includes('dompet');
    }, { timeout: 20000 });
    const dashText = await page.locator('body').innerText();
    check('dashboard reached after login (no manual refresh)', /Saldo|Dashboard|Selamat|dompet/i.test(dashText));
    // Reload — session cookie should persist.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await settle(page);
    const afterReload = await page.locator('body').innerText();
    check('session persists after reload', !afterReload.includes('Masuk ke SakuPintar'));
    check('still not stuck loading after reload', !afterReload.includes('Memuat SakuPintar'));
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[7] Login failure → stays on login with error message');
  {
    const { context, page } = await newPage();
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    await page.fill('input[type=email]', USER_EMAIL);
    await page.fill('input[type=password]', 'definitely-wrong-password');
    await page.getByRole('button', { name: /^Masuk$/ }).click();
    await page.waitForFunction(() => /salah|invalid|gagal/i.test(document.body.innerText), { timeout: 15000 });
    const text = await page.locator('body').innerText();
    check('error shown on failed login', /salah|invalid|gagal/i.test(text));
    check('still on login screen', text.includes('Masuk ke SakuPintar'));
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[8] Maintenance enabled → maintenance screen; disabled → login returns');
  {
    await apiSetMaintenance(true, 'Pengujian maintenance otomatis.');
    const { context, page } = await newPage();
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const text = await page.locator('body').innerText();
    check('maintenance screen shown', /Sebentar, kami|PEMBARUAN APLIKASI|maintenance|perawatan/i.test(text));
    check('login form NOT shown during maintenance', !text.includes('Masuk ke SakuPintar'));
    await context.close();
    await apiSetMaintenance(false, 'Selesai.');
    const { context: ctx2, page: p2 } = await newPage();
    await p2.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(p2);
    const text2 = await p2.locator('body').innerText();
    check('login screen returns after maintenance disabled', text2.includes('Masuk ke SakuPintar'));
    await ctx2.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[9] Existing valid session (injected cookie) → dashboard');
  {
    const login = await apiLogin(USER_EMAIL, USER_PASSWORD);
    const cookie = login.cookies.map(c => c.split(';')[0]).join('; ');
    const [name, value] = cookie.split('=');
    const context = await browser.newContext();
    await context.addCookies([{ name, value, domain: '127.0.0.1', path: '/' }]);
    const page = await context.newPage();
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const text = await page.locator('body').innerText();
    check('valid session goes straight to dashboard', /Saldo|Dashboard|Selamat|dompet/i.test(text));
    check('login form not shown', !text.includes('Masuk ke SakuPintar'));
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[10] Expired/invalid session cookie → login screen (not error)');
  {
    const context = await browser.newContext();
    await context.addCookies([{ name: 'saku_session', value: 'invalid-token-value', domain: '127.0.0.1', path: '/' }]);
    const page = await context.newPage();
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const text = await page.locator('body').innerText();
    check('expired session shows login screen', text.includes('Masuk ke SakuPintar'));
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[11] Retry after backend recovers');
  {
    const { context, page } = await newPage();
    let failApi = true;
    await page.route('**/api/**', route => failApi ? route.abort() : route.continue());
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const failedText = await page.locator('body').innerText();
    check('starts on connection failure screen', /Belum terhubung|koneksi/i.test(failedText));
    // Recover the backend and retry.
    failApi = false;
    await page.getByRole('button', { name: /Coba Lagi/i }).first().click();
    await settle(page);
    const recovered = await page.locator('body').innerText();
    check('recovers to login screen after retry', recovered.includes('Masuk ke SakuPintar'));
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[12] Concurrent authentication requests do not wedge the UI');
  {
    const { context, page } = await newPage();
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    // Fire several parallel /api/auth/me + runtime calls to simulate a race.
    await page.evaluate(() => Promise.all([
      fetch('/api/auth/me', { credentials: 'include' }),
      fetch('/api/auth/me', { credentials: 'include' }),
      fetch('/api/runtime/status', { credentials: 'include' }),
      fetch('/api/runtime/status', { credentials: 'include' }),
    ]));
    await page.waitForTimeout(1500);
    const text = await page.locator('body').innerText();
    check('still responsive after concurrent requests', text.includes('Masuk ke SakuPintar'));
    check('not stuck loading', !text.includes('Memuat SakuPintar'));
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[13] Service worker dev cleanup: no stale cache served');
  {
    const { context, page } = await newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const swCount = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return -1;
      const regs = await navigator.serviceWorker.getRegistrations();
      return regs.length;
    });
    check('no service worker registered in dev', swCount === 0, `registrations=${swCount}`);
    check('no page errors', errors.length === 0, errors.join('; '));
    await context.close();
  }

  // ---------------------------------------------------------------------------
  console.log('\n[14] Module graph loads cleanly (no failed module requests)');
  {
    const { context, page } = await newPage();
    const failed = [];
    page.on('requestfailed', r => { if (r.url().includes('/src/')) failed.push(`${r.url()} ${r.failure()?.errorText}`); });
    const badResponses = [];
    page.on('response', r => { if (r.url().includes('/src/') && r.status() >= 400) badResponses.push(`${r.status()} ${r.url()}`); });
    await page.goto(WEB, { waitUntil: 'domcontentloaded' });
    await settle(page);
    check('no failed /src/ module requests', failed.length === 0, failed.join('; '));
    check('no 4xx/5xx /src/ responses', badResponses.length === 0, badResponses.join('; '));
    await context.close();
  }

} finally {
  await browser.close();
}

console.log(`\n${'='.repeat(60)}`);
console.log(`Results: ${results.length - failures}/${results.length} passed`);
if (failures > 0) { console.error(`${failures} check(s) FAILED`); process.exit(1); }
console.log('All browser auth tests passed.');
