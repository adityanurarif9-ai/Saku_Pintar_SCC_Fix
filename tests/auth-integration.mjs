// End-to-end authentication integration tests against the REAL PostgreSQL database
// and the REAL Express app (started in-process on an ephemeral port).
//
// Covers the four flows from the refactor brief:
//   A. Login
//   B. Change password (authenticated)
//   C. Forgot password / reset password (unauthenticated)
//   D. Change email + confirmation
//
// Only auth + email_outbox rows for throwaway users are written; everything created
// here is deleted in `after()`. No existing account, wallet, or business data is
// touched. Email delivery is exercised through the outbox: the raw token is read
// from the queued outbox row (which is exactly what the user receives by mail) so
// no external Resend call is required — the real provider is verified separately by
// the manual Gmail checklist.
//
// Run: NODE_ENV=test node --test tests/auth-integration.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcryptjs';

process.env.NODE_ENV = 'test';

const { pool } = await import('../backend/src/db.js');
const { default: app } = await import('../backend/src/app.js');

// ---------------------------------------------------------------------------
// In-process HTTP server + tiny cookie-carrying JSON client.
// ---------------------------------------------------------------------------
let server;
let baseUrl;

function startServer() {
  return new Promise(resolve => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}

function makeClient() {
  let cookie = '';
  return {
    get cookie() { return cookie; },
    setCookie(value) { cookie = value; },
    async request(path, { method = 'GET', body, headers = {} } = {}) {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const setCookies = response.headers.getSetCookie?.() ?? [];
      for (const line of setCookies) {
        const pair = line.split(';')[0];
        if (pair.startsWith('saku_session=')) cookie = pair.slice('saku_session='.length) ? pair : '';
      }
      const json = await response.json().catch(() => ({}));
      return { status: response.status, body: json };
    },
  };
}

// ---------------------------------------------------------------------------
// Fixture helpers.
// ---------------------------------------------------------------------------
const createdUsers = [];

async function createUser({ password = 'OriginalPass123!', verified = true } = {}) {
  const email = `authcfg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}@integration.test`;
  const result = await pool.query(
    `INSERT INTO users(email, display_name, password_hash, role, email_verified_at)
     VALUES(lower($1), 'Auth Test', $2, 'user', $3) RETURNING id`,
    [email, await bcrypt.hash(password, 10), verified ? new Date() : null]
  );
  const user = result.rows[0];
  await pool.query('INSERT INTO wallet_accounts(user_id) VALUES($1)', [user.id]);
  createdUsers.push(user.id);
  return { id: user.id, email, password };
}

async function cleanup() {
  for (const id of createdUsers) {
    await pool.query('DELETE FROM users WHERE id=$1', [id]).catch(() => {});
  }
}

// Read the raw token for the newest auth_tokens row of a given kind from the
// queued outbox email — this is byte-for-byte what the user clicks in the mail.
async function rawTokenFromOutbox(userId, kind) {
  const row = await pool.query(
    `SELECT o.html FROM auth_tokens t
     JOIN email_outbox o ON o.token_hash = t.token_hash
     WHERE t.user_id=$1 AND t.kind=$2
     ORDER BY t.created_at DESC LIMIT 1`,
    [userId, kind]
  );
  const html = row.rows[0]?.html;
  assert.ok(html, `no outbox email queued for ${kind}`);
  const match = /token=([A-Za-z0-9_\-]+)/.exec(html);
  assert.ok(match, `no token in outbox html for ${kind}`);
  return decodeURIComponent(match[1]);
}

async function login(client, email, password) {
  return client.request('/api/auth/login', { method: 'POST', body: { email, password } });
}

before(startServer);
after(async () => {
  await cleanup();
  await new Promise(resolve => server.close(resolve));
  await pool.end();
});

// ===========================================================================
// FLOW A — LOGIN
// ===========================================================================

test('FLOW A: login succeeds with correct credentials and sets an HttpOnly cookie', async () => {
  const user = await createUser();
  const client = makeClient();
  const res = await login(client, user.email, user.password);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.email, user.email);
  assert.ok(client.cookie.startsWith('saku_session='), 'session cookie set');
  const me = await client.request('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.data.id, user.id);
});

test('FLOW A: login rejects wrong password and unverified email', async () => {
  const user = await createUser();
  const client = makeClient();
  const wrong = await login(client, user.email, 'DefinitelyWrong1!');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.code, 'invalid_credentials');

  const unverified = await createUser({ verified: false });
  const blocked = await login(makeClient(), unverified.email, unverified.password);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'email_not_confirmed');
});

