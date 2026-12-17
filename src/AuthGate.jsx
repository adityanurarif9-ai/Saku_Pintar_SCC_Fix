import React, { useEffect, useRef, useState } from 'react';
import AuthScreen from './AuthScreen';
import { api } from './api';
import LoadingScreen from './Loading';
import { avatarUrl as loadAvatarUrl } from './account-api';
import MaintenanceScreen from './Maintenance';
import { requiresMaintenance } from './runtime-utils';

export default function AuthGate({ children, runtime }) {
  const [session, setSession] = useState(null);
  const [checking, setChecking] = useState(true);
  const [profile, setProfile] = useState(null);
  const [problem, setProblem] = useState('');
  const [recovery, setRecovery] = useState(() => new URLSearchParams(window.location.search).has('recovery'));
  const [verification, setVerification] = useState(() => new URLSearchParams(window.location.search).has('verification'));
  const [verificationState, setVerificationState] = useState('loading');
  const [verificationMessage, setVerificationMessage] = useState('Memverifikasi email…');
  const [recoveryToken, setRecoveryToken] = useState(() => new URLSearchParams(window.location.search).get('token') || '');
  const [emailChange, setEmailChange] = useState(() => new URLSearchParams(window.location.search).has('email-change'));
  const [emailChangeState, setEmailChangeState] = useState('loading');
  const [emailChangeMessage, setEmailChangeMessage] = useState('Mengonfirmasi alamat email baru…');
  const [attempt, setAttempt] = useState(0);
  const [avatarUrl, setAvatarUrl] = useState('');
  const [adminEntry, setAdminEntry] = useState(false);
  const [deletedNotice, setDeletedNotice] = useState(false);
  const sessionSeq = useRef(0);

  // --- Session bootstrap: fetch the authenticated user once on mount. -----------------
  // A 401 simply means "no active session" (show login). Any other error (network,
  // 5xx, timeout) shows a retry screen instead of stranding the user on a spinner.
  useEffect(() => {
    let active = true;
    const seq = ++sessionSeq.current;
    setChecking(true);
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    if (token) {
      params.delete('token');
      const query = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    }
    if (verification && token) {
      api.verifyEmail(token).then(() => { if (active) { setVerificationState('success'); setVerificationMessage('Email berhasil diverifikasi. Silakan masuk.'); } }).catch(error => { if (active) { setVerificationState('error'); setVerificationMessage(error.message || 'Tautan verifikasi tidak valid atau sudah kedaluwarsa.'); } });
    } else if (verification) {
      setVerificationState('error'); setVerificationMessage('Token verifikasi tidak ditemukan.');
    }
    if (emailChange && token) {
      api.confirmEmailChange(token).then(() => { if (active) { setEmailChangeState('success'); setEmailChangeMessage('Email berhasil diperbarui. Silakan masuk kembali.'); } }).catch(error => { if (active) { setEmailChangeState('error'); setEmailChangeMessage(error.message || 'Tautan konfirmasi tidak valid atau sudah kedaluwarsa.'); } });
    } else if (emailChange) {
      setEmailChangeState('error'); setEmailChangeMessage('Token konfirmasi tidak ditemukan.');
    }
    api.me().then(user => {
      if (!active || seq !== sessionSeq.current) return;
      setSession({ user });
      setProblem('');
    }).catch(error => {
      if (!active || seq !== sessionSeq.current) return;
      // 401 = not logged in -> no session, show login (not an error).
      if (error?.status === 401) { setSession(null); setProblem(''); return; }
      // Any other error (timeout, network, 5xx) = cannot confirm session -> recovery screen.
      setSession(null);
      setProblem(error?.message || 'Tidak dapat terhubung ke server. Periksa koneksimu lalu coba lagi.');
    }).finally(() => { if (active && seq === sessionSeq.current) setChecking(false); });
    return () => { active = false; };
  }, [verification, emailChange, attempt]);

  // --- Profile hydration: derive profile from the session user once it is available. --
  useEffect(() => {
    setProfile(current => current?.id === session?.user.id ? current : null);
    if (!session) return;
    let active = true;
    Promise.resolve({ ...session.user, display_name: session.user.display_name || '' })
      .then(data => {
        if (!active) return;
        if (data && ['admin', 'user'].includes(data.role)) { setProfile(data); setProblem(''); }
        else setProblem('Profil belum dapat dimuat.');
      })
      .catch(() => { if (active) setProblem('Profil gagal dimuat.'); });
    return () => { active = false; };
  }, [session?.user.id]);

  // --- Avatar URL refresh (signed route, periodically refreshed). ---------------------
  useEffect(() => {
    let active = true;
    setAvatarUrl('');
    const path = profile?.avatar_path, id = profile?.id;
    if (!path || !id) return;
    const refresh = () => loadAvatarUrl(path, id).then(url => { if (active) setAvatarUrl(url); }).catch(() => {});
    refresh();
    const timer = setInterval(refresh, 50 * 60 * 1000);
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [profile?.id, profile?.avatar_path]);

  function applyProfile(next) {
    if (next?.id !== session?.user.id || !['admin', 'user'].includes(next.role)) return;
    setProfile(current => current?.id === next.id ? next : current);
  }

  async function signOut(options = {}) {
    // When called after a successful account deletion the session is already gone.
    if (!options.deleted) {
      try { await api.logout(); } catch { /* session may already be invalid; still clear local state */ }
    }
    if (options.deleted) setDeletedNotice(true);
    setProfile(null); setSession(null); setRecovery(false);
    setAvatarUrl('');
  }

  if (problem && !recovery) return <div className="app-shell auth-shell"><main className="auth-main"><section className="auth-card"><h1>Belum terhubung</h1><p className="auth-error" role="alert">{problem}</p><button className="full-button" onClick={() => { setProblem(''); if (session) setAttempt(value => value + 1); else setAttempt(value => value + 1); }}>Coba Lagi</button>{session && <button className="cancel-button" onClick={() => signOut().catch(() => setProblem('Keluar belum berhasil. Coba lagi.'))}>Keluar</button>}</section></main></div>;
  if (recovery) return <AuthScreen key="reset" recovery resetToken={recoveryToken} onRecovered={() => { setRecovery(false); setRecoveryToken(''); }} />;
  if (verification) return <div className="app-shell auth-shell"><main className="auth-main"><section className="auth-card"><h1>{verificationState === 'loading' ? 'Memverifikasi email…' : verificationState === 'success' ? 'Email terverifikasi' : 'Verifikasi gagal'}</h1><p role={verificationState === 'error' ? 'alert' : 'status'} className={verificationState === 'error' ? 'auth-error' : 'auth-message'}>{verificationMessage}</p>{verificationState !== 'loading' && <button className="full-button" onClick={() => { window.history.replaceState({}, '', '/'); setVerification(false); }}>Masuk</button>}</section></main></div>;
  if (emailChange) return <div className="app-shell auth-shell"><main className="auth-main"><section className="auth-card"><h1>{emailChangeState === 'loading' ? 'Mengonfirmasi email…' : emailChangeState === 'success' ? 'Email diperbarui' : 'Konfirmasi gagal'}</h1><p role={emailChangeState === 'error' ? 'alert' : 'status'} className={emailChangeState === 'error' ? 'auth-error' : 'auth-message'}>{emailChangeMessage}</p>{emailChangeState !== 'loading' && <button className="full-button" onClick={() => { window.history.replaceState({}, '', '/'); setEmailChange(false); }}>Masuk</button>}</section></main></div>;
  if ((runtime && !runtime.checked) || checking || (session && (!profile || profile.id !== session.user.id))) return <LoadingScreen label={checking ? 'Memeriksa sesi akunmu…' : 'Menyiapkan profil dan dompetmu…'} />;
  if (runtime && requiresMaintenance(runtime.status, profile) && (session || !adminEntry)) return <MaintenanceScreen runtime={runtime} onAdminLogin={!session ? () => setAdminEntry(true) : undefined} onSignOut={session ? () => signOut() : undefined}/>;
  if (!session) return <AuthScreen adminAccess={runtime?.status.maintenance} onBackToMaintenance={() => setAdminEntry(false)} deletedNotice={deletedNotice || false}/>;
  return children({ user: session.user, profile, avatarUrl, applyProfile, signOut });
}
