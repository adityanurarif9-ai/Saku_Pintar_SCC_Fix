// Lightweight, privacy-safe runtime event tracing.
// Never logs tokens, cookies, passwords, emails or API keys. Events are short,
// structured records suitable for the browser console in dev and are no-ops in prod
// unless explicitly enabled.
const REDACT_KEYS = /password|token|cookie|secret|apikey|api_key|authorization|session/i;
const SENSITIVE_VALUE = /(eyJ[\w-]+\.[\w-]+\.[\w-]+)|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})|(saku_session=)|(Bearer\s+\S+)/;

export function redact(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return SENSITIVE_VALUE.test(value) ? '[redacted]' : value;
  if (typeof value !== 'object' || depth > 4) return typeof value === 'object' ? '[object]' : value;
  if (Array.isArray(value)) return value.slice(0, 50).map(item => redact(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = REDACT_KEYS.test(key) ? '[redacted]' : redact(item, depth + 1);
  }
  return out;
}

const enabled = (() => {
  try { return !!import.meta.env?.DEV; } catch { return false; }
})();

// Emit a trace event. `name` is a stable identifier (e.g. 'runtime.check.end').
export function trace(name, payload = {}) {
  if (!enabled) return;
  try {
    const safe = redact(payload);
    // eslint-disable-next-line no-console
    console.debug(`[saku-trace] ${name}`, safe);
  } catch { /* logging must never break the app */ }
}

export function traceError(name, error) {
  if (!enabled) return;
  try {
    // eslint-disable-next-line no-console
    console.debug(`[saku-trace] ${name}`, { message: error?.message, status: error?.status, code: error?.code });
  } catch { /* ignore */ }
}