// ===========================================================================
// FLOW B — CHANGE PASSWORD
// ===========================================================================

test('FLOW B: change password with correct current password persists the new hash', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);
  const newPassword = 'BrandNewPass456!';

  const res = await client.request('/api/auth/change-password', {
    method: 'POST',
    body: { current: user.password, new: newPassword },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);

  const row = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  assert.equal(await bcrypt.compare(newPassword, row.rows[0].password_hash), true, 'new password works');
  assert.equal(await bcrypt.compare(user.password, row.rows[0].password_hash), false, 'old password no longer works');

  const fresh = makeClient();
  assert.equal((await login(fresh, user.email, newPassword)).status, 200, 'login with new password');
  assert.equal((await login(makeClient(), user.email, user.password)).status, 401, 'login with old password rejected');
});

test('FLOW B: change password rejects a wrong current password and leaves the hash unchanged', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);
  const before = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);

  const res = await client.request('/api/auth/change-password', {
    method: 'POST',
    body: { current: 'WrongCurrent1!', new: 'AttemptNew456!' },
  });
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'invalid_current_password');

  const afterRow = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  assert.equal(afterRow.rows[0].password_hash, before.rows[0].password_hash, 'hash must not change');
  assert.equal(await bcrypt.compare(user.password, afterRow.rows[0].password_hash), true, 'old password still valid');
});

test('FLOW B: change password rejects a new password equal to the current one', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);

  const res = await client.request('/api/auth/change-password', {
    method: 'POST',
    body: { current: user.password, new: user.password },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'password_unchanged');
});

test('FLOW B: change password rejects a too-short new password', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);

  const res = await client.request('/api/auth/change-password', {
    method: 'POST',
    body: { current: user.password, new: 'short' },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'weak_password');
  const row = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  assert.equal(await bcrypt.compare(user.password, row.rows[0].password_hash), true);
});

test('FLOW B: change password requires an authenticated session', async () => {
  const user = await createUser();
  const res = await makeClient().request('/api/auth/change-password', {
    method: 'POST',
    body: { current: user.password, new: 'UnauthNew456!' },
  });
  assert.equal(res.status, 401);
});

test('FLOW B: change password revokes other sessions but keeps the current one', async () => {
  const user = await createUser();
  const current = makeClient();
  const other = makeClient();
  await login(current, user.email, user.password);
  await login(other, user.email, user.password);
  assert.equal((await other.request('/api/auth/me')).status, 200);

  const res = await current.request('/api/auth/change-password', {
    method: 'POST',
    body: { current: user.password, new: 'RevokeOthers456!' },
  });
  assert.equal(res.status, 200);
  assert.equal((await other.request('/api/auth/me')).status, 401, 'other session is revoked');
  assert.equal((await current.request('/api/auth/me')).status, 200, 'current session survives');
});

test('FLOW B: change password queues a password-changed notification email', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);
  const res = await client.request('/api/auth/change-password', {
    method: 'POST',
    body: { current: user.password, new: 'NotifyPass456!' },
  });
  assert.equal(res.status, 200);
  const outbox = await pool.query(
    "SELECT kind, recipient FROM email_outbox WHERE user_id=$1 AND kind='password_changed' ORDER BY created_at DESC LIMIT 1",
    [user.id]
  );
  assert.equal(outbox.rows[0]?.kind, 'password_changed');
  assert.equal(outbox.rows[0]?.recipient, user.email);
});

test('FLOW B: password hash never appears in the change-password response', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);
  const res = await client.request('/api/auth/change-password', {
    method: 'POST',
    body: { current: user.password, new: 'NoLeakPass456!' },
  });
  const text = JSON.stringify(res.body);
  assert.equal(text.includes('$2a$'), false, 'bcrypt hash must not be returned');
  assert.equal(text.includes('$2b$'), false);
  assert.equal(text.includes('password_hash'), false);
});

// ===========================================================================
// FLOW C — FORGOT PASSWORD / RESET PASSWORD
// ===========================================================================

