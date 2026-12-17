export const DEFAULT_MAINTENANCE_MESSAGE = 'Kami sedang memperbarui SakuPintar agar lebih nyaman digunakan. Coba lagi sebentar, ya.';
export const OPEN_STATUS = { maintenance: false, message: DEFAULT_MAINTENANCE_MESSAGE, updated_at: null };
export function parseRuntimeStatus(value) {
  if (!value) return { maintenance: false, message: '', updated_at: null };
  if (typeof value.maintenance !== 'boolean') throw new Error('Status aplikasi tidak valid: maintenance harus boolean.');
  if (typeof value.message !== 'string') throw new Error('Status aplikasi tidak valid: message harus string.');
  const trimmed = value.message.trim();
  if (trimmed.length === 0) throw new Error('Status aplikasi tidak valid: message tidak boleh kosong.');
  if (trimmed.length > 240) throw new Error('Status aplikasi tidak valid: message maksimal 240 karakter.');
  return { maintenance: value.maintenance, message: trimmed, updated_at: typeof value.updated_at === 'string' ? value.updated_at : null };
}
export function requiresMaintenance(status, profile) { return status.maintenance === true && profile?.role !== 'admin'; }