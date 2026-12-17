import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import crypto, { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { AppError } from './utils/http.js';
import { pool, transaction } from './db.js';
import { config } from './config.js';
import { logger } from './logger.js';
import * as httpUtil from './utils/http.js';
import { getSummary, mutateWallet } from './services/wallet.js';
import {
  buildVerificationEmail, buildPasswordResetEmail, buildEmailChangeEmail,
  buildPasswordChangedEmail, buildWelcomeEmail, isProviderConfigured,
} from './services/mailer.js';
import { enqueueEmail, flushOutboxRow } from './services/email-outbox.js';
import { mountStatic } from './static.js';

const AVATAR_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const avatarDir = path.join(config.storagePath, 'avatars');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => AVATAR_EXT[file.mimetype] ? cb(null, true) : cb(new AppError('Hanya JPG, PNG, atau WebP yang diterima.', 400)),
});
const signatureOk = (mime, buffer) => {
  if (!buffer || buffer.length < 12) return false;
  if (mime === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mime === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/webp') return buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP';
  return false;
};
const avatarFile = (req, name) => path.join(avatarDir, req.user.id, name);

const app = express();
// Behind the Traefik reverse proxy every request arrives from the proxy, and
// X-Forwarded-For carries the real client address. Trust exactly one proxy hop so
// express-rate-limit keys on the client IP (and stops warning about the header).
// Request counts still come from a single trusted hop, so a client cannot spoof
// the header to bypass a limiter.
app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// CSRF mitigation for cookie-based auth: same-site cookie + reject cross-origin
// state-changing requests whose Origin does not match the app's own host.
const allowedOrigins = [
  ...String(config.corsOrigin || '').split(',').map(value => value.trim()).filter(Boolean),
  config.resend.appBaseUrl,
  config.appUrl,
].filter(Boolean);
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next(); // non-browser clients / same-origin form posts without Origin
  try {
    const originUrl = new URL(origin);
    const host = req.get('host');
    if (host && originUrl.host === host) return next();
    if (allowedOrigins.some(allowed => { try { return new URL(allowed).origin === originUrl.origin; } catch { return false; } })) return next();
  } catch { /* fall through to reject */ }
  return res.status(403).json({ success: false, message: 'Permintaan lintas asal ditolak.', code: 'csrf_origin', errors: [] });
});

const response = (res, data, message = 'Request berhasil', status = 200) => res.status(status).json({ success: true, message, data });
const failure = (res, message, status = 400, errors = [], code = '') => {
  const payload = { success: false, message, errors };
  if (code) payload.code = code;
  return res.status(status).json(payload);
};
// Integration tests drive many auth flows from one address; skip the limiter only
// when NODE_ENV=test so production behaviour is untouched.
const skipInTest = () => config.nodeEnv === 'test';
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, skip: skipInTest });
app.use('/api/auth', limiter);
app.use('/api/wallet', limiter);

// Stricter limiters for email-sending and auth-sensitive endpoints
const emailLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, skip: skipInTest });
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, skip: skipInTest });
app.use('/api/auth/register', emailLimiter);
app.use('/api/auth/resend-verification', emailLimiter);
app.use('/api/auth/forgot-password', emailLimiter);
app.use('/api/auth/change-email', emailLimiter);
app.use('/api/auth/login', loginLimiter);
// Admin tooling is already gated by requireAdmin; this only caps how hard a single
// session can push the database through it.
app.use('/api/admin', limiter);

async function userFromRequest(req) {
  const token = req.cookies.saku_session;
  if (!token) return null;
  const result = await pool.query('SELECT u.* FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at > now()', [httpUtil.hash(token)]);
  return result.rows[0] || null;
}
async function requireUser(req, res, next) {
  try { req.user = await userFromRequest(req); if (!req.user) return next(new AppError('Login diperlukan.', 401)); next(); } catch (error) { next(error); }
}
async function requireAdmin(req, res, next) {
  return requireUser(req, res, () => { if (req.user.role !== 'admin') return next(new AppError('Akses admin diperlukan.', 403)); next(); });
}

app.get('/api/health', async (_req, res) => { try { await pool.query('SELECT 1'); response(res, { status: 'ok', database: 'connected' }); } catch { failure(res, 'Database tidak tersedia.', 503); } });
app.get('/api/runtime/status', async (_req, res) => { const result = await pool.query('SELECT maintenance,message,updated_at FROM app_settings WHERE singleton=true'); response(res, result.rows[0] || { maintenance: false, message: '' }); });

// Auth routes
function generateSecureToken() { return crypto.randomBytes(32).toString('base64url'); }

// Map a delivery result to a user-facing state. A provider failure never loses the
// token: the message stays in email_outbox and the worker retries it.
function deliveryNote(result) {
  if (result.delivered) return 'Email terkirim.';
  if (result.reason === 'resend_not_configured') return 'Layanan email belum dikonfigurasi; email akan dikirim setelah aktif.';
  return 'Email sedang antre untuk dikirim ulang otomatis.';
}

