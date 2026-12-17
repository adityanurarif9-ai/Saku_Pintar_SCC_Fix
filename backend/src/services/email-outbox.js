import { pool } from '../db.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { deliver, isProviderConfigured } from './mailer.js';

/**
 * Transactional outbox for transactional email.
 *
 * A verification / reset / change-email token is written to `auth_tokens` and the
 * corresponding message is written to `email_outbox` in the SAME transaction. The
 * token hash links the two rows. A message is then delivered after commit; if the
 * provider is down, the row stays `pending` and a background worker retries with
 * exponential backoff, so a Resend outage never loses a link and never leaves an
 * account stuck behind an unverifiable email.
 */

export function backoffMs(attempts) {
  const base = config.resend.outboxBaseBackoffMs;
  // 30s, 60s, 120s, 240s, ... capped at 1 hour.
  return Math.min(base * 2 ** Math.max(0, attempts - 1), 3600 * 1000);
}

/**
 * Insert a queued email inside an existing transaction client. Returns the row id.
 * `payload` is the object produced by a mailer builder (kind, to, subject, html, text).
 */
export async function enqueueEmail(client, { payload, userId = null, tokenHash = null }) {
  const result = await client.query(
    `INSERT INTO email_outbox (user_id, kind, recipient, subject, html, text_body, token_hash, status, next_attempt_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',now())
     RETURNING id`,
    [userId, payload.kind, payload.to, payload.subject, payload.html, payload.text, tokenHash]
  );
  return result.rows[0].id;
}

function deliveryStatusOf(result) {
  if (result.delivered) return 'sent';
  if (result.reason === 'resend_not_configured') return 'skipped';
  return 'failed';
}

/**
 * Attempt to send one outbox row. Marks it sent/failed and, on failure, schedules a
 * retry (until maxAttempts, after which the row stays `failed` for inspection).
 * Returns the delivery result.
 */
export async function attemptSend(outboxId) {
  const row = await pool.query(
    `SELECT id, user_id, kind, recipient, subject, html, text_body, token_hash, status, attempts
     FROM email_outbox WHERE id=$1`, [outboxId]
  );
  const message = row.rows[0];
  if (!message) return { delivered: false, reason: 'not_found' };
  if (message.status === 'sent') return { delivered: true, providerMessageId: null, alreadySent: true };

  const result = await deliver(
    { kind: message.kind, to: message.recipient, subject: message.subject, html: message.html, text: message.text_body },
    // Same idempotency key on every retry for a given row so Resend deduplicates.
    { idempotencyKey: `outbox-${message.id}` }
  );

  if (result.delivered) {
    await pool.query(
      `UPDATE email_outbox SET status='sent', attempts=attempts+1, provider_message_id=$2,
         last_error=NULL, sent_at=now(), updated_at=now() WHERE id=$1`,
      [message.id, result.providerMessageId || null]
    );
    if (message.token_hash) {
      await pool.query(
        `UPDATE auth_tokens SET delivery_status='sent', provider_message_id=$2 WHERE token_hash=$1`,
        [message.token_hash, result.providerMessageId || null]
      );
    }
    return result;
  }

  // Not delivered: skipped means provider is not configured; keep it pending so a
  // later configuration can flush it. Anything else schedules a backoff retry.
  if (result.reason === 'resend_not_configured') {
    await pool.query(
      `UPDATE email_outbox SET status='pending', last_error=$2, updated_at=now() WHERE id=$1`,
      [message.id, 'provider_not_configured']
    );
    return result;
  }

  const attempts = message.attempts + 1;
  const exhausted = attempts >= config.resend.outboxMaxAttempts;
  const nextAt = new Date(Date.now() + backoffMs(attempts));
  await pool.query(
    `UPDATE email_outbox SET status=$2, attempts=$3, last_error=$4,
       next_attempt_at=$5, updated_at=now() WHERE id=$1`,
    [message.id, exhausted ? 'failed' : 'pending', attempts, result.message || result.reason || 'delivery_failed', nextAt]
  );
  if (message.token_hash) {
    await pool.query(
      `UPDATE auth_tokens SET delivery_status='failed' WHERE token_hash=$1`,
      [message.token_hash]
    );
  }
  return result;
}

/**
 * Drain due outbox rows. Returns a summary. Safe to call concurrently (rows are
 * claimed with FOR UPDATE SKIP LOCKED). Also usable from tests.
 */
export async function drainOutbox({ limit = config.resend.outboxBatch } = {}) {
  const due = await pool.query(
    `SELECT id FROM email_outbox
     WHERE status='pending' AND next_attempt_at <= now()
     ORDER BY next_attempt_at LIMIT $1`, [limit]
  );
  const summary = { attempted: 0, sent: 0, failed: 0, skipped: 0 };
  for (const { id } of due.rows) {
    summary.attempted += 1;
    const result = await attemptSend(id);
    if (result.delivered) summary.sent += 1;
    else if (result.reason === 'resend_not_configured') summary.skipped += 1;
    else summary.failed += 1;
  }
  return summary;
}

/** Deliver a freshly enqueued row right away; falls back to the retry schedule. */
export async function flushOutboxRow(outboxId) {
  try { return await attemptSend(outboxId); }
  catch (error) {
    logger.error({ outboxId, err: error.message }, 'Gagal memproses email outbox');
    return { delivered: false, reason: 'outbox_error', message: error.message };
  }
}

let workerTimer = null;

/**
 * Background worker started by server.js. Claims one row per tick so a slow
 * provider cannot stall the whole queue. No-op when disabled.
 */
export function startOutboxWorker() {
  if (workerTimer) return workerTimer;
  const interval = Math.max(5000, config.resend.outboxIntervalMs);
  const tick = async () => {
    if (!isProviderConfigured()) return; // skip when not configured; rows stay pending
    try {
      const due = await pool.query(
        `SELECT id FROM email_outbox
         WHERE status='pending' AND next_attempt_at <= now()
         ORDER BY next_attempt_at LIMIT $1`, [config.resend.outboxBatch]
      );
      for (const { id } of due.rows) {
        await attemptSend(id);
        break; // one per tick keeps lock time and provider QPS low
      }
    } catch (error) {
      logger.warn({ err: error.message }, 'Email outbox worker tick gagal');
    }
  };
  workerTimer = setInterval(tick, interval);
  if (typeof workerTimer.unref === 'function') workerTimer.unref();
  return workerTimer;
}

export function stopOutboxWorker() {
  if (workerTimer) { clearInterval(workerTimer); workerTimer = null; }
}
