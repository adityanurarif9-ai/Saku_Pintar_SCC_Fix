const request = async (path, options = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || 10000);
  try {
    const isForm = options.body instanceof FormData;
    const response = await fetch(path, { ...options, credentials: 'include', headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(options.headers || {}) }, signal: controller.signal });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.success === false) { const error = new Error(body.message || 'Request gagal.'); error.status = response.status; error.errors = body.errors; throw error; }
    return body.data;
  } finally { clearTimeout(timer); }
};
export const api = {
  me: () => request('/api/auth/me'),
  login: (email, password) => request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  register: (email, password, name) => request('/api/auth/register', { method: 'POST', body: JSON.stringify({ email, password, name }) }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  wallet: () => request('/api/wallet/summary'),
  mutate: (kind, data) => request(`/api/wallet/${kind}`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(data) }),
  adminMembers: () => request('/api/admin/users'),
  runtimeStatus: () => request('/api/runtime/status'),
  setMaintenance: (enabled, message) => request('/api/admin/maintenance', { method: 'PUT', body: JSON.stringify({ enabled, message }) }),
};
export default request;
