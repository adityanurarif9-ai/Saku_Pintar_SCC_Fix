-- Saku Pintar local PostgreSQL migration 003: auth and statistics support.
-- Safe to apply over existing data; all changes are ADD COLUMN / ADD CONSTRAINT / ADD INDEX.

-- Extend auth_tokens kinds to include change_email (used for change-email endpoint).
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'verify_email' CHECK (kind IN ('verify_email','reset_password','change_email'));

-- Index on reversed_at and goal_id for wallet transactions.
CREATE INDEX IF NOT EXISTS wallet_transactions_reversed ON wallet_transactions (reversed_at);
CREATE INDEX IF NOT EXISTS wallet_transactions_goal ON wallet_transactions (goal_id);

-- Index on notification and audit timestamps.
CREATE INDEX IF NOT EXISTS notifications_user_created ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_created ON audit_logs (created_at DESC);

-- Index on savings goals archived and user.
CREATE INDEX IF NOT EXISTS savings_goals_user_active ON savings_goals (user_id, archived_at, created_at);

-- Index on budgets user-month.
CREATE INDEX IF NOT EXISTS budgets_user_month ON budgets (user_id, month);

-- Users table optional extra audit field.
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_email text;

-- App settings safe baseline (singleton already exists).
COMMENT ON COLUMN app_settings.message IS 'Pesan untuk pengguna saat maintenance aktif';
