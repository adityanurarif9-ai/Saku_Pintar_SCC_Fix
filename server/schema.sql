-- Standalone PostgreSQL. Re-runnable setup; no Supabase schemas or roles required.
CREATE SCHEMA IF NOT EXISTS saku;
CREATE TABLE IF NOT EXISTS saku.accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL,
 encrypted_password text NOT NULL, email_confirmed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 banned_until timestamptz, is_anonymous boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS accounts_email ON saku.accounts(lower(email));
CREATE TABLE IF NOT EXISTS saku.profiles (
 id uuid PRIMARY KEY REFERENCES saku.accounts(id), display_name text NOT NULL DEFAULT '' CHECK(length(display_name) <= 60),
 email text NOT NULL, role text NOT NULL DEFAULT 'user' CHECK(role IN ('admin','user')),
 created_at timestamptz NOT NULL DEFAULT now(), avatar_path text, avatar_style text NOT NULL DEFAULT 'blue' CHECK(avatar_style IN ('blue','green','purple','peach'))
);
CREATE TABLE IF NOT EXISTS saku.wallet_accounts (
 user_id uuid PRIMARY KEY REFERENCES saku.accounts(id), balance bigint NOT NULL DEFAULT 0 CHECK(balance BETWEEN 0 AND 9000000000000)
);
CREATE TABLE IF NOT EXISTS saku.savings_goals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES saku.accounts(id),
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 60), target bigint NOT NULL CHECK(target BETWEEN 1 AND 999999999999),
 saved bigint NOT NULL DEFAULT 0 CHECK(saved BETWEEN 0 AND target), notes text NOT NULL DEFAULT '' CHECK(length(notes)<=300), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS saku.wallet_transactions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES saku.accounts(id),
 kind text NOT NULL CHECK(kind IN ('income','expense','transfer')), title text NOT NULL CHECK(length(title) BETWEEN 1 AND 100),
 amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 999999999999), category text NOT NULL, transaction_date date NOT NULL,
 notes text NOT NULL DEFAULT '' CHECK(length(notes)<=300), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS goals_owner ON saku.savings_goals(user_id,created_at);
CREATE INDEX IF NOT EXISTS transactions_owner ON saku.wallet_transactions(user_id,transaction_date,created_at);
CREATE TABLE IF NOT EXISTS saku.saku_app_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), maintenance boolean NOT NULL DEFAULT false,
 message text NOT NULL DEFAULT 'Kami sedang memperbarui SakuPintar agar lebih nyaman digunakan. Coba lagi sebentar, ya.' CHECK(length(btrim(message)) BETWEEN 1 AND 240), updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO saku.saku_app_settings(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS saku.sessions (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES saku.accounts(id), expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_owner ON saku.sessions(user_id);
CREATE TABLE IF NOT EXISTS saku.auth_tokens (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES saku.accounts(id), kind text NOT NULL,
 payload jsonb NOT NULL DEFAULT '{}', expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS saku.email_changes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES saku.accounts(id), email text NOT NULL,
 old_confirmed boolean NOT NULL DEFAULT false, new_confirmed boolean NOT NULL DEFAULT false, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS saku.rate_limits (key text PRIMARY KEY, window_start timestamptz NOT NULL, attempts integer NOT NULL);
CREATE TABLE IF NOT EXISTS saku.imports (checksum text PRIMARY KEY, imported_at timestamptz NOT NULL DEFAULT now(), manifest jsonb NOT NULL);
REVOKE ALL ON SCHEMA saku FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA saku FROM PUBLIC;
