-- Saku Pintar local PostgreSQL hardening.
-- Non-destructive: safe to run against a database that already holds data.

-- Idempotent replay: keep the original response so a repeated request returns the
-- same result instead of mutating the balance again.
ALTER TABLE wallet_transactions ADD COLUMN IF NOT EXISTS request_fingerprint text;
ALTER TABLE wallet_transactions ADD COLUMN IF NOT EXISTS response jsonb;
ALTER TABLE wallet_transactions ADD COLUMN IF NOT EXISTS balance_after bigint;
ALTER TABLE wallet_transactions ADD COLUMN IF NOT EXISTS reversed_at timestamptz;

-- Savings goals: keep an update stamp and allow goals to be retired without
-- deleting their financial history.
ALTER TABLE savings_goals ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE savings_goals ADD COLUMN IF NOT EXISTS archived_at timestamptz;

-- A savings transfer must always point at the goal that received the money.
ALTER TABLE wallet_transactions DROP CONSTRAINT IF EXISTS wallet_transactions_transfer_goal;
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_transfer_goal CHECK (kind <> 'transfer' OR goal_id IS NOT NULL);

-- Avatars stay inside the owner's folder (mirrors the previous Supabase guard).
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_avatar_owner;
ALTER TABLE users ADD CONSTRAINT users_avatar_owner CHECK (avatar_path IS NULL OR (split_part(avatar_path, '/', 1) = id::text AND length(avatar_path) <= 180));

-- Query support for the wallet, statistics and admin screens.
CREATE INDEX IF NOT EXISTS wallet_transactions_user_created ON wallet_transactions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS user_sessions_expires ON user_sessions (expires_at);
CREATE INDEX IF NOT EXISTS auth_tokens_user_kind ON auth_tokens (user_id, kind, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_user_created ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_created ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS budgets_user_month ON budgets (user_id, month);
CREATE INDEX IF NOT EXISTS savings_goals_user_active ON savings_goals (user_id, archived_at, created_at);

-- Budgets are keyed by calendar month (Asia/Jakarta "YYYY-MM").
ALTER TABLE budgets DROP CONSTRAINT IF EXISTS budgets_month_format;
ALTER TABLE budgets ADD CONSTRAINT budgets_month_format CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$');
