import request from './api';
export const emptyWallet = { balance: 0, income: 0, expense: 0, goals: [], activities: [] };
const money = value => Number(String(value || '').replace(/[^0-9]/g, ''));
export async function loadWallet() { return request('/api/wallet/summary'); }
export async function submitWallet(type, form) {
  const notes = String(form.get('notes') || '').trim();
  const date = form.get('date') || undefined;
  if (type === 'goal') {
    return request('/api/savings/goals', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ name: String(form.get('name') || '').trim(), target: money(form.get('amount')), initialAmount: money(form.get('initialAmount')), notes, date }) });
  }
  if (type === 'transfer') {
    return request('/api/savings/transfer', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ goalId: form.get('goal'), amount: money(form.get('amount')), date, notes }) });
  }
  return request(`/api/wallet/${type === 'income' ? 'income' : 'expense'}`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ amount: money(form.get('amount')), name: String(form.get('name') || '').trim(), category: String(form.get('category') || ''), date, notes }) });
}
export function walletMessage(error) { return error?.message || 'Data belum berhasil disimpan atau dimuat. Periksa koneksi lalu coba lagi.'; }