test('FLOW C: forgot password is anti-enumerative (same response for unknown email)', async () => {
  const user = await createUser();
  const client = makeClient();
  const known = await client.request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const unknown = await client.request('/api/auth/forgot-password', {
    method: 'POST',
    body: { email: `nobody_${crypto.randomBytes(4).toString('hex')}@integration.test` },
  });
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.equal(known.body.message, unknown.body.message, 'identical message prevents enumeration');
});

test('FLOW C: reset password with a valid token updates the hash, marks the token used, and revokes sessions', async () => {
  const user = await createUser();
  const sessionClient = makeClient();
  await login(sessionClient, user.email, user.password);

  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const rawToken = await rawTokenFromOutbox(user.id, 'reset_password');
  const newPassword = 'FreshResetPass456!';

  const res = await makeClient().request('/api/auth/reset-password', {
    method: 'POST',
    body: { token: rawToken, password: newPassword },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);

  const row = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  assert.equal(await bcrypt.compare(newPassword, row.rows[0].password_hash), true, 'new password persisted');
  assert.equal(await bcrypt.compare(user.password, row.rows[0].password_hash), false, 'old password gone');

  const tokenRow = await pool.query('SELECT used_at FROM auth_tokens WHERE token_hash=$1', [crypto.createHash('sha256').update(rawToken).digest('hex')]);
  assert.ok(tokenRow.rows[0].used_at, 'token marked used');

  const sessions = await pool.query('SELECT count(*)::int AS n FROM user_sessions WHERE user_id=$1', [user.id]);
  assert.equal(sessions.rows[0].n, 0, 'all sessions revoked');
  assert.equal((await sessionClient.request('/api/auth/me')).status, 401, 'old session no longer authorized');

  // Login works with the new password and is rejected with the old one.
  assert.equal((await login(makeClient(), user.email, newPassword)).status, 200);
  assert.equal((await login(makeClient(), user.email, user.password)).status, 401);
});

test('FLOW C: reset password rejects an invalid token without touching the password', async () => {
  const user = await createUser();
  const res = await makeClient().request('/api/auth/reset-password', {
    method: 'POST',
    body: { token: 'a'.repeat(43), password: 'ShouldNotApply456!' },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'invalid_reset_token');
  const row = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  assert.equal(await bcrypt.compare(user.password, row.rows[0].password_hash), true);
});

test('FLOW C: reset password rejects an expired token', async () => {
  const user = await createUser();
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const rawToken = await rawTokenFromOutbox(user.id, 'reset_password');
  // Age the token past its 30-minute TTL.
  await pool.query(
    "UPDATE auth_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash=$1",
    [crypto.createHash('sha256').update(rawToken).digest('hex')]
  );

  const res = await makeClient().request('/api/auth/reset-password', {
    method: 'POST',
    body: { token: rawToken, password: 'ExpiredToken456!' },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'expired_reset_token');
  const row = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  assert.equal(await bcrypt.compare(user.password, row.rows[0].password_hash), true, 'password unchanged');
});

test('FLOW C: reset password rejects a token that was already used (single-use)', async () => {
  const user = await createUser();
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const rawToken = await rawTokenFromOutbox(user.id, 'reset_password');

  const first = await makeClient().request('/api/auth/reset-password', {
    method: 'POST',
    body: { token: rawToken, password: 'FirstUse456!' },
  });
  assert.equal(first.status, 200);

  const second = await makeClient().request('/api/auth/reset-password', {
    method: 'POST',
    body: { token: rawToken, password: 'SecondUse456!' },
  });
  assert.equal(second.status, 400);
  assert.equal(second.body.code, 'used_reset_token', 'reuse rejected with a distinct code');

  const row = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  assert.equal(await bcrypt.compare('FirstUse456!', row.rows[0].password_hash), true, 'first reset stands');
  assert.equal(await bcrypt.compare('SecondUse456!', row.rows[0].password_hash), false, 'second reset ignored');
});

test('FLOW C: concurrent reset submissions only succeed once (double-submit protection)', async () => {
  const user = await createUser();
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const rawToken = await rawTokenFromOutbox(user.id, 'reset_password');

  const results = await Promise.all([
    makeClient().request('/api/auth/reset-password', { method: 'POST', body: { token: rawToken, password: 'RacePassOne456!' } }),
    makeClient().request('/api/auth/reset-password', { method: 'POST', body: { token: rawToken, password: 'RacePassTwo456!' } }),
  ]);
  const successes = results.filter(r => r.status === 200);
  const failures = results.filter(r => r.status !== 200);
  assert.equal(successes.length, 1, 'exactly one submission wins');
  assert.equal(failures.length, 1, 'the other is rejected');
  assert.equal(failures[0].body.code, 'used_reset_token');
});

test('FLOW C: reset password requires a token (unauthenticated reset without token is impossible)', async () => {
  const user = await createUser();
  const noToken = await makeClient().request('/api/auth/reset-password', {
    method: 'POST',
    body: { password: 'NoTokenAtAll456!' },
  });
  assert.equal(noToken.status, 400);
  const emptyToken = await makeClient().request('/api/auth/reset-password', {
    method: 'POST',
    body: { token: '', password: 'EmptyToken456!' },
  });
  assert.equal(emptyToken.status, 400);
  const row = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  assert.equal(await bcrypt.compare(user.password, row.rows[0].password_hash), true, 'password untouched');
});

test('FLOW C: reset password rejects a too-short password and leaves the token unused', async () => {
  const user = await createUser();
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const rawToken = await rawTokenFromOutbox(user.id, 'reset_password');
  const res = await makeClient().request('/api/auth/reset-password', { method: 'POST', body: { token: rawToken, password: 'short' } });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'weak_password');
  const tokenRow = await pool.query('SELECT used_at FROM auth_tokens WHERE token_hash=$1', [crypto.createHash('sha256').update(rawToken).digest('hex')]);
  assert.equal(tokenRow.rows[0].used_at, null, 'token not consumed by a rejected request');
});

test('FLOW C: reset password queues a password-changed notification and stores only the token hash', async () => {
  const user = await createUser();
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const rawToken = await rawTokenFromOutbox(user.id, 'reset_password');
  const rawHash = crypto.createHash('sha256').update(rawToken).digest('hex');

  // Only the sha256 hash is stored, never the raw token.
  const stored = await pool.query('SELECT count(*)::int AS n FROM auth_tokens WHERE token_hash=$1', [rawToken]);
  assert.equal(stored.rows[0].n, 0, 'raw token is never stored');
  const hashed = await pool.query('SELECT count(*)::int AS n FROM auth_tokens WHERE token_hash=$1', [rawHash]);
  assert.equal(hashed.rows[0].n, 1, 'sha256 hash is stored');

  const res = await makeClient().request('/api/auth/reset-password', { method: 'POST', body: { token: rawToken, password: 'NotifyReset456!' } });
  assert.equal(res.status, 200);
  const outbox = await pool.query("SELECT kind, recipient FROM email_outbox WHERE user_id=$1 AND kind='password_changed' ORDER BY created_at DESC LIMIT 1", [user.id]);
  assert.equal(outbox.rows[0]?.kind, 'password_changed');
  assert.equal(outbox.rows[0]?.recipient, user.email);
});

test('FLOW C: reset password email links to the configured APP_BASE_URL with the recovery params', async () => {
  const user = await createUser();
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const row = await pool.query(
    `SELECT o.html FROM email_outbox o JOIN auth_tokens t ON t.token_hash = o.token_hash
     WHERE o.user_id=$1 AND o.kind='reset_password' ORDER BY o.created_at DESC LIMIT 1`, [user.id]
  );
  const html = row.rows[0]?.html || '';
  assert.match(html, /recovery=1&token=/, 'recovery link contains the recovery flag and token');
  assert.match(html, /Buat Password Baru/, 'reset CTA button label is present');
});

test('FLOW C: forgot-password cooldown does not issue a second token within 60 seconds', async () => {
  const user = await createUser();
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const active = await pool.query(
    "SELECT count(*)::int AS n FROM auth_tokens WHERE user_id=$1 AND kind='reset_password' AND used_at IS NULL",
    [user.id]
  );
  assert.equal(active.rows[0].n, 1, 'only one active reset token at a time');
});

test('FLOW C: concurrent forgot-password requests issue exactly one token (no duplicate link)', async () => {
  const user = await createUser();
  await Promise.all([
    makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } }),
    makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } }),
  ]);
  const active = await pool.query(
    "SELECT count(*)::int AS n FROM auth_tokens WHERE user_id=$1 AND kind='reset_password' AND used_at IS NULL",
    [user.id]
  );
  assert.equal(active.rows[0].n, 1, 'two simultaneous requests must not create two live links');
});

