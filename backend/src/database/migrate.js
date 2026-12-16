import fs from 'node:fs/promises';
import path from 'node:path';
import { pool } from '../db.js';

const dir = path.resolve('database/migrations');
export async function migrate() {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  // Existing databases created before migration tracking need a non-destructive baseline.
  const baseline = await pool.query("SELECT to_regclass('public.users') AS users, to_regclass('public.wallet_accounts') AS wallets");
  if (baseline.rows[0].users && baseline.rows[0].wallets) {
    await pool.query("INSERT INTO schema_migrations(version) VALUES('001_init.sql') ON CONFLICT DO NOTHING");
  }
  const files = (await fs.readdir(dir)).filter(file => file.endsWith('.sql')).sort();
  for (const file of files) {
    const exists = await pool.query('SELECT 1 FROM schema_migrations WHERE version=$1', [file]);
    if (exists.rowCount) continue;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(await fs.readFile(path.join(dir, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations(version) VALUES($1)', [file]);
      await client.query('COMMIT');
      console.log(`Applied ${file}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
}
if (import.meta.url === `file://${process.argv[1]}`) migrate().then(() => pool.end()).catch(error => { console.error(error); process.exit(1); });
