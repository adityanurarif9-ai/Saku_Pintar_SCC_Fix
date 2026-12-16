import 'dotenv/config';
import path from 'node:path';

const required = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'SESSION_SECRET'];
export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 3000),
  database: {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  },
  sessionTtl: Number(process.env.SESSION_TTL || 604800),
  authTokenTtl: Number(process.env.AUTH_TOKEN_TTL || 3600),
  storagePath: path.resolve(process.env.STORAGE_PATH || './storage'),
  appUrl: process.env.APP_URL || 'http://127.0.0.1:5173',
  corsOrigin: process.env.CORS_ORIGIN || '',
};
if (config.nodeEnv !== 'test') {
  const missing = required.filter(key => !process.env[key]);
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
}
