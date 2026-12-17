-- Email delivery metadata. Non-destructive and safe to replay.
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS provider_message_id text;
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'pending';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'auth_tokens_delivery_status') THEN
    ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_delivery_status CHECK (delivery_status IN ('pending','sent','failed','skipped'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS auth_tokens_expiry ON auth_tokens (expires_at) WHERE used_at IS NULL;

-- Cleanup query can run from scheduled maintenance without touching user data.
COMMENT ON TABLE auth_tokens IS 'Hashed, single-use verification and password-reset tokens; expired rows may be cleaned safely.';
