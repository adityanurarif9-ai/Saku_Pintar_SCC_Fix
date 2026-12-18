// Central API client. Every request runs with credentials (HttpOnly session cookie)
// and a bounded timeout so a stalled connection can never hang the UI forever.
const DEFAULT_TIMEOUT = 12000;

function friendlyMessage(status, body, fallback) {
  if (body?.message) return body.message;
  if (status === 400) return 'Permintaan tidak valid. Periksa data yang kamu masukkan.';
  if (status === 401) return 'Sesi berakhir. Silakan masuk kembali.';
  if (status === 403) return 'Kamu tidak punya akses untuk tindakan ini.';
  if (status === 404) return 'Data tidak ditemukan.';
  if (status === 409) return 'Data sudah ada atau konflik, coba lagi.';
  if (status === 429) return 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.';
  if (status === 500) return 'Terjadi kesalahan server. Coba lagi sebentar.';
  if (status === 502 || status === 503) return 'Layanan sedang tidak tersedia. Coba lagi sebentar.';
  return fallback || 'Permintaan gagal.';
}

const request = async (path, options = {}) => {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, options.timeout || DEFAULT_TIMEOUT);
  // Honour a caller-supplied AbortSignal (used by the runtime status hook so an
  // unmount can cancel an in-flight check) without losing our own timeout abort.
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    const isForm = options.body instanceof FormData;
    let response;
    try {
      response = await fetch(path, {
        ...options,
        credentials: 'include',
        cache: 'no-store',
        headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(options.headers || {}) },
        signal: controller.signal,
      });
    } catch (networkError) {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const error = new Error(timedOut
        ? 'Koneksi terlalu lambat. Periksa jaringanmu lalu coba lagi.'
        : offline ? 'Kamu sedang offline. Sambungkan ke internet lalu coba lagi.' : 'Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi.');
      error.code = timedOut ? 'TIMEOUT' : offline ? 'OFFLINE' : 'NETWORK_ERROR';
      error.network = true;
      throw error;
    }
    const body = await response.json().catch(() => ({}));
    // If response is not ok, always throw an error with friendly message
    // so callers can always distinguish "no session" from "service error"
    if (!response.ok) {
      const error = new Error(friendlyMessage(response.status, body, 'Permintaan gagal'));
      error.status = response.status;
      error.errors = body.errors;
      error.code = body.code;
      throw error;
    }
    // Even if body.success === false, throw so callers can distinguish
    if (body.success === false) {
      const error = new Error(friendlyMessage(response.status, body, 'Permintaan gagal'));
      error.status = response.status;
      error.errors = body.errors;
      error.code = body.code;
      throw error;
    }
    return body.data;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
};

export const api = {
  me: (signal) => request('/api/auth/me', signal ? { signal } : {}),
  login: (email, password) => request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  register: (email, password, name) => request('/api/auth/register', { method: 'POST', body: JSON.stringify({ email, password, name }) }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  wallet: () => request('/api/wallet/summary'),
  adminMembers: () => request('/api/admin/users'),
  runtimeStatus: (signal) => request('/api/runtime/status', signal ? { signal } : {}),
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
  deleteAccount: ({ password }) => request('/api/users/me', { method: 'DELETE', body: JSON.stringify({ password }) }),
};
export default request;
