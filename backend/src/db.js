import pg from 'pg';
import { config } from './config.js';
import { logger } from './logger.js';

const { Pool } = pg;
export const pool = new Pool({ ...config.database, max: Number(process.env.DB_POOL_MAX || 10) });
pool.on('error', error => logger.error({ err: error }, 'PostgreSQL pool error'));

export async function query(text, params) {
  return pool.query(text, params);
}

/**
 * Run work inside a single transaction. Everything the callback does commits
 * together or rolls back together, so a financial mutation can never leave a
 * half-written wallet behind.
 */
export async function transaction(work, { isolation } = {}) {
  const client = await pool.connect();
  try {
    await client.query(isolation ? `BEGIN ISOLATION LEVEL ${isolation}` : 'BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) { logger.error({ err: rollbackError }, 'Rollback failed'); }
    throw error;
  } finally {
    client.release();
  }
}

export async function closePool() {
  await pool.end();
}