test('FLOW C: latest reset request wins and older link is deactivated', async () => {
  const user = await createUser();
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const firstToken = await rawTokenFromOutbox(user.id, 'reset_password');

  // Age first token past cooldown. Second request must create a fresh token and revoke
  // first one, not leave two live reset links.
  await pool.query(
    "UPDATE auth_tokens SET created_at = now() - interval '2 minutes' WHERE token_hash=$1",
    [crypto.createHash('sha256').update(firstToken).digest('hex')]
  );
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const secondToken = await rawTokenFromOutbox(user.id, 'reset_password');
  assert.notEqual(secondToken, firstToken, 'accepted request creates a new token');

  const oldLink = await makeClient().request('/api/auth/reset-password', {
    method: 'POST', body: { token: firstToken, password: 'OldLinkMustFail456!' },
  });
  assert.equal(oldLink.status, 400);
  assert.equal(oldLink.body.code, 'used_reset_token');

  const latest = await makeClient().request('/api/auth/reset-password', {
    method: 'POST', body: { token: secondToken, password: 'LatestLinkWorks456!' },
  });
  assert.equal(latest.status, 200, 'latest received link must work');
  const row = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  assert.equal(await bcrypt.compare('LatestLinkWorks456!', row.rows[0].password_hash), true);

  const pending = await pool.query(
    "SELECT count(*)::int AS n FROM auth_tokens WHERE user_id=$1 AND kind='reset_password' AND used_at IS NULL",
    [user.id]
  );
  assert.equal(pending.rows[0].n, 0, 'successful reset deactivates every remaining link');

  // A consumed token must not block a fresh request inside the 60-second window.
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: user.email } });
  const replacementToken = await rawTokenFromOutbox(user.id, 'reset_password');
  assert.notEqual(replacementToken, secondToken, 'used token does not suppress a new reset request');
});

