import request from './api';
import { avatarStyles, ownedAvatar, validProfileName } from './account-utils';
export const AVATAR_BUCKET = 'avatars';
export function accountMessage(error) { return error?.message || 'Permintaan akun gagal.'; }
function fail(message) { const error = new Error(message); error.accountMessage = true; throw error; }
export async function avatarUrl(path, userId) { return ownedAvatar(path, userId) ? `/api/users/me/avatar?t=${Date.now()}` : ''; }
export async function saveProfile({ name, style, photo, removePhoto }) {
  if (!validProfileName(name)) fail('Nama harus 1 sampai 60 karakter.');
  if (!avatarStyles.includes(style)) fail('Pilih avatar yang tersedia.');
  if (photo) {
    const form = new FormData(); form.append('name', name.trim()); form.append('style', style); form.append('photo', photo);
    return request('/api/users/me/avatar', { method: 'POST', body: form });
  }
  return request('/api/users/me', { method: 'PUT', body: JSON.stringify({ name: name.trim(), style, removePhoto }) });
}
export async function changePassword({ current, password }) { return request('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ current, new: password }) }); }
export async function changeEmail({ email, password }) { return request('/api/auth/change-email', { method: 'POST', body: JSON.stringify({ email, password }) }); }
export async function sendResetEmail(email) { return request('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }); }
export async function deleteAccount({ password }) { return request('/api/users/me', { method: 'DELETE', body: JSON.stringify({ password }) }); }
