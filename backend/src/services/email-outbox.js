import crypto from 'node:crypto';
import { transaction } from '../db.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import {
  buildEmailChangeEmail, buildPasswordResetEmail, buildVerificationEmail,
  deliver, isProviderConfigured,
} from './mailer.js';

const TOKEN_EMAIL_BUILDERS = {
  verify_email: buildVerificationEmail,
  reset_password: buildPasswordResetEmail,
  change_email: buildEmailChangeEmail,
};

function encryptionKey() {
  return crypto.createHash('sha256').update(config.resend.tokenEncryptionKey, 'utf8').digest();
}

function encryptToken(token) {
  if (!token) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [Buffer.from(iv).toString('base64url'), Buffer.from(tag).toString('base64url'), Buffer.from(ciphertext).toString('base64url')].join('.');
}

function decryptToken(ciphertext) {
  if (!ciphertext) return null;
  const [ivBase64, tagBase64, valueBase64] = String(ciphertext).split('.');
  if (!ivBase64 || !tagBase64 || !valueBase64) throw new Error('Malformed outbox token envelope');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivBase64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagBase64, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(valueBase64, 'base64url')), decipher.final()]).toString('utf8');
}

export function backoffMs(attempts) {
  const base = config.resend.outboxBaseBackoffMs;
  return Math.min(base * 2 ** Math.max(0, attempts - 1), 3600 * 1000);
}

/**
 * Insert an email inside the caller's DB transaction. Token emails pass the raw token:
 * production stores only an encrypted retry envelope (token_ciphertext) and no body,
 * so a usable one-time token is never readable from the outbox table. Dev/test keep the
 * rendered body so the local recovery fixture can read the link it would email.
 */
export async function enqueueEmail(client, { payload, userId = null, tokenHash = null, token = null }) {
  if (token && (!tokenHash || !TOKEN_EMAIL_BUILDERS[payload.kind])) throw new Error('Token outbox payload invalid');
  const tokenCiphertext = token ? encryptToken(token) : null;
  const redact = Boolean(token) && config.nodeEnv === 'production';
  const html = redact ? '' : (payload.html || '');
  const textBody = redact ? '' : (payload.text || '');
  const result = await client.query(
    `INSERT INTO email_outbox
      (user_id, kind, recipient, subject, html, text_body, token_hash, token_ciphertext, status, next_attempt_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',now())
     RETURNING id`,
    [userId, payload.kind, payload.to, payload.subject, html, textBody, tokenHash, tokenCiphertext]
  );
  return result.rows[0].id;
}

async function renderMessage(message) {
  if (!message.token_hash && !message.token_ciphertext) {
    return { kind: message.kind, to: message.recipient, subject: message.subject, html: message.html, text: message.text_body };
  }
  // If we have an encrypted token, decrypt it and render the full message with that token.
  if (message.token_ciphertext) {
    try {
      const token = decryptToken(message.token_ciphertext);
      if (!token) throw new Error('Failed to decrypt token');
      const builder = TOKEN_EMAIL_BUILDERS[message.kind];
      if (!builder) throw new Error('Unknown email kind');
      return builder({ name: message.display_name, email: message.recipient, token });
    } catch (error) {
      logger.error({ err: error.message, outboxId: message.id }, 'Failed to decrypt outbox token for retry');
      throw error;
    }
  }
  // Legacy row: body is already rendered. It cannot be recreated without raw token.
  if (!message.html || !message.text_body) throw new Error('Legacy token email cannot be safely retried');
  return { kind: message.kind, to: message.recipient, subject: message.subject, html: message.html, text: message.text_body };
}

/** Claim exactly one due row in a transaction. SKIP LOCKED prevents concurrent
 * replicas from submitting the same message. A stale `sending` claim is returned
 * to pending if a process died after claiming it. */
async function claimOutboxRow(outboxId = null) {
  return transaction(async client => {
    await client.query(
      `UPDATE email_outbox
       SET status='pending', claimed_at=NULL, updated_at=now()
       WHERE status='sending' AND (claimed_at IS NULL OR claimed_at < now() - ($1 * interval '1 millisecond'))`,
      [config.resend.timeoutMs * 2]
    );
    const result = await client.query(
      `WITH candidate AS (
         SELECT id FROM email_outbox
         WHERE status='pending' AND next_attempt_at <= now()
           AND ($1::uuid IS NULL OR id=$1)
         ORDER BY next_attempt_at, created_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE email_outbox o
       SET status='sending', claimed_at=now(), updated_at=now()
       FROM candidate
       WHERE o.id=candidate.id
       RETURNING o.id, o.user_id, o.kind, o.recipient, o.subject, o.html, o.text_body,
                 o.token_hash, o.token_ciphertext, o.attempts`,
      [outboxId]
    );
    if (!result.rowCount) return null;
    const message = result.rows[0];
    const user = message.user_id
      ? await client.query('SELECT display_name FROM users WHERE id=$1', [message.user_id])
      : { rows: [] };
    return { ...message, display_name: user.rows[0]?.display_name || '' };
  });
}

