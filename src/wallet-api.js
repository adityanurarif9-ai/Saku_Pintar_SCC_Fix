import request from './api';
export const emptyWallet = { balance: 0, income: 0, expense: 0, goals: [], activities: [] };
export async function loadWallet() { return request('/api/wallet/summary'); }
export async function submitWallet(type, form) {
  const money = value => Number(String(value || '').replace(/[^0-9]/g, ''));
  return request(`/api/wallet/${type === 'income' ? 'income' : 'expense'}`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ amount: money(form.get('amount')), name: String(form.get('name') || '').trim(), category: String(form.get('category') || ''), date: form.get('date'), notes: String(form.get('notes') || '').trim() }) });
}
export function walletMessage(error) { return error?.message || 'Data belum berhasil disimpan atau dimuat. Periksa koneksi lalu coba lagi.'; }
