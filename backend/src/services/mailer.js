import { Resend } from 'resend';
import { config, validResendKey } from '../config.js';
import { logger } from '../logger.js';

const resend = validResendKey(config.resend.apiKey) ? new Resend(config.resend.apiKey) : null;
if (!resend) logger.warn({ module: 'mailer' }, 'RESEND_API_KEY kosong/tidak valid; pengiriman email dinonaktifkan.');

/**
 * A placeholder or absent key means the provider is not wired up yet. Delivery is
 * reported as `skipped` instead of pretending an email was sent.
 *
 * When NODE_ENV=test we deliberately report the provider as unavailable so the
 * integration suite never fires real Resend calls: the outbox row (which carries
 * the token) is still written, so the tests can read the exact link a user would
 * receive without sending a real message.
 */
export function isProviderConfigured() {
  if (config.nodeEnv === 'test') return false;
  return Boolean(resend) && validResendKey(config.resend.apiKey);
}

export function providerConfigStatus() {
  return {
    configured: isProviderConfigured(),
    keyValid: validResendKey(config.resend.apiKey),
    senderDomain: config.resend.senderDomain,
    senderDomainExpected: config.resend.senderDomainExpected,
    senderDomainValid: config.resend.senderDomain === config.resend.senderDomainExpected,
    appBaseUrl: config.resend.appBaseUrl,
  };
}

// ---------------------------------------------------------------------------
// Brand tokens for transactional email. Light-neutral background, clear type,
// blue accent, white content card, consistent spacing. Gmail-safe inline styles.
// ---------------------------------------------------------------------------
const BRAND = {
  name: 'Saku Pintar',
  tagline: 'Catatan Keuangan dan Uang Saku Pelajar',
  ink: '#0f172a',
  inkSoft: '#475569',
  inkFaint: '#64748b',
  accent: '#2860f5',
  accentSoft: '#eaf1ff',
  accentStrong: '#1e40c8',
  success: '#168d65',
  successSoft: '#e6f7ef',
  danger: '#dc2626',
  dangerSoft: '#fef2f2',
  page: '#f1f5f9',
  card: '#ffffff',
  border: '#e2e8f0',
  borderSoft: '#edf1f7',
};

// The logo is served from the canonical public app URL. Gmail fetches the image
// over HTTPS, so the base must be the production APP_BASE_URL (never localhost).
const logoBase = (() => {
  const raw = config.resend.appBaseUrl || '';
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.origin;
  } catch { /* fall through */ }
  return 'https://www.flexboxstudio.site';
})();
const LOGO_URL = `${logoBase}/saku-pintar-logo.png`;

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const safeText = value => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
const formatWib = date => date.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'long', timeStyle: 'short' }) + ' WIB';

/**
 * Shared responsive transactional email shell.
 * @param {object} opts
 * @param {string} opts.preheader  Inbox preview text (hidden in body).
 * @param {string} opts.heading    Main heading line.
 * @param {string} opts.bodyHtml   Main body HTML (already escaped by caller).
 * @param {object} [opts.cta]      { href, label, color } primary button.
 * @param {string} [opts.securityHtml] Security note block.
 * @param {string} [opts.footerNote] Extra small footer text.
 */
