// Browser regression test for the password-recovery deep link.
//
// Reproduces the ORIGINAL bug: the reset password succeeded on the server but the
// frontend showed "Permintaan belum berhasil. Periksa koneksi dan coba lagi."
// because api.resetPassword returns `data: null` and AuthScreen treated a falsy
// result as a failure.
//
// Requires the dev stack (Vite on :5173 + API on :3000) to be running AND the
// database to be the local PostgreSQL. The test creates a throwaway user, drives
// the real reset flow in Chromium, then removes the user.
//
// Run: node tests/browser-recovery.mjs

import crypto from 'node:crypto';
import { chromium } from 'playwright';
import bcrypt from 'bcryptjs';

const WEB = process.env.WEB_URL || 'http://127.0.0.1:5173';
const API = process.env.API_URL || 'http://127.0.0.1:3000';

const { pool } = await import('../backend/src/db.js');

let failures = 0;
function check(name, condition, detail = '') {
  if (condition) console.log(`  ✓ ${name}`);
  else { failures += 1; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const email = `recovery_${Date.now()}_${crypto.randomBytes(3).toString('hex')}@browser.test`;
const oldPassword = 'RecoveryOldPass123!';
const newPassword = 'RecoveryNewPass456!';

const inserted = await pool.query(
  "INSERT INTO users(email,display_name,password_hash,role,email_verified_at) VALUES(lower($1),'Recovery', $2,'user', now()) RETURNING id",
  [email, await bcrypt.hash(oldPassword, 10)]
);
const userId = inserted.rows[0].id;
await pool.query('INSERT INTO wallet_accounts(user_id) VALUES($1)', [userId]);

try {
  // Request a reset through the public endpoint (exactly what the "Lupa password?" form does).
  const forgot = await fetch(`${API}/api/auth/forgot-password`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  check('forgot-password returns 200', forgot.status === 200, `got ${forgot.status}`);

  // Read the raw token out of the queued email — this is what the user clicks.
  const row = await pool.query(
    `SELECT o.html FROM auth_tokens t JOIN email_outbox o ON o.token_hash = t.token_hash
     WHERE t.user_id=$1 AND t.kind='reset_password' ORDER BY t.created_at DESC LIMIT 1`, [userId]
  );
  const match = /token=([A-Za-z0-9_\-]+)/.exec(row.rows[0]?.html || '');
  check('reset email contains a token', Boolean(match));
  const rawToken = decodeURIComponent(match[1]);

  const browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('console', msg => { if (msg.type() === 'error') console.log('    console:', msg.text()); });

  // Open the deep link like the email button does.
  await page.goto(`${WEB}/?recovery=1&token=${encodeURIComponent(rawToken)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  check('reset screen is shown', (await page.locator('input[name=password]').count()) > 0);

  // The raw token must not remain in the address bar.
  const urlAfter = page.url();
  check('raw token stripped from the URL', !urlAfter.includes(rawToken), urlAfter);
  check('recovery flag kept in the URL', urlAfter.includes('recovery=1'));

  // Fill the form and submit.
  await page.locator('input[name=password]').fill(newPassword);
  await page.locator('input[name=confirm]').fill(newPassword);
  await page.locator('button[type=submit]').click();
  await page.waitForTimeout(3000);

  const body = await page.locator('body').innerText();
  // Successful reset must return user to login, not leave a stale recovery screen.
  check('generic error is NOT shown', !body.includes('Permintaan belum berhasil'), body.slice(0, 300));
  check('redirects to login page', new URL(page.url()).pathname === '/', page.url());
  check('login form is shown', (await page.locator('input[name=email]').count()) > 0 && /Selamat datang kembali/i.test(body), body.slice(0, 300));

  // The database must actually hold the new password.
  const pw = await pool.query('SELECT password_hash FROM users WHERE id=$1', [userId]);
  check('new password hash persisted', await bcrypt.compare(newPassword, pw.rows[0].password_hash));
  check('old password hash replaced', !(await bcrypt.compare(oldPassword, pw.rows[0].password_hash)));

  const newLogin = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: newPassword }),
  });
  check('login with new password succeeds', newLogin.status === 200, `got ${newLogin.status}`);
  const oldLogin = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: oldPassword }),
  });
  check('login with old password is rejected', oldLogin.status === 401, `got ${oldLogin.status}`);

  await browser.close();

  // Re-visiting the same link must be refused (single-use token).
  const browser2 = await chromium.launch();
  const page2 = await (await browser2.newContext()).newPage();
  await page2.goto(`${WEB}/?recovery=1&token=${encodeURIComponent(rawToken)}`, { waitUntil: 'domcontentloaded' });
  await page2.waitForTimeout(1500);
  await page2.locator('input[name=password]').fill('AnotherPass789!');
  await page2.locator('input[name=confirm]').fill('AnotherPass789!');
  await page2.locator('button[type=submit]').click();
  await page2.waitForTimeout(2500);
  const body2 = await page2.locator('body').innerText();
  check('reused token is rejected', /sudah digunakan|tidak valid/i.test(body2), body2.slice(0, 300));
  const pw2 = await pool.query('SELECT password_hash FROM users WHERE id=$1', [userId]);
  check('password not overwritten by a reused token', await bcrypt.compare(newPassword, pw2.rows[0].password_hash));
  await browser2.close();
} finally {
  await pool.query('DELETE FROM users WHERE id=$1', [userId]).catch(() => {});
  await pool.end();
}

console.log(failures === 0 ? '\nrecovery browser test: PASS' : `\nrecovery browser test: FAIL (${failures})`);
if (failures) process.exitCode = 1;
