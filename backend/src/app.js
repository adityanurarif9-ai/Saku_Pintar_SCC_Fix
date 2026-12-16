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
import { sendVerificationEmail, sendPasswordResetEmail, sendWelcomeEmail, sendPasswordChangedEmail, sendEmailChangeEmail } from './services/mailer.js';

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
app.use(helmet());
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const response = (res, data, message = 'Request berhasil', status = 200) => res.status(status).json({ success: true, message, data });
const failure = (res, message, status = 400, errors = []) => res.status(status).json({ success: false, message, errors });
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });
app.use('/api/auth', limiter);
app.use('/api/wallet', limiter);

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

app.post('/api/auth/register', async (req, res) => { const { email, password, name = '' } = req.body || {}; if (!/^\S+@\S+\.\S+$/.test(email || '') || typeof password !== 'string' || password.length < 8 || !name.trim()) return failure(res, 'Data pendaftaran tidak valid.'); try { const user = await transaction(async client => { const result = await client.query('INSERT INTO users(email,display_name,password_hash,role) VALUES(lower($1),$2,$3,$4) RETURNING id,email,display_name,role,avatar_path,avatar_style', [email.trim(), name.trim(), await bcrypt.hash(password, 12), 'user']); const userId = result.rows[0].id; const token = generateSecureToken(); const tokenHash = httpUtil.hash(token); await client.query("INSERT INTO auth_tokens(user_id,kind,token_hash,expires_at,delivery_status) VALUES($1,'verify_email',$2,now()+($3 * interval '1 hour'),'pending')", [userId, tokenHash, config.resend.emailVerificationTtlHours]); await client.query('INSERT INTO wallet_accounts(user_id) VALUES($1)', [userId]); return { ...result.rows[0], verificationToken: token }; }); const { verificationToken, ...userRecord } = user; await sendWelcomeEmail({ name, email }).catch(error => logger.warn({ err: error.message }, 'Welcome email tidak terkirim')); const delivery = await sendVerificationEmail({ name, email, token: verificationToken }); await pool.query('UPDATE auth_tokens SET delivery_status=$1,provider_message_id=$2 WHERE token_hash=$3', [delivery.delivered ? 'sent' : delivery.reason === 'resend_not_configured' ? 'skipped' : 'failed', delivery.providerMessageId || null, httpUtil.hash(verificationToken)]); if (!delivery.delivered && delivery.reason !== 'resend_not_configured') return failure(res, 'Akun dibuat, tetapi email verifikasi belum terkirim. Coba kirim ulang nanti.', 503); response(res, userRecord, 'Akun berhasil dibuat. Silakan verifikasi email Anda.', 201); } catch (error) { if (error.code === '23505') return failure(res, 'Email sudah terdaftar.', 409); console.error(error); failure(res, 'Pendaftaran gagal.', 500); } });
app.post('/api/auth/login', async (req, res) => { const { email, password } = req.body || {}; const result = await pool.query('SELECT * FROM users WHERE lower(email)=lower($1)', [email || '']); const user = result.rows[0]; if (!user || !user.password_hash || !(await bcrypt.compare(password || '', user.password_hash))) return failure(res, 'Email atau password salah.', 401); if (!user.email_verified_at) return failure(res, 'Email belum diverifikasi. Periksa kotak masuk atau kirim ulang email verifikasi.', 403); const token = crypto.randomBytes(32).toString('base64url'); await pool.query('INSERT INTO user_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+($3 * interval \'1 second\'))', [user.id, httpUtil.hash(token), config.sessionTtl]); res.cookie('saku_session', token, { httpOnly: true, sameSite: 'lax', secure: config.nodeEnv === 'production', maxAge: config.sessionTtl * 1000 }); response(res, { id: user.id, email: user.email, display_name: user.display_name, role: user.role }); });
app.post('/api/auth/logout', requireUser, async (req, res) => { await pool.query('DELETE FROM user_sessions WHERE token_hash=$1', [httpUtil.hash(req.cookies.saku_session)]); res.clearCookie('saku_session'); response(res, null, 'Logout berhasil.'); });
app.get('/api/auth/me', requireUser, (req, res) => response(res, { id: req.user.id, email: req.user.email, display_name: req.user.display_name, role: req.user.role }));
app.post('/api/auth/verify-email', async (req, res) => {
  const { token } = req.body || {};
  if (typeof token !== 'string' || token.length < 32) return failure(res, 'Token verifikasi tidak valid.', 400);
  try {
    const result = await transaction(async client => {
      const consumed = await client.query(`UPDATE auth_tokens SET used_at=clock_timestamp() WHERE token_hash=$1 AND kind='verify_email' AND used_at IS NULL AND expires_at > clock_timestamp() RETURNING user_id`, [httpUtil.hash(token)]);
      if (!consumed.rowCount) throw new AppError('Token verifikasi tidak valid atau sudah kedaluwarsa.', 400);
      await client.query('UPDATE users SET email_verified_at=COALESCE(email_verified_at, clock_timestamp()) WHERE id=$1', [consumed.rows[0].user_id]);
      return consumed.rows[0].user_id;
    });
    response(res, { userId: result }, 'Email terverifikasi.');
  } catch (error) { failure(res, error.message || 'Verifikasi email gagal.', error.status || 500); }
});
app.post('/api/auth/resend-verification', async (req, res) => {
  const { email } = req.body || {};
  if (!/^\S+@\S+\.\S+$/.test(email || '')) return failure(res, 'Email tidak valid.');
  const result = await transaction(async client => {
    const userResult = await client.query('SELECT id,email,display_name,email_verified_at FROM users WHERE lower(email)=lower($1)', [email.trim()]);
    if (!userResult.rowCount || userResult.rows[0].email_verified_at) return null;
    const user = userResult.rows[0];
    const recent = await client.query("SELECT 1 FROM auth_tokens WHERE user_id=$1 AND kind='verify_email' AND created_at > now() - interval '60 seconds' LIMIT 1", [user.id]);
    if (recent.rowCount) throw new AppError('Tunggu 60 detik sebelum meminta email verifikasi lagi.', 429);
    await client.query("UPDATE auth_tokens SET used_at=COALESCE(used_at, clock_timestamp()) WHERE user_id=$1 AND kind='verify_email' AND used_at IS NULL", [user.id]);
    const token = generateSecureToken();
    await client.query("INSERT INTO auth_tokens(user_id,kind,token_hash,expires_at,delivery_status) VALUES($1,'verify_email',$2,now()+($3 * interval '1 hour'),'pending')", [user.id, httpUtil.hash(token), config.resend.emailVerificationTtlHours]);
    return { ...user, token };
  });
  if (result) {
    const delivery = await sendVerificationEmail({ name: result.display_name, email: result.email, token: result.token });
    await pool.query('UPDATE auth_tokens SET delivery_status=$1,provider_message_id=$2 WHERE token_hash=$3', [delivery.delivered ? 'sent' : delivery.reason === 'resend_not_configured' ? 'skipped' : 'failed', delivery.providerMessageId || null, httpUtil.hash(result.token)]);
  }
  response(res, null, 'Jika email terdaftar dan belum diverifikasi, email verifikasi akan dikirim.');
});
app.post('/api/auth/forgot-password', async (req, res) => {
  const { email } = req.body || {};
  if (!/^\S+@\S+\.\S+$/.test(email || '')) return failure(res, 'Email tidak valid.');
  const user = await pool.query('SELECT id,email,display_name FROM users WHERE lower(email)=lower($1)', [email.trim()]);
  if (user.rowCount) {
    const token = generateSecureToken();
    await pool.query("UPDATE auth_tokens SET used_at=COALESCE(used_at, clock_timestamp()) WHERE user_id=$1 AND kind='reset_password' AND used_at IS NULL", [user.rows[0].id]);
    await pool.query("INSERT INTO auth_tokens(user_id,kind,token_hash,expires_at,delivery_status) VALUES($1,'reset_password',$2,now()+($3 * interval '1 minute'),'pending')", [user.rows[0].id, httpUtil.hash(token), config.resend.passwordResetTtlMinutes]);
    const sent = await sendPasswordResetEmail({ name: user.rows[0].display_name, email: user.rows[0].email, token });
    await pool.query('UPDATE auth_tokens SET delivery_status=$1,provider_message_id=$2 WHERE token_hash=$3', [sent.delivered ? 'sent' : sent.reason === 'resend_not_configured' ? 'skipped' : 'failed', sent.providerMessageId || null, httpUtil.hash(token)]);
    // Anti-enumeration: never reveal whether the address exists, even if delivery failed.
    if (sent.delivered === false && sent.reason !== 'resend_not_configured') logger.warn({ err: sent.message, reason: sent.reason }, 'Password reset email delivery failed');
  }
  response(res, null, 'Jika email terdaftar, tautan pemulihan akan dikirim.');
});
app.post('/api/auth/reset-password', async (req, res) => {
  const { password, token } = req.body || {};
  if (typeof token !== 'string' || token.length < 32 || typeof password !== 'string' || password.length < 8) return failure(res, 'Data reset password tidak valid.');
  const hashed = await bcrypt.hash(password, 12);
  const result = await transaction(async client => {
    const tokenRow = await client.query("SELECT user_id FROM auth_tokens WHERE token_hash=$1 AND kind='reset_password' AND used_at IS NULL AND expires_at > now() FOR UPDATE", [httpUtil.hash(token)]);
    if (!tokenRow.rowCount) throw new AppError('Token reset tidak valid atau sudah kedaluwarsa.', 400);
    const userId = tokenRow.rows[0].user_id;
    await client.query('UPDATE users SET password_hash=$1 WHERE id=$2', [hashed, userId]);
    await client.query('UPDATE auth_tokens SET used_at=now() WHERE token_hash=$1', [httpUtil.hash(token)]);
    await client.query('DELETE FROM user_sessions WHERE user_id=$1', [userId]);
    return userId;
  });
  const changed = await pool.query('SELECT email,display_name FROM users WHERE id=$1', [result]);
  await sendPasswordChangedEmail({ name: changed.rows[0]?.display_name || '', email: changed.rows[0]?.email || '' });
  response(res, null, 'Password berhasil diubah.');
});
app.post('/api/auth/change-password', requireUser, async (req, res) => { const { current, new: newPassword } = req.body || {}; if (!current || !newPassword || newPassword.length < 8) return failure(res, 'Data tidak valid.'); try { const user = await pool.query('SELECT * FROM users WHERE id=$1', [req.user.id]); if (!(await bcrypt.compare(current, user.rows[0].password_hash))) return failure(res, 'Password salah.'); const currentHash = httpUtil.hash(req.cookies.saku_session); await transaction(async client => { await client.query('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(newPassword, 12), req.user.id]); await client.query('DELETE FROM user_sessions WHERE user_id=$1 AND token_hash <> $2', [req.user.id, currentHash]); }); await sendPasswordChangedEmail({ name: user.rows[0].display_name, email: user.rows[0].email }); response(res, null, 'Password diubah.'); } catch (error) { failure(res, 'Gagal mengubah password.', 500); } });
app.post('/api/auth/change-email', requireUser, async (req, res) => {
  const { email } = req.body || {};
  const nextEmail = String(email || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(nextEmail)) return failure(res, 'Email tidak valid.');
  try {
    const token = await transaction(async client => {
      const existing = await client.query('SELECT 1 FROM users WHERE lower(email)=lower($1) AND id<>$2', [nextEmail, req.user.id]);
      if (existing.rowCount) throw new AppError('Email sudah terdaftar.', 409);
      await client.query('UPDATE users SET pending_email=$1 WHERE id=$2', [nextEmail, req.user.id]);
      await client.query("UPDATE auth_tokens SET used_at=COALESCE(used_at, clock_timestamp()) WHERE user_id=$1 AND kind='change_email' AND used_at IS NULL", [req.user.id]);
      const raw = generateSecureToken();
      await client.query("INSERT INTO auth_tokens(user_id,kind,token_hash,expires_at,delivery_status) VALUES($1,'change_email',$2,now()+($3 * interval '1 hour'),'pending')", [req.user.id, httpUtil.hash(raw), config.resend.emailVerificationTtlHours]);
      return raw;
    });
    const delivery = await sendEmailChangeEmail({ name: req.user.display_name, email: nextEmail, token });
    await pool.query('UPDATE auth_tokens SET delivery_status=$1,provider_message_id=$2 WHERE token_hash=$3', [delivery.delivered ? 'sent' : delivery.reason === 'resend_not_configured' ? 'skipped' : 'failed', delivery.providerMessageId || null, httpUtil.hash(token)]);
    if (!delivery.delivered && delivery.reason !== 'resend_not_configured') return failure(res, 'Email konfirmasi belum berhasil dikirim.', 502);
    response(res, null, 'Email dikirim. Buka tautan konfirmasi untuk menyelesaikan perubahan.');
  } catch (error) { failure(res, error.message || 'Gagal mengubah email.', error.status || 500); }
});
app.post('/api/auth/confirm-email-change', async (req, res) => {
  const { token } = req.body || {};
  if (typeof token !== 'string' || token.length < 32) return failure(res, 'Token tidak valid.', 400);
  try {
    await transaction(async client => {
      const consumed = await client.query("UPDATE auth_tokens SET used_at=clock_timestamp() WHERE token_hash=$1 AND kind='change_email' AND used_at IS NULL AND expires_at > clock_timestamp() RETURNING user_id", [httpUtil.hash(token)]);
      if (!consumed.rowCount) throw new AppError('Token konfirmasi tidak valid atau sudah kedaluwarsa.', 400);
      const userId = consumed.rows[0].user_id;
      const pending = await client.query('SELECT pending_email FROM users WHERE id=$1 FOR UPDATE', [userId]);
      const nextEmail = pending.rows[0]?.pending_email;
      if (!nextEmail) throw new AppError('Tidak ada perubahan email yang menunggu konfirmasi.', 400);
      await client.query('UPDATE users SET email=$1,pending_email=NULL WHERE id=$2', [nextEmail, userId]);
    });
    response(res, null, 'Email berhasil diperbarui.');
  } catch (error) { failure(res, error.message || 'Konfirmasi email gagal.', error.status || 500); }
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

// Admin endpoints
app.get('/api/admin/users', requireAdmin, async (req, res) => { const result = await pool.query('SELECT id,display_name,email,role,created_at FROM users ORDER BY created_at DESC'); response(res, result.rows); });
app.get('/api/admin/statistics', requireAdmin, async (req, res) => { const result = await pool.query('SELECT count(*)::int AS users, count(*) FILTER (WHERE role=\'admin\')::int AS admins FROM users'); response(res, result.rows[0]); });
app.put('/api/admin/settings', requireAdmin, async (req, res) => { const { enabled, message } = req.body || {}; if (typeof enabled !== 'boolean' || typeof message !== 'string' || !message.trim() || message.trim().length > 240) return failure(res, 'Setting tidak valid.'); try { await pool.query('UPDATE app_settings SET maintenance=$1,message=$2,updated_at=clock_timestamp() WHERE singleton=true', [enabled, message.trim()]); response(res, { maintenance: enabled, message: message.trim() }, 'Pengaturan berhasil diupdate.'); } catch (error) { failure(res, 'Gagal menyetting.', 500); } });
app.get('/api/admin/audit-logs', requireAdmin, async (req, res) => { const result = await pool.query('SELECT id,action,data,created_at FROM audit_logs ORDER BY created_at DESC LIMIT 100'); response(res, result.rows); });

// Notifications
app.get('/api/notifications', requireUser, async (req, res) => { const result = await pool.query('SELECT id,title,body,read_at,created_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100', [req.user.id]); response(res, result.rows); });
app.post('/api/notifications/:id/read', requireUser, async (req, res) => { const result = await pool.query('UPDATE notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id,read_at', [req.params.id, req.user.id]); if (!result.rowCount) return failure(res, 'Notifikasi tidak ditemukan.', 404); response(res, result.rows[0]); });

// Maintenance - only admin
app.put('/api/admin/maintenance', requireAdmin, async (req, res) => { const { enabled, message } = req.body || {}; if (typeof enabled !== 'boolean' || typeof message !== 'string' || !message.trim() || message.trim().length > 240) return failure(res, 'Setting tidak valid.'); try { await pool.query('UPDATE app_settings SET maintenance=$1,message=$2,updated_at=clock_timestamp() WHERE singleton=true', [enabled, message.trim()]); response(res, { maintenance: enabled, message: message.trim() }, 'Pengaturan berhasil diupdate.'); } catch (error) { failure(res, 'Gagal menyetting.', 500); } });

app.use((error, _req, res, _next) => { console.error(error); if (error instanceof AppError) return failure(res, error.message, error.status); failure(res, 'Terjadi kesalahan server.', 500); });
app.use((_req, res) => failure(res, 'Endpoint tidak ditemukan.', 404));

export default app;