function layout({ preheader = '', heading, bodyHtml, cta, securityHtml = '', footerNote = '' }) {
  const button = cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:28px auto 4px"><tr><td align="center" bgcolor="${cta.color || BRAND.accent}" style="border-radius:10px"><a href="${cta.href}" style="display:inline-block;padding:14px 30px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;letter-spacing:.2px">${escapeHtml(cta.label)}</a></td></tr></table>`
    : '';
  const security = securityHtml
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:22px"><tr><td style="background:${BRAND.accentSoft};border:1px solid #d6e4ff;border-radius:10px;padding:14px 16px;font-size:13px;line-height:1.6;color:${BRAND.inkSoft}">${securityHtml}</td></tr></table>`
    : '';
  const footerExtra = footerNote
    ? `<p style="margin:10px 0 0;font-size:12px;line-height:1.6;color:${BRAND.inkFaint}">${footerNote}</p>`
    : '';

  return `<!doctype html>
<html lang="id" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.page};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${BRAND.ink};-webkit-font-smoothing:antialiased">
<span style="display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;max-height:0;max-width:0;overflow:hidden">${escapeHtml(preheader)}</span>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:${BRAND.page}">
  <tr>
    <td align="center" style="padding:28px 12px">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:560px;background:${BRAND.card};border:1px solid ${BRAND.border};border-radius:16px;overflow:hidden">
        <!-- Header -->
        <tr>
          <td style="padding:22px 28px;border-bottom:1px solid ${BRAND.borderSoft}">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
              <tr>
                <td width="40" valign="middle"><img src="${LOGO_URL}" width="36" height="36" alt="Saku Pintar" style="display:block;border-radius:9px;border:0;outline:none;text-decoration:none"></td>
                <td valign="middle" style="padding-left:12px">
                  <div style="font-size:16px;font-weight:700;color:${BRAND.ink};letter-spacing:.2px">Saku Pintar</div>
                  <div style="font-size:11px;color:${BRAND.inkFaint};margin-top:1px">${BRAND.tagline}</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <!-- Body -->
        <tr>
          <td style="padding:30px 28px 26px">
            <h1 style="margin:0 0 14px;font-size:20px;line-height:1.35;color:${BRAND.ink};font-weight:700">${heading}</h1>
            ${bodyHtml}
            ${button}
            ${security}
          </td>
        </tr>
        <!-- Footer -->
        <tr>
          <td style="padding:18px 28px 24px;border-top:1px solid ${BRAND.borderSoft};background:#fafbfc">
            <p style="margin:0;font-size:12px;line-height:1.6;color:${BRAND.inkFaint}">Email ini dikirim otomatis oleh Saku Pintar. Jangan membalas email ini.</p>
            ${footerExtra}
            <p style="margin:10px 0 0;font-size:11px;line-height:1.6;color:#94a3b8">Saku Pintar &bull; ${BRAND.tagline}</p>
          </td>
        </tr>
      </table>
      <p style="margin:16px 0 0;font-size:11px;color:#94a3b8">Butuh bantuan? Hubungi pengelola aplikasi melalui kanal resmi Saku Pintar.</p>
    </td>
  </tr>
</table>
</body>
</html>`;
}

const greeting = name => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${BRAND.ink}">Halo <strong>${escapeHtml(safeText(name) || 'Sahabat Saku Pintar')}</strong>,</p>`;
const paragraph = text => `<p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:${BRAND.inkSoft}">${text}</p>`;
const smallNote = text => `<p style="margin:14px 0 0;font-size:13px;line-height:1.6;color:${BRAND.inkFaint}">${text}</p>`;

// --- Pure message builders. Rendering is separated from sending so a message can
// be queued in the outbox and delivered later without holding a database lock. ---

export function buildVerificationEmail({ name, email, token }) {
  const expiresAt = new Date(Date.now() + config.resend.emailVerificationTtlHours * 3600 * 1000);
  const url = `${config.resend.appBaseUrl}/?verification=1&token=${encodeURIComponent(token)}`;
  const hours = config.resend.emailVerificationTtlHours;
  return {
    kind: 'verify_email',
    to: email,
    subject: 'Verifikasi email akun Saku Pintar kamu',
    html: layout({
      preheader: 'Konfirmasi alamat emailmu untuk mulai memakai Saku Pintar.',
      heading: 'Verifikasi alamat emailmu',
      bodyHtml: greeting(name)
        + paragraph('Terima kasih telah mendaftar di <strong>Saku Pintar</strong>. Satu langkah lagi: konfirmasi alamat email ini dengan menekan tombol di bawah.')
        + smallNote(`Tautan berlaku sampai <strong>${formatWib(expiresAt)}</strong> (${hours} jam) dan hanya dapat dipakai sekali.`),
      cta: { href: url, label: 'Verifikasi Email' },
      securityHtml: 'Jika kamu tidak membuat akun Saku Pintar, abaikan email ini. Tidak ada data yang dibuat tanpa konfirmasi email.',
      footerNote: `Kalau tombol tidak berfungsi, salin tautan ini ke browser: <span style="word-break:break-all;color:${BRAND.inkFaint}">${escapeHtml(url)}</span>`,
    }),
    text: `Halo ${safeText(name)},\n\nTerima kasih telah mendaftar di Saku Pintar. Buka tautan berikut untuk memverifikasi emailmu:\n\n${url}\n\nTautan berlaku sampai ${formatWib(expiresAt)} (${hours} jam) dan hanya dapat dipakai sekali.\n\nJika kamu tidak membuat akun, abaikan email ini.`,
  };
}