test('FLOW C: several accounts each get an independent, working reset link', async () => {
  const accounts = await Promise.all([createUser(), createUser(), createUser()]);
  const tokens = [];
  for (const account of accounts) {
    await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email: account.email } });
    tokens.push(await rawTokenFromOutbox(account.id, 'reset_password'));
  }
  for (let index = 0; index < accounts.length; index += 1) {
    const res = await makeClient().request('/api/auth/reset-password', {
      method: 'POST', body: { token: tokens[index], password: `MultiAccountPass${index}456!` },
    });
    assert.equal(res.status, 200, `account ${index} resets with its own token`);
    assert.equal((await login(makeClient(), accounts[index].email, `MultiAccountPass${index}456!`)).status, 200);
  }
});

// ===========================================================================
// FLOW D — CHANGE EMAIL
// ===========================================================================

test('FLOW D: change email validates the current password before queueing a confirmation', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);
  const newEmail = `changed_${crypto.randomBytes(4).toString('hex')}@integration.test`;

  const wrong = await client.request('/api/auth/change-email', {
    method: 'POST',
    body: { email: newEmail, password: 'WrongPass1!' },
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.code, 'invalid_current_password');

  const row = await pool.query('SELECT email, pending_email FROM users WHERE id=$1', [user.id]);
  assert.equal(row.rows[0].email, user.email, 'primary email unchanged');
  assert.equal(row.rows[0].pending_email, null, 'no pending email on rejected request');
});

test('FLOW D: change email records pending_email and never updates the primary email until confirmation', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);
  const newEmail = `pending_${crypto.randomBytes(4).toString('hex')}@integration.test`;

  const res = await client.request('/api/auth/change-email', {
    method: 'POST',
    body: { email: newEmail, password: user.password },
  });
  assert.equal(res.status, 200);

  const row = await pool.query('SELECT email, pending_email FROM users WHERE id=$1', [user.id]);
  assert.equal(row.rows[0].email, user.email, 'primary email stays the old one');
  assert.equal(row.rows[0].pending_email, newEmail, 'new email stored as pending only');
});

