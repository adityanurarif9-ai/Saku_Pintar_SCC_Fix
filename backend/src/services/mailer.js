import { Resend } from 'resend';
import { config } from '../config.js';
import { logger } from '../logger.js';

const resend = config.resend.apiKey ? new Resend(config.resend.apiKey) : null;
if (!resend) logger.warn({ module: 'mailer' }, 'RESEND_API_KEY kosong; pengiriman email dinonaktifkan.');

const BRAND = '#18181b';
const ACCENT = '#3b82f6';

function layout({ heading, body, cta }) {
  const button = cta
    ? `<div style="text-align:center;margin:32px 0"><a href="${cta.href}" style="background:${cta.color || ACCENT};color:#ffffff;padding:14px 28px;text-decoration:none;border-radius:8px;font-weight:600;display:inline-block">${cta.label}</a></div>`
    : '';
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px 12px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#4a5568">
<div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden">
<div style="background:${BRAND};color:#f9fafb;padding:24px;text-align:center"><h1 style="margin:0;font-size:22px;letter-spacing:.5px">Saku Pintar</h1></div>
<div style="padding:32px 28px">${heading}${body}${button}</div>
<div style="background:#f1f5f9;color:#64748b;font-size:12px;padding:16px;text-align:center">Saku Pintar &bull; Catatan Keuangan dan Uang Saku Pelajar</div>
</div></body></html>`;
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const greeting = name => `<p style="font-size:16px;line-height:1.6;margin:0 0 16px">Halo <strong style="color:${BRAND}">${escapeHtml(name)}</strong>,</p>`;
const note = text => `<p style="font-size:14px;line-height:1.6;color:#718096;margin:16px 0 0">${text}</p>`;
const safeText = value => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
const formatWib = date => date.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'long', timeStyle: 'short' }) + ' WIB';

async function deliver({ to, subject, html, text, kind }) {
  if (!resend) return { delivered: false, reason: 'resend_not_configured' };
  try {
    const { data, error } = await resend.emails.send({
      from: config.resend.emailFrom,
      to: [to],
      subject,
      html,
      text,
      ...(config.resend.emailReplyTo ? { replyTo: config.resend.emailReplyTo } : {}),
    });
    if (error) {
      logger.error({ kind, to, err: error.message }, 'Resend menolak pengiriman email');
      return { delivered: false, reason: error.name || 'provider_error', message: error.message };
    }
    logger.info({ kind, to, providerMessageId: data?.id }, 'Email terkirim melalui Resend');
    return { delivered: true, providerMessageId: data?.id };
  } catch (error) {
    logger.error({ kind, to, err: error.message }, 'Pengiriman email gagal (network)');
    return { delivered: false, reason: 'network_error', message: error.message };
  }
}

export async function sendVerificationEmail({ name, email, token }) {
  const expiresAt = new Date(Date.now() + config.resend.emailVerificationTtlHours * 3600 * 1000);
  const url = `${config.resend.appBaseUrl}/?verification=1&token=${encodeURIComponent(token)}`;
  const hours = config.resend.emailVerificationTtlHours;
  return deliver({
    kind: 'verification',
    to: email,
    subject: 'Verifikasi email Saku Pintar',
    html: layout({
      heading: greeting(name),
      body: `<p style="font-size:16px;line-height:1.6;margin:0 0 8px">Terima kasih telah mendaftar di Saku Pintar. Klik tombol di bawah untuk memverifikasi alamat emailmu.</p>${note(`Tautan berlaku sampai <strong>${formatWib(expiresAt)}</strong> (${hours} jam) dan hanya dapat dipakai sekali.`)}`,
      cta: { href: url, label: 'Verifikasi Email' },
    }),
    text: `Halo ${safeText(name)},\n\nTerima kasih telah mendaftar di Saku Pintar. Buka tautan berikut untuk memverifikasi emailmu:\n\n${url}\n\nTautan berlaku sampai ${formatWib(expiresAt)} (${hours} jam) dan hanya dapat dipakai sekali.`,
  });
}

export async function sendPasswordResetEmail({ name, email, token }) {
  const expiresAt = new Date(Date.now() + config.resend.passwordResetTtlMinutes * 60 * 1000);
  const url = `${config.resend.appBaseUrl}/?recovery=1&token=${encodeURIComponent(token)}`;
  const minutes = config.resend.passwordResetTtlMinutes;
  return deliver({
    kind: 'password_reset',
    to: email,
    subject: 'Reset password Saku Pintar',
    html: layout({
      heading: greeting(name),
      body: `<p style="font-size:16px;line-height:1.6;margin:0 0 8px">Kami menerima permintaan reset password. Klik tombol di bawah untuk membuat password baru.</p>${note(`Tautan berlaku ${minutes} menit dan hanya dapat dipakai sekali. Jika kamu tidak meminta ini, abaikan email ini.`)}`,
      cta: { href: url, label: 'Reset Password', color: '#ef4444' },
    }),
    text: `Halo ${safeText(name)},\n\nKami menerima permintaan reset password. Buka tautan berikut untuk membuat password baru:\n\n${url}\n\nTautan berlaku ${minutes} menit dan hanya dapat dipakai sekali.`,
  });
}

export async function sendEmailChangeEmail({ name, email, token }) {
  const expiresAt = new Date(Date.now() + config.resend.emailVerificationTtlHours * 3600 * 1000);
  const url = `${config.resend.appBaseUrl}/?email-change=1&token=${encodeURIComponent(token)}`;
  return deliver({
    kind: 'email_change',
    to: email,
    subject: 'Konfirmasi alamat email baru Saku Pintar',
    html: layout({
      heading: greeting(name),
      body: `<p style="font-size:16px;line-height:1.6;margin:0 0 8px">Kami menerima permintaan mengganti alamat email akun Saku Pintar kamu ke alamat ini. Klik tombol di bawah untuk mengonfirmasi.</p>${note(`Tautan berlaku sampai <strong>${formatWib(expiresAt)}</strong> dan hanya dapat dipakai sekali. Jika kamu tidak meminta ini, abaikan email ini.`)}`,
      cta: { href: url, label: 'Konfirmasi Email Baru' },
    }),
    text: `Halo ${safeText(name)},\n\nKami menerima permintaan mengganti alamat email akun Saku Pintar kamu ke alamat ini. Buka tautan berikut untuk mengonfirmasi:\n\n${url}\n\nTautan berlaku sampai ${formatWib(expiresAt)} dan hanya dapat dipakai sekali.`,
  });
}

export async function sendPasswordChangedEmail({ name, email }) {
  return deliver({
    kind: 'password_changed',
    to: email,
    subject: 'Password Saku Pintar berhasil diubah',
    html: layout({
      heading: greeting(name),
      body: `<p style="font-size:16px;line-height:1.6;margin:0 0 8px">Password akun Saku Pintar kamu baru saja berhasil diubah.</p>${note('Jika kamu tidak merasa melakukan ini, segera reset password dan hubungi dukungan.')}`,
    }),
    text: `Halo ${safeText(name)},\n\nPassword akun Saku Pintar kamu baru saja berhasil diubah.\n\nJika kamu tidak merasa melakukan ini, segera reset password.`,
  });
}

export async function sendWelcomeEmail({ name, email }) {
  return deliver({
    kind: 'welcome',
    to: email,
    subject: 'Selamat datang di Saku Pintar',
    html: layout({
      heading: greeting(name),
      body: `<p style="font-size:16px;line-height:1.6;margin:0 0 8px">Akunmu siap. Mulai kelola uang saku, catat pengeluaran, dan kejar target tabunganmu.</p>${note('Sudah terdaftar? Selesaikan verifikasi email lalu masuk ke aplikasi.')}`,
      cta: { href: `${config.resend.appBaseUrl}/`, label: 'Buka Saku Pintar' },
    }),
    text: `Halo ${safeText(name)},\n\nAkunmu siap. Buka Saku Pintar: ${config.resend.appBaseUrl}/`,
  });
}
