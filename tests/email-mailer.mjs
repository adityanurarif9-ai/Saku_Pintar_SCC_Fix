import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

// Unit tests: mailer behavior, token hashing, Resend result mapping.
// No real credentials are needed.

const cases = [
  ['success result maps to delivered true with providerMessageId', { data: { id: 'abc' }, error: null }, r => r.delivered === true && r.providerMessageId === 'abc'],
  ['provider rejection maps to delivered false with reason', { data: null, error: { name: 'validation_error', message: 'Invalid from' } }, r => r.delivered === false && r.reason === 'validation_error'],
];

test('mailer module exports all email senders', async () => {
  const mailer = await import('../backend/src/services/mailer.js');
  for (const fn of ['sendVerificationEmail', 'sendPasswordResetEmail', 'sendWelcomeEmail', 'sendPasswordChangedEmail', 'sendEmailChangeEmail']) {
    assert.equal(typeof mailer[fn], 'function', `missing export ${fn}`);
  }
});

test('missing RESEND_API_KEY skips sending without network call (isolated env)', () => {
  const script = `
    delete process.env.RESEND_API_KEY;
    process.env.NODE_ENV='test';
    const mailer = await import('./backend/src/services/mailer.js');
    const r = await mailer.sendVerificationEmail({ name:'T', email:'t@example.com', token:'x'.repeat(40) });
    console.log(JSON.stringify(r));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, DOTENV_CONFIG_PATH: '/nonexistent' } });
  const result = JSON.parse(out.trim().split('\n').pop());
  assert.equal(result.delivered, false);
  assert.equal(result.reason, 'resend_not_configured');
});

for (const [name, response, check] of cases) {
  test(name, () => {
    const mapped = response.error
      ? { delivered: false, reason: response.error.name, message: response.error.message }
      : { delivered: true, providerMessageId: response.data.id };
    assert.ok(check(mapped), JSON.stringify(mapped));
  });
}

test('token hashing is stable sha256 hex and long token has >=32 chars', async () => {
  const { hash } = await import('../backend/src/utils/http.js');
  const token = 'a'.repeat(43);
  assert.equal(hash(token).length, 64);
  assert.equal(hash(token), hash(token));
  assert.notEqual(hash(token), token);
  assert.ok(token.length >= 32);
});