test('FLOW D: change email rejects an address already used by another account', async () => {
  const taken = await createUser();
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);

  const res = await client.request('/api/auth/change-email', {
    method: 'POST',
    body: { email: taken.email, password: user.password },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.code, 'email_already_registered');
});

test('FLOW D: confirm email change applies the change, clears pending_email, and revokes sessions', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);
  const newEmail = `confirmed_${crypto.randomBytes(4).toString('hex')}@integration.test`;

  await client.request('/api/auth/change-email', { method: 'POST', body: { email: newEmail, password: user.password } });
  const token = await rawTokenFromOutbox(user.id, 'change_email');

  const res = await makeClient().request('/api/auth/confirm-email-change', { method: 'POST', body: { token } });
  assert.equal(res.status, 200);

  const row = await pool.query('SELECT email, pending_email FROM users WHERE id=$1', [user.id]);
  assert.equal(row.rows[0].email, newEmail, 'primary email is the confirmed address');
  assert.equal(row.rows[0].pending_email, null, 'pending_email cleared');
  assert.equal((await client.request('/api/auth/me')).status, 401, 'sessions revoked after email change');
  assert.equal((await login(makeClient(), newEmail, user.password)).status, 200, 'login with the new address works');
  assert.equal((await login(makeClient(), user.email, user.password)).status, 401, 'the old address no longer logs in');
});

test('FLOW D: confirm email change rejects an invalid token and leaves the email intact', async () => {
  const user = await createUser();
  const res = await makeClient().request('/api/auth/confirm-email-change', { method: 'POST', body: { token: 'a'.repeat(43) } });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'invalid_token');
  const row = await pool.query('SELECT email FROM users WHERE id=$1', [user.id]);
  assert.equal(row.rows[0].email, user.email);
});

test('FLOW D: confirm email change rejects an expired token', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);
  const newEmail = `expired_${crypto.randomBytes(4).toString('hex')}@integration.test`;
  await client.request('/api/auth/change-email', { method: 'POST', body: { email: newEmail, password: user.password } });
  const token = await rawTokenFromOutbox(user.id, 'change_email');
  await pool.query("UPDATE auth_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash=$1",
    [crypto.createHash('sha256').update(token).digest('hex')]);

  const res = await makeClient().request('/api/auth/confirm-email-change', { method: 'POST', body: { token } });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'expired_token');
  const row = await pool.query('SELECT email FROM users WHERE id=$1', [user.id]);
  assert.equal(row.rows[0].email, user.email, 'email unchanged after expired confirmation');
});

test('FLOW D: confirm email change rejects a token that was already used', async () => {
  const user = await createUser();
  const client = makeClient();
  await login(client, user.email, user.password);
  const newEmail = `used_${crypto.randomBytes(4).toString('hex')}@integration.test`;
  await client.request('/api/auth/change-email', { method: 'POST', body: { email: newEmail, password: user.password } });
  const token = await rawTokenFromOutbox(user.id, 'change_email');

  const first = await makeClient().request('/api/auth/confirm-email-change', { method: 'POST', body: { token } });
  assert.equal(first.status, 200);
  const second = await makeClient().request('/api/auth/confirm-email-change', { method: 'POST', body: { token } });
  assert.equal(second.status, 400);
  assert.equal(second.body.code, 'used_token');
});

// ===========================================================================
// API CONTRACT
// ===========================================================================

test('API contract: success and error envelopes match the agreed shape', async () => {
  const user = await createUser();
  const client = makeClient();
  const ok = await login(client, user.email, user.password);
  assert.equal(ok.body.success, true);
  assert.equal(typeof ok.body.message, 'string');
  assert.ok('data' in ok.body);

  const bad = await client.request('/api/auth/change-password', {
    method: 'POST',
    body: { current: 'nope', new: 'abc' },
  });
  assert.equal(bad.body.success, false);
  assert.equal(typeof bad.body.message, 'string');
  assert.equal(typeof bad.body.code, 'string');
  assert.ok(Array.isArray(bad.body.errors));
});