export function buildPasswordResetEmail({ name, email, token }) {
  const expiresAt = new Date(Date.now() + config.resend.passwordResetTtlMinutes * 60 * 1000);
  const url = `${config.resend.appBaseUrl}/?recovery=1&token=${encodeURIComponent(token)}`;
  const minutes = config.resend.passwordResetTtlMinutes;
  return {
    kind: 'reset_password',
    to: email,
    subject: 'Reset password akun Saku Pintar',
    html: layout({
      preheader: 'Atur ulang password akun Saku Pintar kamu.',
      heading: 'Atur ulang password',
      bodyHtml: greeting(name)
        + paragraph('Kami menerima permintaan untuk mengatur ulang password akun <strong>Saku Pintar</strong> kamu. Tekan tombol di bawah untuk membuat password baru.')
        + smallNote(`Tautan berlaku <strong>${minutes} menit</strong> dan hanya dapat dipakai sekali.`),
      cta: { href: url, label: 'Buat Password Baru', color: BRAND.accent },
      securityHtml: 'Jika kamu tidak meminta reset password, abaikan email ini. Password kamu tidak akan berubah sampai tautan ini dipakai.',
      footerNote: `Kalau tombol tidak berfungsi, salin tautan ini ke browser: <span style="word-break:break-all;color:${BRAND.inkFaint}">${escapeHtml(url)}</span>`,
    }),
    text: `Halo ${safeText(name)},\n\nKami menerima permintaan reset password. Buka tautan berikut untuk membuat password baru:\n\n${url}\n\nTautan berlaku ${minutes} menit dan hanya dapat dipakai sekali. Jika kamu tidak meminta ini, abaikan email ini.`,
  };
}

export function buildEmailChangeEmail({ name, email, token }) {
  const expiresAt = new Date(Date.now() + config.resend.emailVerificationTtlHours * 3600 * 1000);
  const url = `${config.resend.appBaseUrl}/?email-change=1&token=${encodeURIComponent(token)}`;
  return {
    kind: 'change_email',
    to: email,
    subject: 'Konfirmasi alamat email baru Saku Pintar',
    html: layout({
      preheader: 'Konfirmasi perubahan alamat email akun Saku Pintar kamu.',
      heading: 'Konfirmasi alamat email baru',
      bodyHtml: greeting(name)
        + paragraph(`Kami menerima permintaan untuk mengganti alamat email akun <strong>Saku Pintar</strong> kamu ke alamat ini. Tekan tombol di bawah untuk mengonfirmasi.`)
        + smallNote(`Tautan berlaku sampai <strong>${formatWib(expiresAt)}</strong> dan hanya dapat dipakai sekali.`),
      cta: { href: url, label: 'Konfirmasi Email Baru' },
      securityHtml: 'Jika kamu tidak meminta perubahan ini, abaikan email ini dan segera amankan akunmu dengan mengganti password.',
      footerNote: `Kalau tombol tidak berfungsi, salin tautan ini ke browser: <span style="word-break:break-all;color:${BRAND.inkFaint}">${escapeHtml(url)}</span>`,
    }),
    text: `Halo ${safeText(name)},\n\nKami menerima permintaan mengganti alamat email akun Saku Pintar kamu ke alamat ini. Buka tautan berikut untuk mengonfirmasi:\n\n${url}\n\nTautan berlaku sampai ${formatWib(expiresAt)} dan hanya dapat dipakai sekali. Jika kamu tidak meminta ini, abaikan email ini.`,
  };
}

export function buildPasswordChangedEmail({ name, email }) {
  return {
    kind: 'password_changed',
    to: email,
    subject: 'Password akun Saku Pintar berhasil diubah',
    html: layout({
      preheader: 'Password akun Saku Pintar kamu baru saja diubah.',
      heading: 'Password berhasil diubah',
      bodyHtml: greeting(name)
        + paragraph('Password akun <strong>Saku Pintar</strong> kamu baru saja berhasil diubah.')
        + smallNote('Semua perangkat lain yang masih masuk ke akunmu telah dikeluarkan untuk keamanan.'),
      securityHtml: 'Jika kamu tidak merasa melakukan ini, segera reset password dan hubungi pengelola aplikasi. Perubahan ini tidak dapat dibatalkan.',
      footerNote: `Dilakukan pada ${formatWib(new Date())}.`,
    }),
    text: `Halo ${safeText(name)},\n\nPassword akun Saku Pintar kamu baru saja berhasil diubah.\n\nJika kamu tidak merasa melakukan ini, segera reset password dan hubungi pengelola aplikasi.`,
  };
}

