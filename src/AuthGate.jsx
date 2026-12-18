import React, { useEffect, useRef, useState, useCallback } from 'react';
import AuthScreen from './AuthScreen';
import { api } from './api';
import LoadingScreen from './Loading';
import { avatarUrl as loadAvatarUrl } from './account-api';
import MaintenanceScreen from './Maintenance';
import { requiresMaintenance } from './runtime-utils';
import { trace, traceError } from './diagnostics';

// Read the deep-link params ONCE, before React mounts. This snapshot is the single
// source of truth for the reset/verification/email-change flows: a Strict Mode
// double-mount, a re-render or the URL cleanup below can never make the token
// disappear from memory while the user is filling in the form.
function readDeepLink() {
  if (typeof window === 'undefined') return { recovery: false, verification: false, emailChange: false, token: '' };
  const params = new URLSearchParams(window.location.search);
  const recovery = params.has('recovery');
  const urlToken = params.get('token') || '';
  // Keep the token only in this tab's session storage so refresh does not destroy
  // the reset flow after the raw token is removed from the address bar.
  let storedToken = '';
  try {
    if (recovery && urlToken) window.sessionStorage.setItem('saku_recovery_token', urlToken);
    storedToken = recovery ? window.sessionStorage.getItem('saku_recovery_token') || '' : '';
  } catch { /* A blocked storage API must not prevent a valid email link opening. */ }
  return {
    recovery,
    verification: params.has('verification'),
    emailChange: params.has('email-change'),
    token: urlToken || storedToken,
  };
}

function authenticatedUser(user) {
  if (!user?.id || !['admin', 'user'].includes(user.role)) throw new Error('Profil belum dapat dimuat.');
  return { ...user, display_name: user.display_name || '' };
}

