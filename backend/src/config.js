import 'dotenv/config';
import path from 'node:path';

const required = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'SESSION_SECRET', 'RESEND_API_KEY'];
const productionAppUrl = 'https://sakupintar.flexbox.web.id';
const emailFrom = process.env.EMAIL_FROM || 'Saku Pintar <noreply@mail.flexbox.web.id>';
const senderMatch = emailFrom.match(/<\s*([^<>\s]+)\s*>$/) || emailFrom.match(/^\s*([^<>\s]+)\s*$/);
const senderEmail = senderMatch?.[1]?.toLowerCase() || '';
const senderDomain = senderEmail.split('@')[1] || '';
const configuredSenderDomain = String(process.env.RESEND_SENDER_DOMAIN || 'mail.flexbox.web.id').trim().toLowerCase();
const validResendKey = value => /^re_[A-Za-z0-9_-]{10,}$/.test(String(value || '')) && !/^replace-with/i.test(String(value || ''));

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
  sessionSecret: process.env.SESSION_SECRET || '',
  sessionTtl: Number(process.env.SESSION_TTL || 604800),
  authTokenTtl: Number(process.env.AUTH_TOKEN_TTL || 3600),
  storagePath: path.resolve(process.env.STORAGE_PATH || './storage'),
  appUrl: process.env.APP_URL || 'http://127.0.0.1:5173',
  corsOrigin: process.env.CORS_ORIGIN || '',
  resend: {
    apiKey: process.env.RESEND_API_KEY,
    // Dedicated key for encrypting outbox token envelopes. Keeping it separate from
    // SESSION_SECRET means rotating the session secret does not orphan pending retries.
    // Rotating THIS key still invalidates un-sent token rows; users just re-request.
    tokenEncryptionKey: process.env.EMAIL_TOKEN_KEY || process.env.SESSION_SECRET || '',
    emailFrom,
    senderEmail,
    senderDomain,
    senderDomainExpected: configuredSenderDomain,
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
  if (config.nodeEnv === 'production') {
    if (!validResendKey(config.resend.apiKey)) throw new Error('RESEND_API_KEY must be a valid Resend API key in production');
    if (config.resend.senderDomain !== config.resend.senderDomainExpected) {
      throw new Error(`EMAIL_FROM must use verified sender domain ${config.resend.senderDomainExpected}`);
    }
    const url = new URL(config.resend.appBaseUrl);
    if (url.origin !== productionAppUrl || url.username || url.password) {
      throw new Error(`APP_BASE_URL must equal ${productionAppUrl} in production`);
    }
  } else if (!validResendKey(config.resend.apiKey)) {
    console.warn('[config] RESEND_API_KEY missing or placeholder; email delivery stays disabled.');
  }
}

export { productionAppUrl, validResendKey };
