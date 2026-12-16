import http from 'node:http';
import app from './app.js';
import { pool, closePool } from './db.js';
import { config } from './config.js';

let server;
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received. Shutting down...`);
  try {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await closePool();
    console.log('HTTP server and PostgreSQL pool closed.');
    process.exitCode = 0;
  } catch (error) {
    console.error('Graceful shutdown failed:', error);
    process.exitCode = 1;
  }
}

async function start() {
  await pool.query('SELECT 1');
  server = http.createServer(app);
  server.on('error', error => {
    console.error('Server error:', error);
    process.exitCode = 1;
  });
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
    server.listen(config.port, config.host);
  });
  console.log(`API listening on http://${config.host}:${config.port}`);
}

process.once('SIGINT', () => { shutdown('SIGINT').catch(error => { console.error(error); process.exitCode = 1; }); });
process.once('SIGTERM', () => { shutdown('SIGTERM').catch(error => { console.error(error); process.exitCode = 1; }); });

start().catch(async error => {
  console.error('Backend startup failed:', error);
  await closePool().catch(() => {});
  process.exitCode = 1;
});
