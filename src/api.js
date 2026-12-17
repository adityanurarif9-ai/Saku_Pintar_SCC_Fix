const request = async (path, options = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || 10000);
  try {
    const isForm = options.body instanceof FormData;
    const response = await fetch(path, { ...options, credentials: 'include', headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(options.headers || {}) }, signal: controller.signal });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.success === false) { const error = new Error(body.message || 'Request gagal.'); error.status = response.status; error.errors = body.errors; error.code = body.code; throw error; }
    return body.data;
  } finally { clearTimeout(timer); }
};
export const api = {
  me: () => request('/api/auth/me'), login: (email, password) => request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  register: (email, password, name) => request('/api/auth/register', { method: 'POST', body: JSON.stringify({ email, password, name }) }), logout: () => request('/api/auth/logout', { method: 'POST' }),
  wallet: () => request('/api/wallet/summary'), adminMembers: () => request('/api/admin/users'), runtimeStatus: () => request('/api/runtime/status'),
  setMaintenance: (enabled, message) => request('/api/admin/maintenance', { method: 'PUT', body: JSON.stringify({ enabled, message }) }),
  forgotPassword: email => request('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }),
  resetPassword: (password, token) => request('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({ password, token }) }),
  verifyEmail: token => request('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) }),
  resendVerification: email => request('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email }) }),
  confirmEmailChange: token => request('/api/auth/confirm-email-change', { method: 'POST', body: JSON.stringify({ token }) }),
  changePassword: ({ current, password }) => request('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ current, new: password }) }),
  changeEmail: ({ email, password }) => request('/api/auth/change-email', { method: 'POST', body: JSON.stringify({ email, password }) }),
  updateProfile: data => request('/api/users/me', { method: 'PUT', body: JSON.stringify(data) }),
  saveBudget: (category, limit_amount, month) => request('/api/budgets', { method: 'PUT', body: JSON.stringify({ category, limit_amount, month }) }),
  getBudget: month => request(`/api/budgets?month=${encodeURIComponent(month)}`),
  createGoal: data => request('/api/savings/goals', { method: 'POST', body: JSON.stringify(data) }),
  transferSavings: data => request('/api/savings/transfer', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(data) }),
  mutate: (kind, data, idempotencyKey = crypto.randomUUID()) => request(`/api/wallet/${kind}`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(data) }),
};
export default request;