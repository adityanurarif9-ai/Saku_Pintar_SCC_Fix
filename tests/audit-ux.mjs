// Tests covering: password utils, theme tokens, i18n dicts,
// responsive breakpoints, dark-mode CSS, SW /api no-cache,
// and email template builders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('password change accepts a genuinely different new password', async () => {
  const { validateNewPassword } = await import('../src/account-utils.js');
  assert.equal(validateNewPassword('12345678', 'kiandra123', 'kiandra123'), '');
});

test('password change only rejects a new password equal to the current one', async () => {
  const { validateNewPassword } = await import('../src/account-utils.js');
  assert.ok(validateNewPassword('12345678', '12345678', '12345678'));
  assert.equal(validateNewPassword('12345678', 'Kiandra123', 'Kiandra123'), '');
  assert.ok(validateNewPassword('12345678', ' 12345678 ', ' 12345678 '));
});

test('theme module exports light/dark/system helpers', async () => {
  // theme.js reads/writes document.dataset and localStorage; stub them.
  const store = new Map();
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };
  globalThis.document = { documentElement: { dataset: {}, style: {} }, querySelector: () => null };
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const t = await import('../src/theme.js');
  assert.ok(typeof t.setThemeMode === 'function');
  assert.ok(typeof t.getStoredTheme === 'function');
  assert.ok(typeof t.systemPrefersDark === 'function');
  assert.equal(t.setThemeMode('dark'), 'dark');
  assert.equal(t.getStoredTheme(), 'dark');
  assert.equal(t.setThemeMode('light'), 'light');
  assert.equal(t.getStoredTheme(), 'light');
  // setThemeMode resolves 'system' to the OS theme; the stored choice stays 'system'.
  t.setThemeMode('system');
  assert.equal(t.getStoredTheme(), 'system');
});

test('i18n dictionaries exist for id/en/ja and share the same keys', () => {
  const load = lng => JSON.parse(readFileSync(new URL(`../src/locales/${lng}/index.json`, import.meta.url), 'utf8'));
  const id = load('id'), en = load('en'), ja = load('ja');
  const keys = object => Object.keys(object).sort().join(',');
  assert.equal(keys(id), keys(en));
  assert.equal(keys(id), keys(ja));
  assert.equal(id.settingsTheme, 'Tema');
  assert.equal(en.settingsTheme, 'Theme');
  assert.equal(ja.settingsTheme, 'テーマ');
  // locale-provider declares exactly the three supported languages.
  const provider = readFileSync(new URL('../src/locale-provider.jsx', import.meta.url), 'utf8');
  assert.match(provider, /SUPPORTED_LANGUAGES = \['id', 'en', 'ja'\]/);
});

test('styles define the three responsive breakpoints and a dark-mode block', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(max-width: 767px\)/);
  assert.match(css, /@media \(min-width: 768px\) and \(max-width: 1023px\)/);
  assert.match(css, /@media \(min-width: 1024px\)/);
  assert.match(css, /:root\[data-theme="dark"\]/);
  assert.doesNotMatch(css, /filter:\s*invert\(/);
});

test('service worker skips caching for /api requests', () => {
  const sw = readFileSync(new URL('../scripts/build-sw.mjs', import.meta.url), 'utf8');
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)\s*\)\s*return/);
});

// ---------- Email template builders ----------
test('mailer builds verification email with logo URL and plain-text body', async () => {
  const m = await import('../backend/src/services/mailer.js');
  const build = m.buildVerificationEmail({ name: 'Adit', email: 'adit@example.com', token: 'tok-verify' });
  assert.ok(build.subject, 'verification has subject');
  assert.ok(build.text, 'verification has plain-text body');
  assert.match(build.html, /saku-pintar-logo\.png/, 'verification html embeds logo');
  assert.doesNotMatch(build.html, /<script/i, 'verification html has no script tags');
});

test('mailer builds password reset email with logo URL and plain-text body', async () => {
  const m = await import('../backend/src/services/mailer.js');
  const build = m.buildPasswordResetEmail({ name: 'Adit', email: 'adit@example.com', token: 'tok-reset' });
  assert.ok(build.subject, 'reset has subject');
  assert.ok(build.text, 'reset has plain-text body');
  assert.match(build.html, /saku-pintar-logo\.png/, 'reset html embeds logo');
  assert.doesNotMatch(build.html, /<script/i, 'reset html has no script tags');
});

test('mailer builds email change email with logo URL and plain-text body', async () => {
  const m = await import('../backend/src/services/mailer.js');
  const build = m.buildEmailChangeEmail({ name: 'Adit', email: 'adit@example.com', token: 'tok-change' });
  assert.ok(build.subject, 'change-email has subject');
  assert.ok(build.text, 'change-email has plain-text body');
  assert.match(build.html, /saku-pintar-logo\.png/, 'change-email html embeds logo');
  assert.doesNotMatch(build.html, /<script/i, 'change-email html has no script tags');
});

test('mailer builds password changed email with logo URL and plain-text body', async () => {
  const m = await import('../backend/src/services/mailer.js');
  const build = m.buildPasswordChangedEmail({ name: 'Adit', email: 'adit@example.com' });
  assert.ok(build.subject, 'password changed has subject');
  assert.ok(build.text, 'password changed has plain-text body');
  assert.match(build.html, /saku-pintar-logo\.png/, 'password changed html embeds logo');
  assert.doesNotMatch(build.html, /<script/i, 'password changed html has no script tags');
});

test('mailer builds welcome email with logo URL and plain-text body', async () => {
  const m = await import('../backend/src/services/mailer.js');
  const build = m.buildWelcomeEmail({ name: 'Adit', email: 'adit@example.com' });
  assert.ok(build.subject, 'welcome has subject');
  assert.ok(build.text, 'welcome has plain-text body');
  assert.match(build.html, /saku-pintar-logo\.png/, 'welcome html embeds logo');
  assert.doesNotMatch(build.html, /<script/i, 'welcome html has no script tags');
});