app.post('/api/auth/register', async (req, res) => {
  const { email, password, name = '' } = req.body || {};
  if (!/^\S+@\S+\.\S+$/.test(email || '') || typeof password !== 'string' || password.length < 8 || !name.trim()) return failure(res, 'Data pendaftaran tidak valid.');
  try {
    const created = await transaction(async client => {
      const result = await client.query(
        'INSERT INTO users(email,display_name,password_hash,role) VALUES(lower($1),$2,$3,$4) RETURNING id,email,display_name,role,avatar_path,avatar_style',
        [email.trim(), name.trim(), await bcrypt.hash(password, 12), 'user']
      );
      const user = result.rows[0];
      const token = generateSecureToken();
      const tokenHash = httpUtil.hash(token);
      await client.query(
        "INSERT INTO auth_tokens(user_id,kind,token_hash,expires_at,delivery_status) VALUES($1,'verify_email',$2,now()+($3 * interval '1 hour'),'pending')",
        [user.id, tokenHash, config.resend.emailVerificationTtlHours]
      );
      await client.query('INSERT INTO wallet_accounts(user_id) VALUES($1)', [user.id]);
      // Enqueue verification + welcome inside the same transaction so neither can be
      // lost if the provider is unavailable right now.
      const verificationOutboxId = await enqueueEmail(client, {
        payload: buildVerificationEmail({ name, email: user.email, token }),
        userId: user.id, tokenHash, token,
      });
      const welcomeOutboxId = await enqueueEmail(client, {
        payload: buildWelcomeEmail({ name, email: user.email }),
        userId: user.id,
      });
      return { user, verificationOutboxId, welcomeOutboxId };
    });
    // Attempt immediate delivery; failures stay queued for the worker to retry.
    const delivery = await flushOutboxRow(created.verificationOutboxId);
    await flushOutboxRow(created.welcomeOutboxId).catch(() => {});
    if (!delivery.delivered && delivery.reason !== 'resend_not_configured') {
      logger.warn({ userId: created.user.id, reason: delivery.reason }, 'Email verifikasi dijadwalkan ulang (outbox)');
    }
    const emailDelivery = delivery.delivered ? 'sent' : delivery.reason === 'resend_not_configured' ? 'skipped' : 'pending';
    response(res, { ...created.user, emailDelivery }, `Akun berhasil dibuat. ${deliveryNote(delivery)} Silakan verifikasi email Anda.`, 201);
  } catch (error) {
    if (error.code === '23505') return failure(res, 'Email sudah terdaftar.', 409);
    logger.error({ err: error.message }, 'Pendaftaran gagal');
    failure(res, 'Pendaftaran gagal.', 500);
  }
});
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  try {
    const result = await pool.query('SELECT * FROM users WHERE lower(email)=lower($1)', [email || '']);
    const user = result.rows[0];
    if (!user || !user.password_hash || !(await bcrypt.compare(password || '', user.password_hash))) {
      return res.status(401).json({ success: false, message: 'Email atau password salah.', code: 'invalid_credentials', errors: [] });
    }
    if (!user.email_verified_at) {
      return res.status(403).json({ success: false, message: 'Email belum diverifikasi. Periksa kotak masuk atau kirim ulang email verifikasi.', code: 'email_not_confirmed', errors: [] });
    }
    const token = crypto.randomBytes(32).toString('base64url');
    await pool.query("INSERT INTO user_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+($3 * interval '1 second'))", [user.id, httpUtil.hash(token), config.sessionTtl]);
    res.cookie('saku_session', token, { httpOnly: true, sameSite: 'lax', secure: config.nodeEnv === 'production', maxAge: config.sessionTtl * 1000 });
    response(res, { id: user.id, email: user.email, display_name: user.display_name, role: user.role });
  } catch (error) { logger.error({ err: error.message }, 'Login gagal'); failure(res, 'Login gagal.', 500); }
});
app.post('/api/auth/logout', requireUser, async (req, res) => { await pool.query('DELETE FROM user_sessions WHERE token_hash=$1', [httpUtil.hash(req.cookies.saku_session)]); res.clearCookie('saku_session'); response(res, null, 'Logout berhasil.'); });
app.get('/api/auth/me', requireUser, (req, res) => response(res, { id: req.user.id, email: req.user.email, display_name: req.user.display_name, role: req.user.role }));
app.post('/api/auth/verify-email', async (req, res) => {
  const { token } = req.body || {};
  if (typeof token !== 'string' || token.length < 32) return failure(res, 'Token verifikasi tidak valid.', 400, [], 'invalid_token');
  try {
    const result = await transaction(async client => {
      const consumed = await client.query(`UPDATE auth_tokens SET used_at=clock_timestamp() WHERE token_hash=$1 AND kind='verify_email' AND used_at IS NULL AND expires_at > clock_timestamp() RETURNING user_id`, [httpUtil.hash(token)]);
      if (!consumed.rowCount) throw new AppError('Token verifikasi tidak valid atau sudah kedaluwarsa.', 400);
      await client.query('UPDATE users SET email_verified_at=COALESCE(email_verified_at, clock_timestamp()) WHERE id=$1', [consumed.rows[0].user_id]);
      return consumed.rows[0].user_id;
    });
    response(res, { userId: result }, 'Email terverifikasi.');
  } catch (error) { failure(res, error.message || 'Verifikasi email gagal.', error.status || 500, [], 'email_verification_failed'); }
});
app.post('/api/auth/resend-verification', async (req, res) => {
  const { email } = req.body || {};
  if (!/^\S+@\S+\.\S+$/.test(email || '')) return failure(res, 'Email tidak valid.');
  try {
    const result = await transaction(async client => {
      const userResult = await client.query('SELECT id,email,display_name,email_verified_at FROM users WHERE lower(email)=lower($1)', [email.trim()]);
      if (!userResult.rowCount || userResult.rows[0].email_verified_at) return null;
      const user = userResult.rows[0];
      const recent = await client.query("SELECT 1 FROM auth_tokens WHERE user_id=$1 AND kind='verify_email' AND created_at > now() - interval '60 seconds' LIMIT 1", [user.id]);
      if (recent.rowCount) throw new AppError('Tunggu 60 detik sebelum meminta email verifikasi lagi.', 429);
      await client.query("UPDATE auth_tokens SET used_at=COALESCE(used_at, clock_timestamp()) WHERE user_id=$1 AND kind='verify_email' AND used_at IS NULL", [user.id]);
      const token = generateSecureToken();
      const tokenHash = httpUtil.hash(token);
      await client.query("INSERT INTO auth_tokens(user_id,kind,token_hash,expires_at,delivery_status) VALUES($1,'verify_email',$2,now()+($3 * interval '1 hour'),'pending')", [user.id, tokenHash, config.resend.emailVerificationTtlHours]);
      const outboxId = await enqueueEmail(client, {
        payload: buildVerificationEmail({ name: user.display_name, email: user.email, token }),
        userId: user.id, tokenHash, token,
      });
      return { outboxId };
    });
    if (result) await flushOutboxRow(result.outboxId).catch(() => {});
  } catch (error) {
    if (error instanceof AppError) return failure(res, error.message, error.status);
    logger.error({ err: error.message }, 'Resend verifikasi gagal');
    return failure(res, 'Permintaan belum berhasil.', 500);
  }
  // Anti-enumeration: same message whether or not the address exists.
  response(res, null, 'Jika email terdaftar dan belum diverifikasi, email verifikasi akan dikirim.');
});
app.post('/api/auth/forgot-password', async (req, res) => {
  const { email } = req.body || {};
  if (!/^\S+@\S+\.\S+$/.test(email || '')) return failure(res, 'Email tidak valid.');
  try {
    const enqueued = await transaction(async client => {
      // FOR UPDATE serialises concurrent forgot-password requests for the same user.
      const user = await client.query('SELECT id,email,display_name FROM users WHERE lower(email)=lower($1) FOR UPDATE', [email.trim()]);
      if (!user.rowCount) return null;
      const u = user.rows[0];
      // Suppress accidental duplicate clicks briefly. After cooldown, accepted requests
      // get a fresh token and revoke older pending links in this same transaction.
      const recent = await client.query("SELECT 1 FROM auth_tokens WHERE user_id=$1 AND kind='reset_password' AND used_at IS NULL AND created_at > now() - interval '60 seconds' LIMIT 1", [u.id]);
      if (recent.rowCount) return null;
      // Every accepted request gets a fresh token. Revoke older tokens only after the
      // user row lock serializes this request, then insert the new token in this same
      // transaction. Only the newest delivered link remains valid.
      const token = generateSecureToken();
      const tokenHash = httpUtil.hash(token);
      await client.query(
        "UPDATE auth_tokens SET used_at=clock_timestamp() WHERE user_id=$1 AND kind='reset_password' AND used_at IS NULL",
        [u.id]
      );
      await client.query("INSERT INTO auth_tokens(user_id,kind,token_hash,expires_at,delivery_status) VALUES($1,'reset_password',$2,now()+($3 * interval '1 minute'),'pending')", [u.id, tokenHash, config.resend.passwordResetTtlMinutes]);
      const outboxId = await enqueueEmail(client, {
        payload: buildPasswordResetEmail({ name: u.display_name, email: u.email, token }),
        userId: u.id, tokenHash, token,
      });
      return { outboxId };
    });
    if (enqueued) await flushOutboxRow(enqueued.outboxId).catch(() => {});
  } catch (error) {
    // Anti-enumeration: log server-side only, never expose existence or delivery status.
    logger.error({ err: error.message }, 'Forgot-password gagal diproses');
  }
  response(res, null, 'Jika email terdaftar, tautan pemulihan akan dikirim.');
});
app.post('/api/auth/reset-password', async (req, res) => {
  const { password, token } = req.body || {};
  if (typeof token !== 'string' || token.length < 32) return failure(res, 'Token reset password tidak valid.', 400, [], 'invalid_reset_token');
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) return failure(res, 'Password baru harus 8 sampai 128 karakter.', 400, [], 'weak_password');
  const tokenHash = httpUtil.hash(token);
  try {
    const outboxId = await transaction(async client => {
      // Lock the token row for the whole transaction so two concurrent submits (or a
      // double-click) can only ever consume it once. The lock also makes the
      // used_at / expires_at checks below authoritative for the whole COMMIT.
      // Lock user first, matching forgot-password's lock order. This prevents a
      // reset request racing a new-token request into a PostgreSQL deadlock.
      const tokenOwner = await client.query(
        "SELECT user_id FROM auth_tokens WHERE token_hash=$1 AND kind='reset_password'",
        [tokenHash]
      );
      if (!tokenOwner.rowCount) throw new AppError('Token reset password tidak valid.', 400, [], 'invalid_reset_token');
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [tokenOwner.rows[0].user_id]);
      const tokenRow = await client.query(
        "SELECT id, user_id, used_at, (expires_at <= clock_timestamp()) AS expired FROM auth_tokens WHERE token_hash=$1 AND kind='reset_password' FOR UPDATE",
        [tokenHash]
      );
      if (!tokenRow.rowCount) throw new AppError('Token reset password tidak valid.', 400, [], 'invalid_reset_token');
      const row = tokenRow.rows[0];
      // Distinct codes so the UI can explain exactly why the link was rejected.
      if (row.used_at) throw new AppError('Token reset password sudah digunakan.', 400, [], 'used_reset_token');
      if (row.expired) throw new AppError('Token reset password telah kedaluwarsa.', 400, [], 'expired_reset_token');
      const hashed = await bcrypt.hash(password, 12);
      await client.query('UPDATE users SET password_hash=$1 WHERE id=$2', [hashed, row.user_id]);
      // Consume the validated token AND deactivate every other pending reset link for
      // this user in the same COMMIT as the password update: a run that fails halfway can
      // never leave a consumed token with an old password, and no older email stays live.
      await client.query("UPDATE auth_tokens SET used_at=clock_timestamp() WHERE user_id=$1 AND kind='reset_password' AND used_at IS NULL", [row.user_id]);
      await client.query('DELETE FROM user_sessions WHERE user_id=$1', [row.user_id]);
      await client.query('INSERT INTO audit_logs(user_id,action,data) VALUES($1,$2,$3)', [row.user_id, 'auth.password_reset', JSON.stringify({})]);
      const changed = await client.query('SELECT email,display_name FROM users WHERE id=$1', [row.user_id]);
      return enqueueEmail(client, {
        payload: buildPasswordChangedEmail({ name: changed.rows[0]?.display_name || '', email: changed.rows[0]?.email || '' }),
        userId: row.user_id,
      });
    });
    // Best-effort notice; a failure here must not undo the successful reset.
    await flushOutboxRow(outboxId).catch(() => {});
    response(res, null, 'Password berhasil diubah.');
  } catch (error) {
    if (error instanceof AppError) return failure(res, error.message, error.status, error.errors, error.code);
    logger.error({ err: error.message }, 'Reset password gagal');
    failure(res, 'Reset password gagal.', 500, [], 'internal_server_error');
  }
});
app.post('/api/auth/change-password', requireUser, async (req, res) => {
  // Accept `new` (canonical payload) and `password` (legacy client alias) so an old
  // frontend bundle can never silently send an empty new password.
  const body = req.body || {};
  const current = typeof body.current === 'string' ? body.current : '';
  const newPassword = typeof body.new === 'string' && body.new ? body.new : (typeof body.password === 'string' ? body.password : '');
  if (!current) return failure(res, 'Password saat ini diperlukan.', 400, [], 'current_password_required');
  if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) return failure(res, 'Password baru harus 8 sampai 128 karakter.', 400, [], 'weak_password');
  try {
    // Everything that decides the outcome runs in ONE transaction so a failure at any
    // step (validation, hash, revoke) rolls the password back to its old value.
    const currentHash = httpUtil.hash(req.cookies.saku_session);
    const outboxId = await transaction(async client => {
      // Lock the user row: two concurrent change-password requests are serialised.
      const user = await client.query('SELECT id,email,display_name,password_hash FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
      const account = user.rows[0];
      if (!account?.password_hash) throw new AppError('Akun tidak memiliki password.', 400, [], 'account_no_password');
      // Validate the current password against the STORED hash. Never compare the two
      // frontend inputs against each other: the database is the source of truth.
      if (!(await bcrypt.compare(current, account.password_hash))) {
        throw new AppError('Password saat ini salah.', 401, [], 'invalid_current_password');
      }
      // New password must actually differ from the current one. Compare against the
      // stored hash (bcrypt.compare), NEVER against the raw input string.
      if (await bcrypt.compare(newPassword, account.password_hash)) {
        throw new AppError('Password baru harus berbeda dari password saat ini.', 400, [], 'password_unchanged');
      }
      const hashed = await bcrypt.hash(newPassword, 12);
      await client.query('UPDATE users SET password_hash=$1 WHERE id=$2', [hashed, req.user.id]);
      // Keep the current session, end every other device.
      await client.query('DELETE FROM user_sessions WHERE user_id=$1 AND token_hash <> $2', [req.user.id, currentHash]);
      await client.query('INSERT INTO audit_logs(user_id,action,data) VALUES($1,$2,$3)', [req.user.id, 'auth.password_changed', JSON.stringify({})]);
      return enqueueEmail(client, {
        payload: buildPasswordChangedEmail({ name: account.display_name, email: account.email }),
        userId: req.user.id,
      });
    });
    await flushOutboxRow(outboxId).catch(() => {});
    response(res, null, 'Password diubah.');
  } catch (error) {
    if (error instanceof AppError) return failure(res, error.message, error.status, error.errors, error.code);
    logger.error({ err: error.message }, 'Gagal mengubah password');
    failure(res, 'Gagal mengubah password.', 500, [], 'internal_server_error');
  }
});
app.post('/api/auth/change-email', requireUser, async (req, res) => {
  const { email, password } = req.body || {};
  const nextEmail = String(email || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(nextEmail) || nextEmail.length > 254) return failure(res, 'Email tidak valid.', 400, [], 'invalid_email');
  // Re-authenticate: a hijacked session must not be able to repoint the account.
  if (typeof password !== 'string' || !password) return failure(res, 'Password saat ini diperlukan.', 400, [], 'current_password_required');
  try {
    // The request NEVER changes users.email. It only stores pending_email and sends a
    // confirmation link; the address is committed solely by confirm-email-change.
    const { outboxId } = await transaction(async client => {
      // Lock the user row so two concurrent requests cannot race pending_email.
      const user = await client.query('SELECT id,email,display_name,password_hash FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
      const account = user.rows[0];
      if (!account?.password_hash) throw new AppError('Akun tidak memiliki password.', 400, [], 'account_no_password');
      if (!(await bcrypt.compare(password, account.password_hash))) {
        throw new AppError('Password salah.', 401, [], 'invalid_current_password');
      }
      if (String(account.email).toLowerCase() === nextEmail) {
        throw new AppError('Email baru masih sama dengan email saat ini.', 400, [], 'email_unchanged');
      }
      const existing = await client.query('SELECT 1 FROM users WHERE lower(email)=lower($1) AND id<>$2', [nextEmail, account.id]);
      if (existing.rowCount) throw new AppError('Email sudah terdaftar.', 409, [], 'email_already_registered');
      const pendingTaken = await client.query('SELECT 1 FROM users WHERE lower(pending_email)=lower($1) AND id<>$2', [nextEmail, account.id]);
      if (pendingTaken.rowCount) throw new AppError('Email sedang diklaim akun lain.', 409, [], 'email_already_registered');
      await client.query('UPDATE users SET pending_email=$1 WHERE id=$2', [nextEmail, account.id]);
      // Supersede any earlier, unused change-email tokens for this account.
      await client.query("UPDATE auth_tokens SET used_at=COALESCE(used_at, clock_timestamp()) WHERE user_id=$1 AND kind='change_email' AND used_at IS NULL", [account.id]);
      const raw = generateSecureToken();
      const tokenHash = httpUtil.hash(raw);
      await client.query("INSERT INTO auth_tokens(user_id,kind,token_hash,expires_at,delivery_status) VALUES($1,'change_email',$2,now()+($3 * interval '1 hour'),'pending')", [account.id, tokenHash, config.resend.emailVerificationTtlHours]);
      const id = await enqueueEmail(client, {
        payload: buildEmailChangeEmail({ name: account.display_name, email: nextEmail, token: raw }),
        userId: account.id, tokenHash, token: raw,
      });
      await client.query('INSERT INTO audit_logs(user_id,action,data) VALUES($1,$2,$3)', [account.id, 'auth.email_change_requested', JSON.stringify({})]);
      return { outboxId: id };
    });
    const delivery = await flushOutboxRow(outboxId);
    if (!delivery.delivered && delivery.reason !== 'resend_not_configured') {
      // The request is queued for retry; do not claim it was sent.
      return failure(res, 'Email konfirmasi sedang antre dikirim ulang. Coba lagi sebentar.', 503, [], 'email_delivery_failed');
    }
    response(res, null, delivery.reason === 'resend_not_configured'
      ? 'Layanan email belum dikonfigurasi; konfirmasi akan dikirim setelah aktif.'
      : 'Email dikirim. Buka tautan konfirmasi untuk menyelesaikan perubahan.');
  } catch (error) {
    if (error instanceof AppError) return failure(res, error.message, error.status, error.errors, error.code);
    logger.error({ err: error.message }, 'Gagal mengubah email');
    failure(res, 'Gagal mengubah email.', 500, [], 'internal_server_error');
  }
});
app.post('/api/auth/confirm-email-change', async (req, res) => {
  const { token } = req.body || {};
  if (typeof token !== 'string' || token.length < 32) return failure(res, 'Token tidak valid.', 400, [], 'invalid_token');
  try {
    await transaction(async client => {
      // Lock + classify the token first so we can tell invalid / expired / used apart.
      const found = await client.query(
        "SELECT id, user_id, used_at, (expires_at <= clock_timestamp()) AS expired FROM auth_tokens WHERE token_hash=$1 AND kind='change_email' FOR UPDATE",
        [httpUtil.hash(token)]
      );
      if (!found.rowCount) throw new AppError('Token konfirmasi tidak valid.', 400, [], 'invalid_token');
      const row = found.rows[0];
      if (row.used_at) throw new AppError('Token konfirmasi sudah digunakan.', 400, [], 'used_token');
      if (row.expired) throw new AppError('Token konfirmasi sudah kedaluwarsa.', 400, [], 'expired_token');
      const userId = row.user_id;
      const pending = await client.query('SELECT pending_email FROM users WHERE id=$1 FOR UPDATE', [userId]);
      const nextEmail = pending.rows[0]?.pending_email;
      if (!nextEmail) throw new AppError('Tidak ada perubahan email yang menunggu konfirmasi.', 400, [], 'no_pending_email');
      // Guard against a race where the target email was claimed by another signup.
      const taken = await client.query('SELECT 1 FROM users WHERE lower(email)=lower($1) AND id<>$2', [nextEmail, userId]);
      if (taken.rowCount) throw new AppError('Email sudah dipakai akun lain.', 409, [], 'email_already_registered');
      await client.query('UPDATE users SET email=$1,pending_email=NULL,email_verified_at=clock_timestamp() WHERE id=$2', [nextEmail, userId]);
      await client.query('UPDATE auth_tokens SET used_at=clock_timestamp() WHERE id=$1', [row.id]);
      // Security: changing the login email ends every session.
      await client.query('DELETE FROM user_sessions WHERE user_id=$1', [userId]);
      await client.query('INSERT INTO audit_logs(user_id,action,data) VALUES($1,$2,$3)', [userId, 'auth.email_changed', JSON.stringify({})]);
    });
    response(res, null, 'Email berhasil diperbarui. Silakan masuk kembali.');
  } catch (error) {
    if (error instanceof AppError) return failure(res, error.message, error.status, error.errors, error.code);
    logger.error({ err: error.message }, 'Konfirmasi email gagal');
    failure(res, 'Konfirmasi email gagal.', 500, [], 'internal_server_error');
  }
});

// Wallet mutation engine with idempotency
app.get('/api/wallet/summary', requireUser, async (req, res) => { try { response(res, await getSummary(pool, req.user.id)); } catch (error) { failure(res, 'Gagal memuat dompet.', 500); } });
app.post('/api/wallet/income', requireUser, (req, res) => mutate(req, res, 'income'));
app.post('/api/wallet/expense', requireUser, (req, res) => mutate(req, res, 'expense'));

async function mutate(req, res, kind) {
  const { amount, name, category = '', date, notes = '' } = req.body || {};
  try {
    const result = await transaction(async client => mutateWallet(client, {
      userId: req.user.id, kind, amount: Number(amount), name, category, date, notes,
      idempotencyKey: req.get('Idempotency-Key'),
    }));
    response(res, result, result.duplicate ? 'Transaksi sebelumnya dikembalikan.' : 'Transaksi berhasil.', result.duplicate ? 200 : 201);
  } catch (error) { failure(res, error.message || 'Transaksi gagal.', error.status || 500); }
}

// Savings and budgets
app.post('/api/savings/goals', requireUser, async (req, res) => {
  const { name, target, initialAmount = 0, notes = '' } = req.body || {};
  const value = Number(target), initial = Number(initialAmount);
  if (!String(name || '').trim() || !Number.isSafeInteger(value) || value < 1 || value > 999999999999 || !Number.isSafeInteger(initial) || initial < 0 || initial > value || String(notes).length > 300) return failure(res, 'Data target tabungan tidak valid.');
  try { const result = await transaction(async client => {
    const wallet = await client.query('SELECT balance FROM wallet_accounts WHERE user_id=$1 FOR UPDATE', [req.user.id]);
    if (!wallet.rows[0] || Number(wallet.rows[0].balance) < initial) throw new AppError('Saldo tidak cukup.', 400);
    const goal = await client.query('INSERT INTO savings_goals(user_id,name,target,saved,notes) VALUES($1,$2,$3,$4,$5) RETURNING id,name,target,saved,notes', [req.user.id, String(name).trim(), value, initial, String(notes)]);
    if (initial) await client.query('UPDATE wallet_accounts SET balance=balance-$1 WHERE user_id=$2', [initial, req.user.id]);
    return goal.rows[0];
  }); response(res, result, 'Target tabungan dibuat.', 201); } catch (error) { failure(res, error.message || 'Gagal membuat target.', error.status || 500); }
});
app.post('/api/savings/transfer', requireUser, async (req, res) => {
  const { goalId, amount, date, notes = '' } = req.body || {};
  try { const result = await transaction(async client => {
    return mutateWallet(client, { userId: req.user.id, kind: 'transfer', amount: Number(amount), name: 'Transfer ke tabungan', category: 'Tabungan', date, notes, goalId, idempotencyKey: req.get('Idempotency-Key') });
  }); response(res, result, result.duplicate ? 'Transfer sebelumnya digunakan.' : 'Transfer tabungan berhasil.', result.duplicate ? 200 : 201); } catch (error) { failure(res, error.message || 'Transfer gagal.', error.status || 500); }
});
app.get('/api/budgets', requireUser, async (req, res) => { const month = String(req.query.month || ''); if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) return failure(res, 'Bulan tidak valid.'); const result = await pool.query('SELECT category,limit_amount,month,updated_at FROM budgets WHERE user_id=$1 AND month=$2 ORDER BY category', [req.user.id, month]); response(res, result.rows); });
app.put('/api/budgets', requireUser, async (req, res) => { const { category, limit_amount, month } = req.body || {}; const value = Number(limit_amount); if (!String(category || '').trim() || String(category).length > 60 || !Number.isSafeInteger(value) || value < 1 || !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month || '')) return failure(res, 'Data budget tidak valid.'); const result = await pool.query('INSERT INTO budgets(user_id,category,limit_amount,month) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,category,month) DO UPDATE SET limit_amount=EXCLUDED.limit_amount,updated_at=now() RETURNING category,limit_amount,month,updated_at', [req.user.id, category.trim(), value, month]); response(res, result.rows[0]); });

