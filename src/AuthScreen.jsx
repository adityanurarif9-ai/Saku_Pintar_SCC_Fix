import React, { useEffect, useState } from 'react';
import { api } from './api';
import { authMessage } from './auth-errors';
import { confirmationError } from './auth-urls';
import InstallApp from './InstallApp';
import { BusyLabel } from './Loading';
import { rateLimited, readEmailPause, startEmailPause } from './auth-errors';

export default function AuthScreen({ recovery = false, resetToken = '', onRecovered, adminAccess = false, onBackToMaintenance, deletedNotice = false }) {
  const [mode, setMode] = useState(recovery ? 'reset' : 'login');
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState(() => typeof window === 'undefined' ? '' : confirmationError(window.location.href));
  const [message, setMessage] = useState(deletedNotice ? 'Akun kamu berhasil dihapus. Terima kasih telah menggunakan Saku Pintar.' : '');
  const [email, setEmail] = useState('');
  const [resending, setResending] = useState(false);
  const [resendUntil, setResendUntil] = useState(readEmailPause);
  const [remaining, setRemaining] = useState(() => Math.max(0, Math.ceil((readEmailPause() - Date.now()) / 1000)));
  const emailAction = mode === 'signup' || mode === 'forgot';
  function pauseEmail() { setResendUntil(startEmailPause()); setRemaining(60); }
  function showAuthError(problem) { setError(authMessage(problem)); if (rateLimited(problem)) pauseEmail(); }
  useEffect(() => {
    if (!resendUntil) return;
    const tick = () => setRemaining(Math.max(0, Math.ceil((resendUntil - Date.now()) / 1000)));
    tick(); const timer = setInterval(tick, 1000); return () => clearInterval(timer);
  }, [resendUntil]);
  async function resendConfirmation() {
    if (busy || resending || remaining || !api) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError('Isi alamat email akunmu terlebih dahulu.'); return; }
    setResending(true); setError(''); setMessage('');
    try {
      await api.resendVerification(email.trim());
      setMessage('Jika akun masih perlu diverifikasi, email baru akan dikirim. Gunakan tautan terbaru dan periksa folder spam.');
      pauseEmail();
    } catch { setError('Email belum berhasil dikirim. Periksa koneksi dan coba lagi.'); }
    finally { setResending(false); }
  }
  useEffect(() => {
    const labels = { login: 'Masuk', signup: 'Daftar', forgot: 'Lupa Password', reset: 'Password Baru' };
    document.title = mode === 'login' ? 'SakuPintar — Catatan Keuangan dan Uang Saku Pelajar' : `${labels[mode]} — SakuPintar`;
  }, [mode]);
  const titles = { login: 'Selamat datang kembali!', signup: 'Mulai langkah pintarmu.', forgot: 'Lupa password?', reset: 'Buat password baru.' };
  const captions = { login: 'Masuk untuk mengatur uang saku dan melanjutkan target tabunganmu.', signup: 'Buat akun dan mulai kelola keuanganmu sendiri.', forgot: 'Kami akan mengirim tautan pemulihan ke emailmu.', reset: 'Pilih password yang kuat untuk menjaga akunmu.' };
  function change(next) { setMode(next); setError(''); setMessage(''); setVisible(false); }
  async function submit(event) {
    event.preventDefault();
    if (busy || resending || !api || (emailAction && remaining > 0)) return;
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') || '').trim();
    const password = String(form.get('password') || '');
    if (mode === 'signup' && !String(form.get('name') || '').trim()) return setError('Isi nama lengkapmu.');
    if ((mode === 'signup' || mode === 'reset') && password !== form.get('confirm')) return setError('Konfirmasi password belum sama.');
    setBusy(true); setError(''); setMessage('');
    try {
      const redirect = typeof window !== 'undefined' ? window.location.origin : '';
      let result;
      if (mode === 'login') result = await api.login(email, password);
      if (mode === 'signup') {
        result = await api.register(email, password, String(form.get('name')).trim());
        if (result) {
          const sent = result.emailDelivery === 'sent';
          setMessage(sent
            ? 'Akun berhasil dibuat. Tautan verifikasi sudah dikirim ke emailmu. Buka tautan itu sebelum masuk, dan periksa folder spam.'
            : 'Akun berhasil dibuat. Email verifikasi sedang diproses otomatis; jika belum masuk, gunakan tombol kirim ulang di bawah setelah jeda.');
          pauseEmail();
        }
      }
      if (mode === 'forgot') {
        result = await api.forgotPassword(email);
        if (result) { setMessage('Jika email terdaftar, tautan pemulihan akan dikirim. Periksa kotak masuk dan spam.'); pauseEmail(); }
      }
      if (mode === 'reset') {
        result = await api.resetPassword(password, resetToken || new URLSearchParams(window.location.search).get('token'));
        if (result) { setMessage('Password berhasil diubah.'); onRecovered?.(); }
      }
      if (!result) showAuthError(new Error('Permintaan gagal.'));
    } catch (error) { setError(error.message || authMessage(error) || 'Tidak dapat terhubung. Periksa koneksi internetmu.'); }
    finally { setBusy(false); }
  }
  return <div className="app-shell auth-shell"><main className="auth-main">
    {adminAccess && <div className="maintenance-admin-entry"><p>Maintenance sedang aktif. Masuk dengan akun admin untuk mengelola pembaruan.</p><button onClick={onBackToMaintenance}>← Kembali ke halaman maintenance</button></div>}
    <div className="auth-brand"><img src="/saku-pintar-logo.png" alt="Saku Pintar" /><span>SAKUPINTAR</span></div>
    <div className="auth-intro"><span className="auth-eyebrow">UANG SAKU TERATUR, MIMPI MAKIN DEKAT</span><h1>{titles[mode]}</h1><p>{captions[mode]}</p></div>
    <section className="auth-card">
      {!recovery && !adminAccess && <div className="auth-tabs" aria-label="Pilihan akun"><button type="button" aria-pressed={mode === 'login'} className={mode === 'login' ? 'selected' : ''} disabled={busy || resending} onClick={() => change('login')}>Masuk</button><button type="button" aria-pressed={mode === 'signup'} className={mode === 'signup' ? 'selected' : ''} disabled={busy || resending} onClick={() => change('signup')}>Daftar</button></div>}
      <form key={mode} onSubmit={submit} aria-busy={busy}>
        {mode === 'signup' && <label>Nama lengkap<input name="name" placeholder="Nama kamu" maxLength={60} autoComplete="name" required /></label>}
        {mode !== 'reset' && <label>Email<input name="email" type="email" placeholder="nama@email.com" autoComplete="email" maxLength={254} required value={email} onChange={event => setEmail(event.target.value)} /></label>}
        {mode !== 'forgot' && <>
          <label>Password<div className="password-field"><input aria-label="Password" name="password" type={visible ? 'text' : 'password'} placeholder={mode === 'login' ? 'Masukkan password' : 'Minimal 8 karakter'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'login' ? 1 : 8} maxLength={128} required /><button type="button" aria-label={visible ? 'Sembunyikan password' : 'Tampilkan password'} onClick={() => setVisible(!visible)}>{visible ? 'Sembunyi' : 'Lihat'}</button></div></label>
          {(mode === 'signup' || mode === 'reset') && <label>Konfirmasi password<input name="confirm" type={visible ? 'text' : 'password'} autoComplete="new-password" placeholder="Ulangi password" minLength={8} maxLength={128} required /></label>}
        </>}
        {mode === 'login' && <button className="forgot-link" type="button" disabled={busy} onClick={() => change('forgot')}>Lupa password?</button>}
        {error && <p role="alert" className="auth-error">{error}</p>}
        {message && <p role="status" className="auth-message">{message}</p>}
        <button className="full-button auth-submit" type="submit" disabled={busy || resending || !api || (emailAction && remaining > 0)}>{busy ? <BusyLabel>Memproses…</BusyLabel> : emailAction && remaining > 0 ? `Pengiriman dijeda ${remaining} detik` : mode === 'login' ? 'Masuk ke SakuPintar' : mode === 'signup' ? 'Buat Akun' : mode === 'forgot' ? 'Kirim Tautan Pemulihan' : 'Simpan Password Baru'}</button>
        {emailAction && remaining > 0 && <p className="auth-footnote">Jeda ini mencegah pengiriman berulang. Batas layanan email dapat berlangsung lebih lama.</p>}
        {mode === 'signup' && (message || error) && <button className="forgot-link" type="button" disabled={busy || resending} onClick={() => change('login')}>Sudah punya akun? Masuk di sini</button>}
        {['login', 'signup'].includes(mode) && <div className="resend-confirmation"><p>Belum menerima email atau tautan verifikasi bermasalah?</p><button type="button" disabled={busy || resending || remaining > 0 || !api} onClick={resendConfirmation}>{resending ? 'Mengirim email…' : remaining ? `Kirim ulang dalam ${remaining} detik` : 'Kirim ulang email verifikasi'}</button></div>}
        {mode === 'forgot' && <button type="button" className="cancel-button" disabled={busy} onClick={() => change('login')}>Kembali ke Masuk</button>}
      </form>
      <p className="auth-footnote">Catatan keuanganmu tersimpan di akunmu.</p>
    </section>
    <InstallApp compact />
    <p className="auth-tagline"><a href="/tentang.html">Kenali fitur SakuPintar</a></p>
    <p className="auth-tagline">Sedikit demi sedikit, jadi berarti.</p>
  </main></div>;
}