export function buildWelcomeEmail({ name, email }) {
  return {
    kind: 'welcome',
    to: email,
    subject: 'Selamat datang di Saku Pintar',
    html: layout({
      preheader: 'Akun Saku Pintar kamu sudah siap. Mulai atur uang sakumu.',
      heading: 'Selamat datang di Saku Pintar',
      bodyHtml: greeting(name)
        + paragraph('Akunmu siap digunakan. Mulai kelola uang saku, catat pengeluaran, atur anggaran bulanan, dan kejar target tabunganmu — semuanya di satu tempat.')
        + paragraph('Selesaikan verifikasi email terlebih dahulu, lalu masuk ke aplikasi untuk mulai mencatat keuanganmu.'),
      cta: { href: `${config.resend.appBaseUrl}/`, label: 'Buka Saku Pintar' },
      securityHtml: 'Demi keamanan, jangan pernah membagikan password atau tautan verifikasi milikmu ke siapa pun.',
      footerNote: 'Selamat bergabung!',
    }),
    text: `Halo ${safeText(name)},\n\nAkunmu siap. Selesaikan verifikasi email lalu masuk ke Saku Pintar: ${config.resend.appBaseUrl}/\n\nDemi keamanan, jangan pernah membagikan password atau tautan verifikasi milikmu.`,
  };
}

function timeoutError(label) {
  const error = new Error(`${label} melewati batas waktu ${config.resend.timeoutMs} ms`);
  error.code = 'timeout';
  return error;
}

async function withTimeout(work, label) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(timeoutError(label)), config.resend.timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

/**
 * Send one prepared message through Resend.
 * Returns a structured result: { delivered, reason?, providerMessageId?, message? }.
 * Never throws for provider or network problems so a caller can queue a retry.
 * The API key and the raw token are never logged.
 */
export async function deliver(message, { idempotencyKey } = {}) {
  if (!isProviderConfigured()) return { delivered: false, reason: 'resend_not_configured', providerErrorCode: 'resend_not_configured' };
  const controller = new AbortController();
  const abort = setTimeout(() => controller.abort(), config.resend.timeoutMs);
  try {
    const { data, error } = await withTimeout(resend.emails.send({
      from: config.resend.emailFrom,
      to: [message.to],
      subject: message.subject,
      html: message.html,
      text: message.text,
      ...(config.resend.emailReplyTo ? { replyTo: config.resend.emailReplyTo } : {}),
    }, { ...(idempotencyKey ? { idempotencyKey } : {}), signal: controller.signal }), 'resend');
    if (error || !data?.id) {
      const providerErrorCode = error?.name || error?.code || 'provider_error';
      logger.error({ kind: message.kind, to: message.to, statusCode: error?.statusCode ?? null, providerErrorCode }, 'Resend menolak pengiriman email');
      return { delivered: false, reason: providerErrorCode, providerErrorCode, statusCode: error?.statusCode ?? null, message: error?.message || 'Provider tidak mengembalikan message ID' };
    }
    logger.info({ kind: message.kind, to: message.to, providerMessageId: data.id }, 'Email diterima Resend');
    return { delivered: true, providerMessageId: data.id };
  } catch (error) {
    const reason = error.code === 'timeout' || error.name === 'AbortError' ? 'timeout' : 'network_error';
    logger.error({ kind: message.kind, to: message.to, providerErrorCode: reason, err: error.message }, 'Pengiriman email gagal (network/timeout)');
    return { delivered: false, reason, providerErrorCode: reason, message: error.message };
  } finally { clearTimeout(abort); }
}

// Backwards-compatible one-shot senders (render + deliver). The auth routes use the
// outbox, but these stay exported for direct calls and tests.
export const sendVerificationEmail = ({ name, email, token }) => deliver(buildVerificationEmail({ name, email, token }));
export const sendPasswordResetEmail = ({ name, email, token }) => deliver(buildPasswordResetEmail({ name, email, token }));
export const sendEmailChangeEmail = ({ name, email, token }) => deliver(buildEmailChangeEmail({ name, email, token }));
export const sendPasswordChangedEmail = ({ name, email }) => deliver(buildPasswordChangedEmail({ name, email }));
export const sendWelcomeEmail = ({ name, email }) => deliver(buildWelcomeEmail({ name, email }));