// User profile and avatar
app.put('/api/users/me', requireUser, async (req, res) => { const { display_name, name, style } = req.body || {}; const nextName = String(display_name ?? name ?? '').trim(); if (!nextName || nextName.length > 60) return failure(res, 'Nama tidak valid.'); const result = await pool.query('UPDATE users SET display_name=$1,avatar_style=COALESCE($2,avatar_style) WHERE id=$3 RETURNING id,email,display_name,role,avatar_path,avatar_style', [nextName, style || null, req.user.id]); response(res, result.rows[0]); });
app.post('/api/users/me/avatar', requireUser, upload.single('photo'), async (req, res) => { if (!req.file || !signatureOk(req.file.mimetype, req.file.buffer)) return failure(res, 'File avatar tidak valid.', 400); const ext = AVATAR_EXT[req.file.mimetype], filename = `${randomUUID()}.${ext}`, relative = `${req.user.id}/${filename}`, target = avatarFile(req, filename); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, req.file.buffer, { flag: 'wx' }); const old = await pool.query('SELECT avatar_path FROM users WHERE id=$1', [req.user.id]); await pool.query('UPDATE users SET avatar_path=$1,avatar_style=COALESCE($2,avatar_style) WHERE id=$3', [relative, req.body.style || null, req.user.id]); if (old.rows[0]?.avatar_path) await fs.rm(path.join(avatarDir, old.rows[0].avatar_path.split('/').slice(1).join('/')), { force: true }); response(res, { avatar_url: `/api/users/me/avatar?t=${Date.now()}`, avatar_path: relative }, 'Avatar tersimpan.'); });
app.delete('/api/users/me/avatar', requireUser, async (req, res) => { try { await pool.query('UPDATE users SET avatar_path=NULL,avatar_style=$1 WHERE id=$2', ['blue', req.user.id]); response(res, null, 'Avatar dihapus.'); } catch (error) { failure(res, 'Gagal menghapus avatar.'); } });
app.get('/api/users/me/avatar', requireUser, async (req, res) => { try { const user = await pool.query('SELECT avatar_path FROM users WHERE id=$1', [req.user.id]); if (!user.rows[0]?.avatar_path) return failure(res, 'Avatar tidak ditemukan.', 404); const relative = user.rows[0].avatar_path; const file = path.join(config.storagePath, 'avatars', relative); const type = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[path.extname(file).toLowerCase()]; if (!type) return failure(res, 'Avatar tidak valid.', 404); res.type(type).send(await fs.readFile(file)); } catch (error) { if (error.code === 'ENOENT') return failure(res, 'Avatar tidak ditemukan.', 404); failure(res, 'Gagal memuat avatar.', 500); } });