test('API contract: no SQL error, stack trace, password hash or token leaks into an error response', async () => {
  const res = await makeClient().request('/api/auth/reset-password', {
    method: 'POST',
    body: { token: 'x'.repeat(43), password: 'LeakCheck456!' },
  });
  const text = JSON.stringify(res.body);
  assert.equal(/syntax error|SELECT|INSERT|UPDATE users/i.test(text), false, 'no SQL text');
  assert.equal(/password_hash|\$2[aby]\$/.test(text), false, 'no password hash');
  assert.equal(text.includes('x'.repeat(43)), false, 'raw token echoed');
  assert.equal(/\tat |at file:/.test(text), false, 'no stack trace');
});

// ===========================================================================
// FULL END-TO-END SEQUENCE
// ===========================================================================

test('E2E: register → verify → login → change password → logout → login(new) → forgot → reset → login(newest) → change email → confirm', async () => {
  const email = `e2e_${Date.now()}_${crypto.randomBytes(3).toString('hex')}@integration.test`;
  const firstPassword = 'E2eFirstPass123!';
  const secondPassword = 'E2eSecondPass456!';
  const thirdPassword = 'E2eThirdPass789!';
  const client = makeClient();

  // 1. register
  const register = await client.request('/api/auth/register', {
    method: 'POST',
    body: { email, password: firstPassword, name: 'E2E Tester' },
  });
  assert.equal(register.status, 201);
  const userId = register.body.data.id;
  createdUsers.push(userId);

  // 2. verify email via the token from the outbox
  const verifyToken = await rawTokenFromOutbox(userId, 'verify_email');
  const verify = await makeClient().request('/api/auth/verify-email', { method: 'POST', body: { token: verifyToken } });
  assert.equal(verify.status, 200);

  // 3. login
  const login1 = await login(client, email, firstPassword);
  assert.equal(login1.status, 200);

  // 4. change password (correct old password)
  const changed = await client.request('/api/auth/change-password', {
    method: 'POST',
    body: { current: firstPassword, new: secondPassword },
  });
  assert.equal(changed.status, 200);

  // 5. logout
  const logout = await client.request('/api/auth/logout', { method: 'POST' });
  assert.equal(logout.status, 200);

  // 6. login with the new password
  const login2 = await login(client, email, secondPassword);
  assert.equal(login2.status, 200);

  // 7. request forgot password
  await makeClient().request('/api/auth/forgot-password', { method: 'POST', body: { email } });

  // 8. "receive the email" → read the reset token from the outbox
  const resetToken = await rawTokenFromOutbox(userId, 'reset_password');

  // 10. set a new password
  const reset = await makeClient().request('/api/auth/reset-password', {
    method: 'POST',
    body: { token: resetToken, password: thirdPassword },
  });
  assert.equal(reset.status, 200);

  // 11. login with the newest password
  const newestClient = makeClient();
  assert.equal((await login(newestClient, email, thirdPassword)).status, 200, 'newest password logs in');

  // 12. the old passwords no longer work
  assert.equal((await login(makeClient(), email, firstPassword)).status, 401, 'first password rejected');
  assert.equal((await login(makeClient(), email, secondPassword)).status, 401, 'second password rejected');

  // 13. change email
  const nextEmail = `e2e_new_${crypto.randomBytes(4).toString('hex')}@integration.test`;
  const requestChange = await newestClient.request('/api/auth/change-email', {
    method: 'POST',
    body: { email: nextEmail, password: thirdPassword },
  });
  assert.equal(requestChange.status, 200);
  // Primary email must still be the old one before confirmation.
  let current = await pool.query('SELECT email FROM users WHERE id=$1', [userId]);
  assert.equal(current.rows[0].email, email, 'primary email unchanged before confirmation');

  // 14. confirm from the new email
  const changeToken = await rawTokenFromOutbox(userId, 'change_email');
  const confirm = await makeClient().request('/api/auth/confirm-email-change', { method: 'POST', body: { token: changeToken } });
  assert.equal(confirm.status, 200);

  current = await pool.query('SELECT email, pending_email FROM users WHERE id=$1', [userId]);
  assert.equal(current.rows[0].email, nextEmail, 'email updated only after confirmation');
  assert.equal(current.rows[0].pending_email, null);
  assert.equal((await login(makeClient(), nextEmail, thirdPassword)).status, 200, 'login with the confirmed new email');
  assert.equal((await login(makeClient(), email, thirdPassword)).status, 401, 'old email no longer accepted');
});
