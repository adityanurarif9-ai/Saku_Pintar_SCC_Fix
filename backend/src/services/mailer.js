import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { logger } from '../logger.js';

// Mailer abstraction. No provider is configured by default, so messages go to a
// local file sink instead of claiming delivery. Set MAIL_PROVIDER to a real
// transport (e.g. smtp) in a later change; until then `delivered` stays false.
const outbox = path.join(config.storagePath, 'mail', 'outbox.jsonl');

export async function sendMail({ to, subject, text }) {
  const provider = process.env.MAIL_PROVIDER || 'file';
  if (provider !== 'file') throw new Error(`MAIL_PROVIDER "${provider}" belum didukung.`);
  const message = { to, subject, text, at: new Date().toISOString() };
  await fs.mkdir(path.dirname(outbox), { recursive: true });
  await fs.appendFile(outbox, `${JSON.stringify(message)}\n`);
  logger.info({ to, subject }, 'Email ditulis ke outbox lokal');
  return { delivered: false, sink: outbox };
}