// Permanently delete the authenticated user's own account (destructive).
// Requires the current password to re-authenticate. The user id is taken ONLY from
// the authenticated session; the request body is never trusted for identity.
// Everything runs in one transaction: sessions, tokens, financial data, goals,
// budgets, notifications and preferences are removed via ON DELETE CASCADE.
app.delete('/api/users/me', requireUser, async (req, res) => {
  const { password } = req.body || {};
  if (typeof password !== 'string' || !password) return failure(res, 'Password saat ini diperlukan untuk menghapus akun.', 400, [], 'password_required');
  try {
    const userResult = await pool.query('SELECT id,email,display_name,password_hash,avatar_path,role FROM users WHERE id=$1', [req.user.id]);
    const account = userResult.rows[0];
    if (!account) return failure(res, 'Akun sudah tidak ada.', 404, [], 'account_missing');
    // Re-authenticate against the stored hash.
    if (!account.password_hash || !(await bcrypt.compare(password, account.password_hash))) {
      return failure(res, 'Password salah. Penghapusan akun dibatalkan.', 401, [], 'invalid_password');
    }
    // Collect any avatar file path to remove after the transaction commits.
    const avatarRelative = account.avatar_path || null;
    await transaction(async client => {
      // Lock the row so a concurrent duplicate delete cannot double-apply.
      const locked = await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
      if (!locked.rowCount) return; // already deleted by another concurrent request
      // Remove dependent rows explicitly (ON DELETE CASCADE covers most, but a few
      // tables use RESTRICT such as transaction_reversals.wallet_transactions).
      await client.query('DELETE FROM transaction_reversals WHERE user_id=$1 OR transaction_id IN (SELECT id FROM wallet_transactions WHERE user_id=$1)', [req.user.id]);
      await client.query('DELETE FROM wallet_transactions WHERE user_id=$1', [req.user.id]);
      await client.query('DELETE FROM savings_goals WHERE user_id=$1', [req.user.id]);
      await client.query('DELETE FROM budgets WHERE user_id=$1', [req.user.id]);
      await client.query('DELETE FROM notifications WHERE user_id=$1', [req.user.id]);
      await client.query('DELETE FROM user_sessions WHERE user_id=$1', [req.user.id]);
      await client.query('DELETE FROM auth_tokens WHERE user_id=$1', [req.user.id]);
      await client.query('DELETE FROM user_preferences WHERE user_id=$1', [req.user.id]);
      await client.query('DELETE FROM wallet_accounts WHERE user_id=$1', [req.user.id]);
      await client.query('DELETE FROM email_outbox WHERE user_id=$1', [req.user.id]);
      // Minimal, anonymised audit trail: keep the action without personal data.
      await client.query("INSERT INTO audit_logs(user_id,action,data) VALUES(NULL,$1,$2)", ['account.deleted', JSON.stringify({ deleted: true })]);
      await client.query('DELETE FROM users WHERE id=$1', [req.user.id]);
    });
    // Avatar cleanup: only after the DB transaction succeeded. Restrict the path to
    // the user's own storage folder so a crafted path can never escape it.
    if (avatarRelative) {
      const safe = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$/i.test(avatarRelative);
      if (safe) {
        const avatarRoot = path.join(config.storagePath, 'avatars');
        const file = path.resolve(avatarRoot, avatarRelative);
        if (file.startsWith(avatarRoot + path.sep)) {
          await fs.rm(file, { force: true }).catch(() => {});
          // Remove the now-empty per-user folder (non-recursive; only if empty).
          await fs.rm(path.dirname(file), { recursive: false, force: true }).catch(() => {});
        }
      }
    }
    res.clearCookie('saku_session', { httpOnly: true, sameSite: 'lax', secure: config.nodeEnv === 'production' });
    response(res, { deleted: true }, 'Akun berhasil dihapus.');
  } catch (error) {
    logger.error({ err: error.message, userId: req.user?.id }, 'Gagal menghapus akun');
    failure(res, 'Gagal menghapus akun.', 500);
  }
});

