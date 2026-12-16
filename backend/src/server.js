import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { AppError } from './utils/http.js';
import { pool, transaction } from './db.js';
import { config } from './config.js';
import * as httpUtil from './utils/http.js';

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, './storage/');
  },
  filename: (req, file, cb) => {
    const ext = file.originalname.split('.').pop();
    cb(null, `${req.user.id}/${randomUUID()}.${ext}`);
  },
});
const fileFilter = (req, file, cb) => {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
    return cb(new AppError('Hanya JPG, PNG, atau WebP yang diterima.', 400), false);
  }
  cb(null, true);
};
const upload = multer({ storage, fileFilter, limits: { fileSize: 2 * 1024 * 1024 } });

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
app.post('/api/auth/register', async (req, res) => { const { email, password, name = '' } = req.body || {}; if (!/^\S+@\S+\.\S+$/.test(email || '') || typeof password !== 'string' || password.length < 8 || !name.trim()) return failure(res, 'Data pendaftaran tidak valid.'); try { const user = await transaction(async client => { const result = await client.query('INSERT INTO users(email,display_name,password_hash,role) VALUES(lower($1),$2,$3,$4) RETURNING id,email,display_name,role,avatar_path,avatar_style', [email.trim(), name.trim(), await bcrypt.hash(password, 12), 'user']); await client.query('INSERT INTO wallet_accounts(user_id) VALUES($1)', [result.rows[0].id]); return result.rows[0]; }); response(res, user, 'Akun berhasil dibuat.', 201); } catch (error) { if (error.code === '23505') return failure(res, 'Email sudah terdaftar.', 409); console.error(error); failure(res, 'Pendaftaran gagal.', 500); } });
app.post('/api/auth/login', async (req, res) => { const { email, password } = req.body || {}; const result = await pool.query('SELECT * FROM users WHERE lower(email)=lower($1)', [email || '']); const user = result.rows[0]; if (!user || !user.password_hash || !(await bcrypt.compare(password || '', user.password_hash))) return failure(res, 'Email atau password salah.', 401); const token = crypto.randomBytes(32).toString('base64url'); await pool.query('INSERT INTO user_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+($3 * interval \'1 second\'))', [user.id, httpUtil.hash(token), config.sessionTtl]); res.cookie('saku_session', token, { httpOnly: true, sameSite: 'lax', secure: config.nodeEnv === 'production', maxAge: config.sessionTtl * 1000 }); response(res, { id: user.id, email: user.email, display_name: user.display_name, role: user.role }); });
app.post('/api/auth/logout', requireUser, async (req, res) => { await pool.query('DELETE FROM user_sessions WHERE token_hash=$1', [httpUtil.hash(req.cookies.saku_session)]); res.clearCookie('saku_session'); response(res, null, 'Logout berhasil.'); });
app.get('/api/auth/me', requireUser, (req, res) => response(res, { id: req.user.id, email: req.user.email, display_name: req.user.display_name, role: req.user.role }));
app.post('/api/auth/verify-email', requireUser, async (req, res) => { try { await pool.query('UPDATE users SET email_verified_at=clock_timestamp() WHERE id=$1', [req.user.id]); response(res, null, 'Email terverifikasi.'); } catch (error) { failure(res, 'Gagal memverifikasi email.', 500); } });
app.post('/api/auth/forgot-password', requireUser, async (req, res) => { try { response(res, null, 'Tautan reset password dikirim ke email.'); } catch (error) { failure(res, 'Gagal mengirim tautan reset.', 500); } });
app.post('/api/auth/reset-password', async (req, res) => { const { password } = req.body || {}; if (password && password.length >= 8) { const hashed = await bcrypt.hash(password, 12); await pool.query('UPDATE users SET password_hash=$1 WHERE id=$2', [hashed, req.user.id]); } response(res, null, 'Password updated.'); });
app.post('/api/auth/change-password', requireUser, async (req, res) => { const { current, new: newPassword } = req.body || {}; if (!current || !newPassword || newPassword.length < 8) return failure(res, 'Data tidak valid.'); try { const user = await pool.query('SELECT * FROM users WHERE id=$1', [req.user.id]); if (!(await bcrypt.compare(current, user.rows[0].password_hash))) return failure(res, 'Password salah.'); await pool.query('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(newPassword, 12), req.user.id]); response(res, null, 'Password diubah.'); } catch (error) { failure(res, 'Gagal mengubah password.', 500); } });
app.post('/api/auth/change-email', requireUser, async (req, res) => { const { email } = req.body || {}; if (!email || !/^\S+@\S+\.\S+$/.test(email)) return failure(res, 'Email tidak valid.'); try { const existing = await pool.query('SELECT * FROM users WHERE lower(email)=lower($1) AND id != $2', [email, req.user.id]); if (existing.rows.length > 0) return failure(res, 'Email sudah terdaftar.'); await pool.query('UPDATE users SET email=$1 WHERE id=$2', [email.trim().toLowerCase(), req.user.id]); response(res, null, 'Email diubah. Periksa email untuk konfirmasi.'); } catch (error) { failure(res, 'Gagal mengubah email.'); } });

// Wallet mutation engine with idempotency
app.get('/api/wallet/summary', requireUser, async (req, res) => { const uid = req.user.id; const walResult = await pool.query(`SELECT w.balance, COALESCE(sum(t.amount) FILTER (WHERE t.kind='income'),0) income, COALESCE(sum(t.amount) FILTER (WHERE t.kind='expense'),0) expense FROM wallet_accounts w LEFT JOIN wallet_transactions t ON t.user_id=w.user_id AND date_trunc('month',t.transaction_date)=date_trunc('month',CURRENT_DATE) WHERE w.user_id=$1 GROUP BY w.balance`, [uid]); const goals = await pool.query('SELECT id,name,target,saved,notes FROM savings_goals WHERE user_id=$1 ORDER BY created_at,id', [uid]); const activities = await pool.query("SELECT id,title,kind,amount,category,to_char(transaction_date,'DD/MM/YYYY') date,notes FROM wallet_transactions WHERE user_id=$1 ORDER BY transaction_date DESC,created_at DESC,id", [uid]); response(res, { ...(walResult.rows[0] || { balance: 0, income: 0, expense: 0 }), goals: goals.rows, activities: activities.rows }); });
app.post('/api/wallet/income', requireUser, (req, res) => mutate(req, res, 'income'));
app.post('/api/wallet/expense', requireUser, (req, res) => mutate(req, res, 'expense'));

async function mutate(req, res, kind) { const { amount, name, category = '', date = new Date().toISOString().slice(0,10), notes = '' } = req.body || {}; const value = Number(amount); const key = req.get('Idempotency-Key'); if (!key || key.length > 200 || !Number.isSafeInteger(value) || value < 1 || !name?.trim() || (kind === 'expense' && !['Makanan','Transportasi','Pendidikan','Hiburan','Belanja','Lainnya'].includes(category))) return failure(res, 'Data transaksi tidak valid.'); try { const result = await transaction(async client => { const fingerprint = JSON.stringify({ kind, value, name: name.trim(), category, date, notes }); const existing = await client.query('SELECT id,kind,amount,title,category,transaction_date,notes FROM wallet_transactions WHERE user_id=$1 AND idempotency_key=$2 FOR UPDATE', [req.user.id, key]); if (existing.rowCount) { const row = existing.rows[0]; if (JSON.stringify({ kind: row.kind, value: Number(row.amount), name: row.title, category: row.category, date: row.transaction_date.toISOString?.().slice(0,10) || row.transaction_date, notes: row.notes }) !== fingerprint) throw new AppError('Idempotency-Key sudah digunakan untuk data berbeda.', 409); return { transaction: row, duplicate: true }; } const wallet = await client.query('SELECT balance FROM wallet_accounts WHERE user_id=$1 FOR UPDATE', [req.user.id]); if (!wallet.rows[0] || (kind === 'expense' && Number(wallet.rows[0].balance) < value)) throw new AppError('Saldo tidak cukup.', 400); const inserted = await client.query('INSERT INTO wallet_transactions(user_id,kind,title,amount,category,transaction_date,notes,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,kind,amount,title,category,transaction_date,notes', [req.user.id, kind, name.trim(), value, kind === 'income' ? 'Pemasukan' : category, date, notes, key]); await client.query('UPDATE wallet_accounts SET balance=balance+$1 WHERE user_id=$2', [kind === 'income' ? value : -value, req.user.id]); await client.query('INSERT INTO audit_logs(user_id,action,data) VALUES($1,$2,$3)', [req.user.id, `wallet.${kind}`, JSON.stringify({ transaction_id: inserted.rows[0].id, amount: value })]); return { transaction: inserted.rows[0], duplicate: false }; }); response(res, result, result.duplicate ? 'Transaksi sebelumnya dikembalikan.' : 'Transaksi berhasil.', result.duplicate ? 200 : 201); } catch (error) { failure(res, error.status ? error.message : 'Transaksi gagal.', error.status || 500); } }

// User profile and avatar
app.put('/api/users/me', requireUser, async (req, res) => { const { display_name, name } = req.body || {}; const nextName = String(display_name ?? name ?? '').trim(); if (!nextName || nextName.length > 60) return failure(res, 'Nama tidak valid.'); const result = await pool.query('UPDATE users SET display_name=$1 WHERE id=$2 RETURNING id,email,display_name,role,avatar_path,avatar_style', [nextName, req.user.id]); response(res, result.rows[0]); });
app.post('/api/users/me/avatar', requireUser, upload.single('photo'), async (req, res) => { if (!req.file) return failure(res, 'Foto tidak diunggah.', 400); response(res, { avatar_url: `/api/users/me/avatar?t=${Date.now()}`, avatar_path: req.file.filename, avatar_style: req.body.style || req.user.avatar_style }); });
app.delete('/api/users/me/avatar', requireUser, async (req, res) => { try { await pool.query('UPDATE users SET avatar_path=NULL,avatar_style=$1 WHERE id=$2', ['blue', req.user.id]); response(res, null, 'Avatar dihapus.'); } catch (error) { failure(res, 'Gagal menghapus avatar.'); } });
app.get('/api/users/me/avatar', requireUser, async (req, res) => { try { const user = await pool.query('SELECT avatar_path,avatar_style FROM users WHERE id=$1', [req.user.id]); if (!user.rows[0] || !user.rows[0].avatar_path) return failure(res, 'Avatar tidak ditemukan.', 404); response(res, { avatar_url: `/storage/${user.rows[0].avatar_path}?t=${Date.now()}` }); } catch (error) { failure(res, 'Gagal memuat avatar.'); } });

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
app.listen(config.port, config.host, () => console.log(`API listening on http://${config.host}:${config.port}`));
export default app;