-- Saku Pintar local PostgreSQL migration 005: fix auth token kinds and add email outbox.
-- Safe over existing data: the only dropped object is a CHECK constraint, re-added
-- with a wider allow-list; no rows are deleted and no financial data is touched.

-- The original 001 check allowed only ('verify_email','reset_password'). Migration
-- 003 intended to add 'change_email' but ADD COLUMN IF NOT EXISTS is a no-op when the
-- column already exists, so the old narrow constraint survived in both existing and
-- freshly created databases. Drop and re-add the constraint with the full allow-list.
ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_kind_check;
ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_kind_check
  CHECK (kind IN ('verify_email','reset_password','change_email'));

-- Transactional outbox: a token email is written in the same transaction that
-- creates the hashed token. Delivery then happens with retry, so a provider outage
-- never loses a verification or reset link and no account is left unusable.
CREATE TABLE IF NOT EXISTS email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('verify_email','welcome','reset_password','password_changed','change_email')),
  recipient text NOT NULL,
  subject text NOT NULL,
  html text NOT NULL,
  text_body text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','skipped')),
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  provider_message_id text,
  token_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);

CREATE INDEX IF NOT EXISTS email_outbox_due ON email_outbox (next_attempt_at) WHERE status IN ('pending','failed');
CREATE INDEX IF NOT EXISTS email_outbox_user ON email_outbox (user_id, created_at DESC);

COMMENT ON TABLE email_outbox IS 'Transactional email queue: token emails are enqueued with their token and delivered with retry so a provider failure never loses a link.';