// Admin endpoints
app.get('/api/admin/users', requireAdmin, async (req, res) => { const result = await pool.query('SELECT id,display_name,email,role,created_at FROM users ORDER BY created_at DESC'); response(res, result.rows); });
app.get('/api/admin/statistics', requireAdmin, async (req, res) => { const result = await pool.query('SELECT count(*)::int AS users, count(*) FILTER (WHERE role=\'admin\')::int AS admins FROM users'); response(res, result.rows[0]); });
app.put('/api/admin/settings', requireAdmin, async (req, res) => { const { enabled, message } = req.body || {}; if (typeof enabled !== 'boolean' || typeof message !== 'string' || !message.trim() || message.trim().length > 240) return failure(res, 'Setting tidak valid.'); try { await pool.query('UPDATE app_settings SET maintenance=$1,message=$2,updated_at=clock_timestamp() WHERE singleton=true', [enabled, message.trim()]); response(res, { maintenance: enabled, message: message.trim() }, 'Pengaturan berhasil diupdate.'); } catch (error) { failure(res, 'Gagal menyetting.', 500); } });
app.get('/api/admin/audit-logs', requireAdmin, async (req, res) => { const result = await pool.query('SELECT id,action,data,created_at FROM audit_logs ORDER BY created_at DESC LIMIT 100'); response(res, result.rows); });