export default function AuthGate({ children, runtime, client = api }) {
  // Captured once per mount; never re-derived from the URL after cleanup.
  const [deepLink] = useState(readDeepLink);
  const [session, setSession] = useState(null);
  const [checking, setChecking] = useState(true);
  const [profile, setProfile] = useState(null);
  const [problem, setProblem] = useState('');
  const [recovery, setRecovery] = useState(deepLink.recovery);
  const [verification, setVerification] = useState(deepLink.verification);
  const [verificationState, setVerificationState] = useState('loading');
  const [verificationMessage, setVerificationMessage] = useState('Memverifikasi email…');
  const [recoveryToken, setRecoveryToken] = useState(deepLink.token);
  const [emailChange, setEmailChange] = useState(deepLink.emailChange);
  const [emailChangeState, setEmailChangeState] = useState('loading');
  const [emailChangeMessage, setEmailChangeMessage] = useState('Mengonfirmasi alamat email baru…');
  const [attempt, setAttempt] = useState(0);
  const [avatarUrl, setAvatarUrl] = useState('');
  const [adminEntry, setAdminEntry] = useState(false);
  const [deletedNotice, setDeletedNotice] = useState(false);
  const sessionSeq = useRef(0);
  // Retain the single-use request, not just a "started" boolean. A replayed
  // effect must subscribe to its result after the previous effect was cleaned up.
  const linkRequests = useRef({ verification: null, emailChange: null });

  // --- Session bootstrap: fetch the authenticated user once on mount. ----------
  useEffect(() => {
    let active = true;
    const seq = ++sessionSeq.current;
    setChecking(true);
    trace('session.check.start', { seq, attempt });
    // Strip the raw token from the address bar so it is not left in history /
    // screenshots. The token already lives in React state (recoveryToken) and is
    // passed explicitly to the reset request — never re-read from the URL.
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      params.delete('token');
      const query = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    }
    // `recovery` never auto-consumes the token: the user types a new password and
    // submits. Only verification / email-change run once on mount (guarded so a
    // Strict Mode remount cannot fire the request twice).
    if (verification) {
      if (deepLink.token) {
        linkRequests.current.verification ||= Promise.resolve().then(() => client.verifyEmail(deepLink.token));
        linkRequests.current.verification.then(() => { if (active) { setVerificationState('success'); setVerificationMessage('Email berhasil diverifikasi. Silakan masuk.'); } }).catch(error => { if (active) { setVerificationState('error'); setVerificationMessage(error.message || 'Tautan verifikasi tidak valid atau sudah kedaluwarsa.'); } });
      } else {
        setVerificationState('error'); setVerificationMessage('Token verifikasi tidak ditemukan.');
      }
    }
    if (emailChange) {
      if (deepLink.token) {
        linkRequests.current.emailChange ||= Promise.resolve().then(() => client.confirmEmailChange(deepLink.token));
        linkRequests.current.emailChange.then(() => { if (active) { setEmailChangeState('success'); setEmailChangeMessage('Email berhasil diperbarui. Silakan masuk kembali.'); } }).catch(error => { if (active) { setEmailChangeState('error'); setEmailChangeMessage(error.message || 'Tautan konfirmasi tidak valid atau sudah kedaluwarsa.'); } });
      } else {
        setEmailChangeState('error'); setEmailChangeMessage('Token konfirmasi tidak ditemukan.');
      }
    }
    client.me().then(user => {
      if (!active || seq !== sessionSeq.current) return;
      const next = authenticatedUser(user);
      trace('session.check.end', { ok: true });
      setProfile(next);
      setSession({ user: next });
      setProblem('');
    }).catch(error => {
      if (!active || seq !== sessionSeq.current) return;
      traceError('session.check.error', error);
      if (error?.status === 401) { setSession(null); setProblem(''); return; }
      setSession(null); setProfile(null);
      setProblem(error?.message || 'Tidak dapat terhubung ke server. Periksa koneksimu lalu coba lagi.');
    }).finally(() => {
      if (active && seq === sessionSeq.current) setChecking(false);
    });
    return () => { active = false; };
  }, [verification, emailChange, attempt, deepLink, client]);

  // --- Avatar URL refresh ---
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

  function completeLogin(user) {
    const next = authenticatedUser(user);
    // Invalidate any session check still in flight from mount so its 401 (sent
    // before the login cookie existed) cannot wipe the fresh session.
    sessionSeq.current += 1;
    setProblem('');
    setChecking(false);
    setDeletedNotice(false);
    setProfile(next);
    setSession({ user: next });
  }

  async function signOut(options = {}) {
    sessionSeq.current += 1;
    if (!options.deleted) { try { await client.logout(); } catch { /* session may already be invalid */ } }
    if (options.deleted) setDeletedNotice(true);
    setChecking(false); setProfile(null); setSession(null); setRecovery(false);
    setAvatarUrl('');
  }

  const retry = useCallback(() => {
    setProblem('');
    setAttempt(value => value + 1);
    if (runtime?.refresh) runtime.refresh();
  }, [runtime]);

  // --- Determine the current UI state (ordered by priority) ---
  // Every branch below is reachable only after its async precondition resolved, so
  // no state can hang forever on the LoadingScreen.

  // 1. Verification / email-change / recovery deep-link screens take precedence.
  //    The reset screen stays mounted after a successful reset so the user sees the
  //    success state and can navigate to login themselves; we only drop the raw
  //    token from memory once it has been consumed.
  if (recovery) return <AuthScreen key="reset" recovery resetToken={recoveryToken} onRecovered={() => { window.sessionStorage.removeItem('saku_recovery_token'); setRecoveryToken(''); window.history.replaceState({}, '', '/'); }} onExit={() => { window.sessionStorage.removeItem('saku_recovery_token'); setRecovery(false); setRecoveryToken(''); window.history.replaceState({}, '', '/'); }} />;
  if (verification) return <div className="app-shell auth-shell"><main className="auth-main"><section className="auth-card"><h1>{verificationState === 'loading' ? 'Memverifikasi email…' : verificationState === 'success' ? 'Email terverifikasi' : 'Verifikasi gagal'}</h1><p role={verificationState === 'error' ? 'alert' : 'status'} className={verificationState === 'error' ? 'auth-error' : 'auth-message'}>{verificationMessage}</p>{verificationState !== 'loading' && <button className="full-button" onClick={() => { window.history.replaceState({}, '', '/'); setVerification(false); }}>Masuk</button>}</section></main></div>;
  if (emailChange) return <div className="app-shell auth-shell"><main className="auth-main"><section className="auth-card"><h1>{emailChangeState === 'loading' ? 'Mengonfirmasi email…' : emailChangeState === 'success' ? 'Email diperbarui' : 'Konfirmasi gagal'}</h1><p role={emailChangeState === 'error' ? 'alert' : 'status'} className={emailChangeState === 'error' ? 'auth-error' : 'auth-message'}>{emailChangeMessage}</p>{emailChangeState !== 'loading' && <button className="full-button" onClick={() => { window.history.replaceState({}, '', '/'); setEmailChange(false); }}>Masuk</button>}</section></main></div>;

  // 2. Service unavailable — session could not be confirmed (network/5xx/timeout).
  //    Never fake a login here: the session check must be conclusive first.
  if (problem) {
    return <div className="app-shell auth-shell"><main className="auth-main"><section className="auth-card"><h1>Belum terhubung</h1><p className="auth-error" role="alert">{problem}</p><button className="full-button" onClick={retry}>Coba Lagi</button>{session && <button className="cancel-button" onClick={() => signOut().catch(() => setProblem('Keluar belum berhasil. Coba lagi.'))}>Keluar</button>}</section></main></div>;
  }

  // 3. Maintenance fallback when the runtime status never loaded.
  //    Fail-safe (not fail-open): a failed runtime request must not silently let a
  //    regular user bypass maintenance protection. Show a retry screen instead.
  if (runtime && runtime.checked && !runtime.loaded && !adminEntry) {
    return <div className="app-shell auth-shell"><main className="auth-main"><section className="auth-card"><h1>Belum terhubung</h1><p className="auth-error" role="alert">Status aplikasi belum bisa diperiksa. Periksa koneksi lalu coba lagi.</p><button className="full-button" onClick={retry}>Coba Lagi</button></section></main></div>;
  }

  // 4. Loading gate: a runtime check or a session check is still in flight, or a
  //    session exists but its profile has not hydrated yet. All of these resolve.
  if (checking || (runtime && !runtime.checked) || (session && (!profile || profile.id !== session.user.id))) {
    return <LoadingScreen label={checking ? 'Memeriksa sesi akunmu…' : 'Menyiapkan profil dan dompetmu…'} />;
  }

  // 5. Maintenance mode — runtime is confirmed loaded; block non-admins.
  if (runtime && requiresMaintenance(runtime.status, profile) && (session || !adminEntry)) {
    return <MaintenanceScreen runtime={runtime} onAdminLogin={!session ? () => setAdminEntry(true) : undefined} onSignOut={session ? () => signOut() : undefined}/>;
  }

  // 6. No session -> login screen.
  if (!session) return <AuthScreen client={client} onLogin={completeLogin} adminAccess={runtime?.status.maintenance} onBackToMaintenance={() => setAdminEntry(false)} deletedNotice={deletedNotice || false}/>;

  // 7. Authenticated -> dashboard.
  trace('dashboard.mount', { role: profile?.role });
  return children({ user: session.user, profile, avatarUrl, applyProfile, signOut });
}
