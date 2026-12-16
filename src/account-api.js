import request from './api';
import { avatarStyles, ownedAvatar, validProfileName } from './account-utils';
export const AVATAR_BUCKET = 'avatars';
export function accountMessage(error) { return error?.message || 'Permintaan akun gagal.'; }
function fail(message) { const error = new Error(message); error.accountMessage = true; throw error; }
export async function avatarUrl(path, userId) { return ownedAvatar(path, userId) ? `/api/users/me/avatar?t=${Date.now()}` : ''; }
export async function saveProfile({ name, style, photo, removePhoto }) {
  if (!validProfileName(name)) fail('Nama harus 1 sampai 60 karakter.');
  if (!avatarStyles.includes(style)) fail('Pilih avatar yang tersedia.');
  const form = new FormData(); form.append('name', name.trim()); form.append('style', style); if (removePhoto) form.append('removePhoto', 'true'); if (photo) form.append('photo', photo);
  return request('/api/users/me', { method: 'PUT', body: form, headers: {} });
}
export async function changePassword({ current, password }) { return request('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ current, password }) }); }
export async function changeEmail({ email, password }) { return request('/api/users/me', { method: 'PUT', body: JSON.stringify({ email, password }) }); }
export async function sendPasswordCode() { return true; }
export async function sendResetEmail(email) { return request('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }); }