// Admin-only delivery diagnostics. Deliberately selects no html/text_body/token_hash/
// token_ciphertext: a one-time reset or verification token can never be read back here.
const EMAIL_STATUSES = ['pending', 'sending', 'sent', 'failed', 'skipped'];
const EMAIL_KINDS = ['verify_email', 'welcome', 'reset_password', 'password_changed', 'change_email'];
app.get('/api/admin/email-delivery', requireAdmin, async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const page = Math.max(1, Number(req.query.page) || 1);
  if (req.query.status && !EMAIL_STATUSES.includes(String(req.query.status))) return failure(res, 'Status tidak valid.', 400);
  if (req.query.kind && !EMAIL_KINDS.includes(String(req.query.kind))) return failure(res, 'Jenis email tidak valid.', 400);
  const params = [];
  const filters = [];
  if (req.query.status) { params.push(String(req.query.status)); filters.push(`status=$${params.length}`); }
  if (req.query.kind) { params.push(String(req.query.kind)); filters.push(`kind=$${params.length}`); }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const { rows } = await pool.query(
    `SELECT id, kind, recipient, status, attempts, provider_message_id, provider_error_code,
            last_error, next_attempt_at, created_at, sent_at
     FROM email_outbox ${where} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, (page - 1) * limit]
  );
  const { rows: statusRows } = await pool.query('SELECT status, count(*)::int AS n FROM email_outbox GROUP BY status');
  const summary = { total: 0, byStatus: {} };
  statusRows.forEach(r => { summary.byStatus[r.status] = r.n; summary.total += r.n; });
  response(res, { rows, summary });
});

// Notifications
app.get('/api/notifications', requireUser, async (req, res) => { const result = await pool.query('SELECT id,title,body,read_at,created_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100', [req.user.id]); response(res, result.rows); });
app.post('/api/notifications/:id/read', requireUser, async (req, res) => { const result = await pool.query('UPDATE notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id,read_at', [req.params.id, req.user.id]); if (!result.rowCount) return failure(res, 'Notifikasi tidak ditemukan.', 404); response(res, result.rows[0]); });

// Maintenance - only admin
app.put('/api/admin/maintenance', requireAdmin, async (req, res) => { const { enabled, message } = req.body || {}; if (typeof enabled !== 'boolean' || typeof message !== 'string' || !message.trim() || message.trim().length > 240) return failure(res, 'Setting tidak valid.'); try { await pool.query('UPDATE app_settings SET maintenance=$1,message=$2,updated_at=clock_timestamp() WHERE singleton=true', [enabled, message.trim()]); response(res, { maintenance: enabled, message: message.trim() }, 'Pengaturan berhasil diupdate.'); } catch (error) { failure(res, 'Gagal menyetting.', 500); } });
mountStatic(app);

app.use((error, _req, res, _next) => { console.error(error); if (error instanceof AppError) return failure(res, error.message, error.status); failure(res, 'Terjadi kesalahan server.', 500); });
app.use((_req, res) => failure(res, 'Endpoint tidak ditemukan.', 404));

export default app;