async function updateTokenDelivery(client, tokenHash, values) {
  if (!tokenHash) return;
  await client.query(
    `UPDATE auth_tokens
     SET delivery_status=$2, provider_message_id=COALESCE($3, provider_message_id)
     WHERE token_hash=$1`,
    [tokenHash, values.status, values.providerMessageId || null]
  );
}

async function markSent(message, result) {
  await transaction(async client => {
    await client.query(
      `UPDATE email_outbox
       SET status='sent', attempts=attempts+1, provider_message_id=$2, provider_error_code=NULL,
           last_error=NULL, sent_at=now(), claimed_at=NULL, updated_at=now(),
           html=CASE WHEN token_hash IS NOT NULL THEN '' ELSE html END,
           text_body=CASE WHEN token_hash IS NOT NULL THEN '' ELSE text_body END
       WHERE id=$1`,
      [message.id, result.providerMessageId]
    );
    await updateTokenDelivery(client, message.token_hash, { status: 'sent', providerMessageId: result.providerMessageId });
  });
}

async function markFailure(message, result) {
  const attempts = message.attempts + 1;
  const notConfigured = result.reason === 'resend_not_configured';
  const exhausted = !notConfigured && attempts >= config.resend.outboxMaxAttempts;
  const status = exhausted ? 'failed' : 'pending';
  const nextAttempt = new Date(Date.now() + (notConfigured ? 3600 * 1000 : backoffMs(attempts)));
  await transaction(async client => {
    await client.query(
      `UPDATE email_outbox
       SET status=$2, attempts=$3, provider_error_code=$4, last_error=$5,
           next_attempt_at=$6, claimed_at=NULL, updated_at=now()
       WHERE id=$1`,
      [message.id, status, attempts, result.providerErrorCode || result.reason || 'delivery_failed', result.message || result.reason || 'delivery_failed', nextAttempt]
    );
    await updateTokenDelivery(client, message.token_hash, { status: notConfigured ? 'skipped' : 'failed' });
  });
}

/** Attempt exactly one claimed row. */
export async function attemptSend(outboxId) {
  const message = await claimOutboxRow(outboxId);
  if (!message) return { delivered: false, reason: 'not_due_or_claimed' };
  let result;
  try {
    // Render the email with the encrypted token so the provider receives the plain token.
    const rendered = await renderMessage(message);
    result = await deliver(rendered, { idempotencyKey: `outbox-${message.id}` });
  } catch (error) {
    result = { delivered: false, reason: 'outbox_render_error', providerErrorCode: 'outbox_render_error', message: error.message };
  }
  if (result.delivered) await markSent(message, result);
  else await markFailure(message, result);
  logger.info({ emailType: message.kind, recipient: message.recipient, outboxId: message.id, deliveryStatus: result.delivered ? 'sent' : 'pending', retryAttempts: message.attempts + 1, providerMessageId: result.providerMessageId || null, providerErrorCode: result.providerErrorCode || result.reason || null }, 'Email outbox delivery updated');
  return result;
}

export async function drainOutbox({ limit = config.resend.outboxBatch } = {}) {
  const summary = { attempted: 0, sent: 0, failed: 0, skipped: 0 };
  for (let index = 0; index < limit; index += 1) {
    const result = await attemptSend();
    if (result.reason === 'not_due_or_claimed') break;
    summary.attempted += 1;
    if (result.delivered) summary.sent += 1;
    else if (result.reason === 'resend_not_configured') summary.skipped += 1;
    else summary.failed += 1;
  }
  return summary;
}

export async function flushOutboxRow(outboxId) {
  try { return await attemptSend(outboxId); }
  catch (error) {
    logger.error({ outboxId, err: error.message }, 'Gagal memproses email outbox');
    return { delivered: false, reason: 'outbox_error', providerErrorCode: 'outbox_error', message: error.message };
  }
}

let workerTimer = null;
export function startOutboxWorker() {
  if (workerTimer) return workerTimer;
  const interval = Math.max(5000, config.resend.outboxIntervalMs);
  const tick = async () => {
    try {
      const summary = await drainOutbox();
      if (summary.attempted) logger.info({ ...summary, providerConfigured: isProviderConfigured() }, 'Email outbox worker tick');
    } catch (error) {
      logger.warn({ err: error.message }, 'Email outbox worker tick gagal');
    }
  };
  void tick();
  workerTimer = setInterval(() => { void tick(); }, interval);
  if (typeof workerTimer.unref === 'function') workerTimer.unref();
  return workerTimer;
}

export function stopOutboxWorker() {
  if (workerTimer) { clearInterval(workerTimer); workerTimer = null; }
}
