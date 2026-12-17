-- Email delivery hardening: encrypted token envelope for retries, atomic claim state,
-- and a stable provider error code for diagnostics. Safe to replay.
ALTER TABLE email_outbox ADD COLUMN IF NOT EXISTS token_ciphertext text;
ALTER TABLE email_outbox ADD COLUMN IF NOT EXISTS provider_error_code text;
ALTER TABLE email_outbox ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

-- Index for the retry queue (pending rows waiting to be sent).
CREATE INDEX IF NOT EXISTS email_outbox_retry_queue
  ON email_outbox (next_attempt_at, created_at)
  WHERE status = 'pending';

COMMENT ON COLUMN email_outbox.token_ciphertext IS
  'AES-256-GCM encrypted one-time token used only to render a retry; never selected by any API.';
COMMENT ON COLUMN email_outbox.provider_error_code IS
  'Stable Resend error name/code for operations diagnostics.';
