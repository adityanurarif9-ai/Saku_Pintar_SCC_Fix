import 'dotenv/config';
import path from 'node:path';

const required = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'SESSION_SECRET', 'RESEND_API_KEY'];
export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 3000),
  database: {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  },
  sessionTtl: Number(process.env.SESSION_TTL || 604800),
  authTokenTtl: Number(process.env.AUTH_TOKEN_TTL || 3600),
  storagePath: path.resolve(process.env.STORAGE_PATH || './storage'),
  appUrl: process.env.APP_URL || 'http://127.0.0.1:5173',
  corsOrigin: process.env.CORS_ORIGIN || '',
  resend: {
    apiKey: process.env.RESEND_API_KEY,
    emailFrom: process.env.EMAIL_FROM || 'Saku Pintar <noreply@mail.flexbox.web.id>',
    emailReplyTo: process.env.EMAIL_REPLY_TO || '',
    appBaseUrl: process.env.APP_BASE_URL || 'http://127.0.0.1:5173',
    emailVerificationTtlHours: Number(process.env.EMAIL_VERIFICATION_TTL_HOURS || 24),
    passwordResetTtlMinutes: Number(process.env.PASSWORD_RESET_TTL_MINUTES || 30),
    timeoutMs: Number(process.env.RESEND_TIMEOUT_MS || 10000),
    outboxIntervalMs: Number(process.env.EMAIL_OUTBOX_INTERVAL_MS || 60000),
    outboxBatch: Number(process.env.EMAIL_OUTBOX_BATCH || 20),
    outboxMaxAttempts: Number(process.env.EMAIL_OUTBOX_MAX_ATTEMPTS || 8),
    outboxBaseBackoffMs: Number(process.env.EMAIL_OUTBOX_BACKOFF_MS || 30000),
  },
};
if (config.nodeEnv !== 'test') {
  const missing = required.filter(key => !process.env[key]);
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  // Placeholders keep local dev bootable; real delivery still fails loudly in the mailer.
  const placeholder = ['RESEND_API_KEY', 'SESSION_SECRET'].filter(key => /^replace-with/.test(process.env[key] || ''));
  if (placeholder.length) console.warn(`[config] Placeholder values still set: ${placeholder.join(', ')}`);
  if (config.nodeEnv === 'production') {
    const url = new URL(config.resend.appBaseUrl);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('APP_BASE_URL must use HTTPS in production');
  }
}
