import crypto from 'node:crypto';
export const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
export function ok(res, data = null, message = 'Request berhasil', status = 200) {
  return res.status(status).json({ success: true, message, data });
}
export function fail(res, message, status = 400, errors = []) {
  return res.status(status).json({ success: false, message, errors });
}
export class AppError extends Error {
  constructor(message, status = 400, errors = []) { super(message); this.status = status; this.errors = errors; }
}
export const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
