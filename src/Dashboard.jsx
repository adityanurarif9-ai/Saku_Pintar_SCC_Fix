import React, { useEffect, useRef, useState } from 'react';
import TransactionSheet from './TransactionSheet';
import InstallApp from './InstallApp';
import AdminPanel from './AdminPanel';
import { emptyWallet, loadWallet, submitWallet, walletMessage } from './wallet-api';
import { WalletSkeleton } from './Loading';
import Onboarding from './Onboarding';
import History, { ActivityList } from './History';
import ExpenseSummary from './ExpenseSummary';
import { readPreferences, savePreference } from './preferences';
import { jakartaMonth, monthLabel } from './history-utils';
import { ExpenseDock, ReceiptIcon } from './ExpenseEntry';
import AccountPanel from './AccountPanel';
import UserAvatar from './UserAvatar';
import Statistics from './Statistics';
import BudgetCard from './BudgetCard';

const defaultApi = { load: loadWallet, submit: submitWallet };
const rupiah = value => 'Rp' + new Intl.NumberFormat('id-ID').format(value);
const parseMoney = value => Number(String(value || '').replace(/[^0-9]/g, ''));

function NavIcon({ name }) {
  const paths = { Beranda: 'm3 10 9-7 9 7v11h-6v-7H9v7H3V10Z', Celengan: 'M4 9h16v11H4V9Zm3-4h10v4H7V5Zm3 8h4M12 3v2', Riwayat: 'M4 4h16v17H4V4Zm4 5h8M8 13h8M8 17h5', Statistik: 'M4 3v18h17M8 16v-4m5 4V7m5 9v-7', Admin: 'm12 2 8 3v6c0 5-8 10-8 10S4 16 4 11V5l8-3Zm-4 9 3 3 5-6' };
  return <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

function Goal({ goal, money }) {
  const percent = goal.target > 0 ? Math.min(100, Math.round(goal.saved / goal.target * 100)) : 0;
  return <article className="goal-card">
    <div className="goal-heading"><h3>{goal.name}</h3><span>{percent}%</span></div>
    <p className="goal-target">Target {money(goal.target)}</p>
    <p className="goal-saved">Terkumpul {money(goal.saved)}</p>
    <p className="goal-remaining">{goal.saved >= goal.target ? '✓ Target tercapai. Hebat, pertahankan kebiasaanmu!' : `Tinggal ${money(goal.target - goal.saved)} menuju target`}</p>
    {goal.notes && <p className="goal-notes">{goal.notes}</p>}
    <div className="progress" role="progressbar" aria-label={`Tabungan ${goal.name}`} aria-valuenow={percent} aria-valuemin="0" aria-valuemax="100">
      <span className={percent > 0 ? 'has-progress' : ''} style={{ width: `${percent}%` }} />
    </div>
  </article>;
}

export default function Dashboard({ account, api = defaultApi, runtime }) {
  const [data, setData] = useState(emptyWallet);
  const [walletLoading, setWalletLoading] = useState(true);
  const [walletFailure, setWalletFailure] = useState('');
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const submitLock = useRef(false);
  const [hidden, setHidden] = useState(() => readPreferences(account.user.id).hidden === true);
  const [tutorial, setTutorial] = useState(() => readPreferences(account.user.id).onboarded !== true);
  const tutorialVisible = tutorial && !walletLoading && !walletFailure;
  const money = value => hidden ? '••••••' : rupiah(value);
  function toggleHidden() {
    setHidden(value => { savePreference(account.user.id, 'hidden', !value); return !value; });
  }
  function finishTutorial(action) {
    savePreference(account.user.id, 'onboarded', true);
    setTutorial(false);
    if (action === 'income') open('income');
  }
  function replayTutorial() {
    clearTimeout(closeTimer.current);
    setModal(null); setClosing(false); setTab('Beranda'); setTutorial(true);
  }
  useEffect(() => {
    let active = true;
    setWalletLoading(true); setWalletFailure('');
    api.load().then(next => { if (active) setData(next); })
      .catch(error => { if (active) setWalletFailure(walletMessage(error)); })
      .finally(() => { if (active) setWalletLoading(false); });
    return () => { active = false; };
  }, [account.user.id, reload, api]);
  const [tab, setTab] = useState('Beranda');
  const mainRef = useRef(null);
  const expenseRef = useRef(null);
  const [expenseVisible, setExpenseVisible] = useState(true);
  useEffect(() => {
    if (tab !== 'Beranda') { setExpenseVisible(false); return; }
    if (!expenseRef.current || !mainRef.current) { setExpenseVisible(true); return; }
    if (!('IntersectionObserver' in window)) { setExpenseVisible(false); return; }
    const observer = new IntersectionObserver(([entry]) => setExpenseVisible(entry.isIntersecting && entry.intersectionRatio >= .4), { root: mainRef.current, threshold: [0, .4] });
    observer.observe(expenseRef.current);
    return () => observer.disconnect();
  }, [tab, walletLoading, walletFailure]);
  useEffect(() => { document.title = `${tab} — SakuPintar`; }, [tab]);
  const [modal, setModal] = useState(null);
  const blocked = Boolean(modal || tutorialVisible);
  const showExpenseDock = !blocked && !walletLoading && !walletFailure && !['Admin', 'Statistik'].includes(tab) && !expenseVisible;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const notify = message => setNotice({ message, id: Date.now() });
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef(null);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  function open(type) { clearTimeout(closeTimer.current); setClosing(false); setError(''); setModal(type); }
  function closeModal() {
    if (closing || submitLock.current) return;
    setClosing(true);
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180;
    closeTimer.current = setTimeout(() => { setModal(null); setClosing(false); }, duration);
  }
  async function submit(event) {
    event.preventDefault();
    if (closing || submitLock.current) return;
    const form = new FormData(event.currentTarget);
    const amount = parseMoney(form.get('amount'));
    if (!Number.isSafeInteger(amount) || amount <= 0) return setError('Masukkan nominal rupiah bulat yang valid.');
    submitLock.current = true; setSaving(true); setError('');
    try {
      // Mutation routes acknowledge a saved transaction/goal, not a wallet
      // snapshot. Refresh separately so a failed read cannot invite a second
      // submission of a transaction that has already succeeded.
      await api.submit(modal, form);
      submitLock.current = false;
      closeModal();
      notify(modal === 'expense' ? 'Pengeluaran berhasil dicatat.' : 'Berhasil disimpan ke akunmu.');
      setWalletLoading(true);
      setReload(value => value + 1);
    } catch (error) { setError(walletMessage(error)); if (error?.message === 'Maintenance sedang berlangsung. Coba lagi setelah pembaruan selesai.') runtime?.refresh(); }
    finally { submitLock.current = false; setSaving(false); }
  }
  return <div className="app-shell">
    <header className="header" inert={blocked ? true : undefined}>
      <img className="logo" src="/saku-pintar-logo.png" alt="Logo Saku Pintar" />
      <div className="greeting"><span className="brand">SakuPintar{account.profile.role === 'admin' ? ' • Admin' : ''}</span><h1>Halo, {account.profile.display_name || 'teman'}!</h1><p>Yuk, atur keuanganmu hari ini.</p></div>
      <button className="profile account-profile-button" aria-label="Buka akun saya" onClick={() => open('profile')}><UserAvatar src={account.avatarUrl} style={account.profile.avatar_style} size={40}/></button>
    </header>
    {runtime?.status.maintenance && account.profile.role === 'admin' && <div className="maintenance-admin-banner" inert={blocked ? true : undefined}><span><strong>Maintenance aktif</strong> • Kamu masuk sebagai admin.</span><button onClick={() => setTab('Admin')}>Kelola</button></div>}
    <main key={tab} ref={mainRef} className={`page-content${showExpenseDock ? ' with-expense-dock' : ''}`} inert={blocked ? true : undefined}>
      {tab === 'Admin' && account.profile.role === 'admin' ? <AdminPanel runtime={runtime}/> : walletLoading ? <WalletSkeleton /> : walletFailure ? <section><p className="auth-error" role="alert">{walletFailure}</p><button className="full-button" onClick={() => setReload(value => value + 1)}>Coba Lagi</button></section> : <>
      <div className="wallet-toolbar"><span>{tab === 'Statistik' ? 'Laporan transaksi' : monthLabel(jakartaMonth())}</span><button onClick={() => { setNotice(null); setReload(value => value + 1); }} aria-label="Muat ulang data dompet">↻ Perbarui</button></div>
      {tab === 'Beranda' && <div className="home-layout">
        <div className="home-primary">
          <section className="balance-card" aria-label="Ringkasan saldo">
            <div className="balance-top"><h2>Saldo tersedia</h2><button className="privacy-toggle" aria-label={hidden ? 'Tampilkan nominal' : 'Sembunyikan nominal'} aria-pressed={hidden} onClick={toggleHidden}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />{hidden && <path d="m3 3 18 18" />}</svg><span>{hidden ? 'Tampilkan' : 'Sembunyikan'}</span></button></div>
            <p key={`${data.balance}-${hidden}`} className="balance-number">{money(data.balance)}</p>
            <p className="balance-description">Uang di dompetmu, di luar celengan.</p>
            <div className="balance-actions"><button className="button-yellow" onClick={() => open('income')}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>Tambah Saldo</span></button><button ref={expenseRef} className="button-outline" onClick={() => open('expense')}><ReceiptIcon size={22}/><span>Catat Pengeluaran</span></button></div>
          </section>
          <section className="summary" aria-label="Pemasukan dan pengeluaran bulan ini">
            <article><span className="stat-icon incoming" aria-hidden="true">↓</span><div><h2>Pemasukan</h2><strong className="green">{money(data.income)}</strong><p>Bulan ini</p></div></article>
            <article><span className="stat-icon outgoing" aria-hidden="true">↑</span><div><h2>Pengeluaran</h2><strong className="red">{money(data.expense)}</strong><p>Bulan ini</p></div></article>
          </section>
          <section className="activity-section"><div className="section-heading"><div><h2>Aktivitas terakhir</h2><p className="section-caption">Tiga catatan terbarumu.</p></div><button onClick={() => setTab('Riwayat')}>Lihat semua</button></div><ActivityList activities={data.activities.slice(0,3)} money={money} emptyMessage="Belum ada transaksi. Mulai dengan Tambah Saldo."/></section>
        </div>
        <div className="home-secondary">
          <section className="goals-section"><div className="section-heading"><div><h2>Celenganmu</h2><p className="section-caption">Sedikit-sedikit menuju tujuan.</p></div><button onClick={() => setTab('Celengan')}>Lihat semua</button></div>{data.goals.slice(0,1).map(goal => <Goal goal={goal} money={money} key={goal.id}/>)}{!data.goals.length && <div className="goals-empty"><strong>Punya sesuatu yang ingin dibeli?</strong><p>Buat target, lalu sisihkan uangmu ke celengan.</p><button onClick={() => open('goal')}>Buat target pertama</button></div>}</section>
          <BudgetCard userId={account.user.id} activities={data.activities} money={money}/>
          <ExpenseSummary activities={data.activities} money={money}/>
          <InstallApp compact/>
        </div>
      </div>}
      {tab === 'Riwayat' && <History activities={data.activities} money={money}/>}
      {tab === 'Statistik' && <Statistics studentName={account.profile.display_name} currentBalance={data.balance} activities={data.activities} money={money} hidden={hidden} onToggleHidden={toggleHidden} onNotice={notify}/>}
      {tab === 'Celengan' && <section className="savings-page"><div className="savings-header"><p className="eyebrow">RUANG UNTUK IMPIANMU</p><h2>Celengan</h2><p>Pilih tujuan, sisihkan uang, lihat progresnya.</p><div className="savings-total"><span>Total tersimpan · {data.goals.length} target</span><strong>{money(data.goals.reduce((total,goal) => total + goal.saved,0))}</strong></div><div className="savings-controls"><button onClick={() => open('goal')}>+ Buat target</button><button disabled={!data.goals.length} onClick={() => open('transfer')}>Isi celengan</button></div></div><div className="goals-section">{data.goals.map(goal => <Goal key={goal.id} goal={goal} money={money}/>)}{!data.goals.length && <div className="goals-empty"><strong>Mulai dari satu tujuan.</strong><p>Buat target di atas. Setelah itu kamu bisa memindahkan sebagian saldo ke celengan.</p></div>}</div></section>}
      </>}
    </main>
    <nav className={`bottom-nav${account.profile.role === 'admin' ? ' admin-nav' : ''}`} inert={blocked ? true : undefined} aria-label="Navigasi utama">{['Beranda', 'Celengan', 'Riwayat', 'Statistik', ...(account.profile.role === 'admin' ? ['Admin'] : [])].map(name => <button key={name} className={tab === name ? 'active' : ''} aria-current={tab === name ? 'page' : undefined} onClick={() => setTab(name)}><NavIcon name={name}/><span>{name}</span></button>)}</nav>
    {showExpenseDock && <ExpenseDock onClick={() => open('expense')} />}
    {notice && !blocked && <p className={`toast-message${showExpenseDock ? ' toast-above-dock' : ''}`} role="status" key={notice.id}>✓ {notice.message}</p>}
    {modal === 'profile' ? <AccountPanel account={account} closing={closing} onClose={closeModal} onReplayTutorial={replayTutorial}/> : modal && <TransactionSheet type={modal} saving={saving} closing={closing} balance={data.balance} goals={data.goals} error={error} onClose={closeModal} onSubmit={submit} />}
    {tutorialVisible && <Onboarding onFinish={finishTutorial} />}
  </div>;
}
