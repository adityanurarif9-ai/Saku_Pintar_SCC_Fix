import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

// Integration test: PostgreSQL token lifecycle (hash, expire, single-use, atomic).
// Uses the local test database through the real pg pool. All work is scoped to a
// unique test user and cleaned up; no business data is touched.

const { pool, transaction } = await import('../backend/src/db.js');
const { hash } = await import('../backend/src/utils/http.js');

const tag = `itest_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
const email = `${tag}@example.test`;
let userId;

async function cleanup() {
  if (!userId) return;
  await pool.query('DELETE FROM users WHERE id=$1', [userId]).catch(() => {});
}

after(async () => { await cleanup(); await pool.end(); });

test('setup: insert unverified user', async () => {
  const r = await pool.query(
    "INSERT INTO users(email,display_name,password_hash,role) VALUES(lower($1),'IT Test','x','user') RETURNING id",
    [email]
  );
  userId = r.rows[0].id;
  assert.ok(userId);
});

function makeToken() { return crypto.randomBytes(32).toString('base64url'); }

async function insertToken({ kind, token, expiresSql = "now()+interval '1 hour'" }) {
  await pool.query(
    `INSERT INTO auth_tokens(user_id,kind,token_hash,expires_at,delivery_status) VALUES($1,$2,$3,${expiresSql},'pending')`,
    [userId, kind, hash(token)]
  );
}

async function consumeVerify(token) {
  return transaction(async client => {
    const consumed = await client.query(
      `UPDATE auth_tokens SET used_at=clock_timestamp() WHERE token_hash=$1 AND kind='verify_email' AND used_at IS NULL AND expires_at > clock_timestamp() RETURNING user_id`,
      [hash(token)]
    );
    if (!consumed.rowCount) return false;
    await client.query('UPDATE users SET email_verified_at=COALESCE(email_verified_at, clock_timestamp()) WHERE id=$1', [consumed.rows[0].user_id]);
    return true;
  });
}

test('valid token verifies email once; reuse is rejected', async () => {
  const token = makeToken();
  await insertToken({ kind: 'verify_email', token });
  assert.equal(await consumeVerify(token), true, 'first use should succeed');
  assert.equal(await consumeVerify(token), false, 'second use must fail');
  const u = await pool.query('SELECT email_verified_at FROM users WHERE id=$1', [userId]);
  assert.ok(u.rows[0].email_verified_at, 'email_verified_at set');
});

test('invalid token is rejected', async () => {
  const fake = makeToken();
  assert.equal(await consumeVerify(fake), false);
});

test('expired token is rejected', async () => {
  await pool.query('UPDATE users SET email_verified_at=NULL WHERE id=$1', [userId]);
  const token = makeToken();
  await insertToken({ kind: 'verify_email', token, expiresSql: "now()-interval '1 hour'" });
  assert.equal(await consumeVerify(token), false);
  const u = await pool.query('SELECT email_verified_at FROM users WHERE id=$1', [userId]);
  assert.equal(u.rows[0].email_verified_at, null, 'email must stay unverified');
});

test('reset token is single-use and revocation deletes sessions', async () => {
  const token = makeToken();
  await insertToken({ kind: 'reset_password', token, expiresSql: "now()+interval '30 minutes'" });
  const sid = crypto.randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO user_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')", [userId, hash(sid)]);
  const consume = () => transaction(async client => {
    const row = await client.query("SELECT user_id FROM auth_tokens WHERE token_hash=$1 AND kind='reset_password' AND used_at IS NULL AND expires_at > now() FOR UPDATE", [hash(token)]);
    if (!row.rowCount) return false;
    await client.query("UPDATE auth_tokens SET used_at=now() WHERE token_hash=$1", [hash(token)]);
    await client.query('DELETE FROM user_sessions WHERE user_id=$1', [row.rows[0].user_id]);
    return true;
  });
  assert.equal(await consume(), true);
  assert.equal(await consume(), false, 'reset token reuse rejected');
  const sessions = await pool.query('SELECT count(*)::int AS n FROM user_sessions WHERE user_id=$1', [userId]);
  assert.equal(sessions.rows[0].n, 0, 'sessions revoked');
});
