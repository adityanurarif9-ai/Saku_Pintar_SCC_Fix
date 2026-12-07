import React, { useEffect, useRef, useState } from 'react';
import { BusyLabel } from './Loading';
import { ReceiptIcon } from './ExpenseEntry';

const rupiah = value => 'Rp' + new Intl.NumberFormat('id-ID').format(value);
function today() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function MoneyInput({ name, placeholder, required = true, autoFocus = false, tone = '', inputRef, disabled = false }) {
  const [value, setValue] = useState('');
  return <input ref={inputRef} disabled={disabled} name={name} type="text" inputMode="numeric" autoFocus={autoFocus} required={required}
    className={`money-input ${tone}`} placeholder={placeholder} value={value} maxLength={23}
    onChange={event => {
      const digits = event.target.value.replace(/[^0-9]/g, '').slice(0, 12);
      setValue(digits ? rupiah(Number(digits)) : '');
    }} />;
}

export default function TransactionSheet({ type, saving, closing, balance, goals, error, onClose, onSubmit }) {
  const [expenseName, setExpenseName] = useState('');
  const [expenseCategory, setExpenseCategory] = useState('');
  const expenseAmountRef = useRef(null);
  function chooseExpense(name, category) {
    setExpenseName(name); setExpenseCategory(category);
    expenseAmountRef.current?.focus();
  }
  const sheetRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    const sheet = sheetRef.current;
    const focusable = () => [...sheet.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')];
    (sheet.querySelector('input[name="name"], select[name="goal"], input[name="amount"]') || focusable()[0] || sheet).focus();
    function keyboard(event) {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); }
      if (event.key === 'Tab') {
        const elements = focusable();
        const first = elements[0], last = elements.at(-1);
        if (!first) { event.preventDefault(); sheet.focus(); return; }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener('keydown', keyboard);
    return () => { document.removeEventListener('keydown', keyboard); previous?.focus(); };
  }, []);
  const titles = { income: 'Tambah Saldo', expense: 'Catat Pengeluaran', goal: 'Buat Target Baru', transfer: 'Isi Celengan' };
  const captions = { income: 'PEMASUKAN BARU', expense: 'PENGELUARAN BARU', goal: 'TARGET TABUNGAN BARU', transfer: 'ISI TABUNGAN' };
  const buttons = { income: 'Simpan Pemasukan', expense: 'Simpan Pengeluaran', goal: 'Simpan Target', transfer: 'Simpan ke Celengan' };
  return <div className={`modal-backdrop${closing ? ' is-closing' : ''}`} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={sheetRef} className={`modal sheet-${type}`} role="dialog" aria-modal="true" aria-labelledby="modal-title" tabIndex={-1}>
      <header className="sheet-heading">{type === 'expense' && <><span className="expense-sheet-icon"><ReceiptIcon size={24} /></span><button className="expense-sheet-close" type="button" aria-label="Tutup catat pengeluaran" disabled={saving || closing} onClick={onClose}>×</button></>}<p>{captions[type]}</p><h2 id="modal-title">{titles[type]}</h2>{type === 'expense' && <div className="expense-sheet-description">Catat uang yang baru dipakai. Setelah disimpan, saldo akan berkurang sesuai nominalnya.</div>}</header>
      <form onSubmit={onSubmit} aria-busy={saving}>
        <div className="form-fields">
          {type === 'income' && <>
            <label>Nominal pemasukan (Rp) *<MoneyInput name="amount" placeholder="Rp200.000" autoFocus tone="accent-blue" /></label>
            <label>Sumber pemasukan *<input name="name" list="income-sources" maxLength={60} required placeholder="Contoh: Uang saku dari orang tua"/><datalist id="income-sources"><option value="Uang Saku"/><option value="Gaji"/><option value="Hadiah"/><option value="Hasil jualan"/></datalist></label>
            <label>Tanggal<input type="date" name="date" defaultValue={today()} required /></label>
            <label>Catatan (opsional)<textarea name="notes" placeholder="Uang saku mingguan" maxLength={300} /></label>
          </>}
          {type === 'expense' && <>
            <div className="expense-presets"><p>Mau catat apa? Pilih cepat:</p><div aria-label="Contoh pengeluaran">{[['🍜','Makan / minum','Beli makan / minum','Makanan'],['🚌','Transportasi','Ongkos transportasi','Transportasi'],['🛍','Belanja','Belanja','Belanja']].map(([icon,label,name,category]) => <button key={category} type="button" disabled={saving || closing} aria-pressed={expenseCategory === category} className={expenseCategory === category ? 'selected' : ''} onClick={() => chooseExpense(name, category)}><span aria-hidden="true">{icon}</span>{label}</button>)}</div></div>
            <label>Untuk apa pengeluarannya? *<input disabled={saving || closing} name="name" placeholder="Contoh: Beli makan siang" maxLength={60} required autoFocus value={expenseName} onChange={event => setExpenseName(event.target.value)} /></label>
            <label>Berapa uang yang dipakai? (Rp) *<MoneyInput disabled={saving || closing} inputRef={expenseAmountRef} name="amount" placeholder="Rp15.000" tone="accent-red" /></label>
            <label>Kategori pengeluaran *<select disabled={saving || closing} name="category" value={expenseCategory} onChange={event => setExpenseCategory(event.target.value)} required><option value="" disabled>Pilih kategori pengeluaran</option>{['Makanan', 'Transportasi', 'Pendidikan', 'Hiburan', 'Belanja', 'Lainnya'].map(category => <option key={category}>{category}</option>)}</select></label>
            <label>Tanggal pengeluaran *<input disabled={saving || closing} type="date" name="date" defaultValue={today()} required/></label>
            <label>Catatan / rincian (opsional)<textarea disabled={saving || closing} name="notes" maxLength={300} placeholder="Contoh: Nasi ayam dan es teh di kantin sekolah"/></label>
            <div className="expense-balance-note"><span>Saldo tersedia <strong>{rupiah(balance)}</strong></span><p>Nominal pengeluaran tidak boleh melebihi saldo.</p></div>
          </>}
          {type === 'goal' && <>
            <label>Nama barang atau target *<input name="name" placeholder="Laptop Kuliah" maxLength={60} required autoFocus className="accent-blue" /></label>
            <label>Target nominal (Rp) *<MoneyInput name="amount" placeholder="Rp5.000.000" /></label>
            <label>Nominal awal tabungan (opsional, default Rp0)<MoneyInput name="initialAmount" placeholder="Rp0" required={false} /></label>
            <label>Target tanggal &amp; Catatan (opsional)<input name="notes" placeholder="Mei 2027 • Untuk desain & tugas kuliah" maxLength={300} /></label>
          </>}
          {type === 'transfer' && <>
            <label>Target tabungan *<select name="goal" required>{goals.map(goal => <option value={goal.id} key={goal.id}>{goal.name}</option>)}</select></label>
            <label>Nominal (Rp) *<MoneyInput name="amount" placeholder="Rp50.000" autoFocus tone="accent-blue" /></label>
            <label>Tanggal transfer *<input type="date" name="date" defaultValue={today()} required/></label>
            <label>Catatan (opsional)<textarea name="notes" maxLength={300} placeholder="Contoh: Menyisihkan sisa uang saku minggu ini"/></label>
            <p className="form-hint">Saldo tersedia {rupiah(balance)}. Uang dipindahkan ke target tabungan, bukan dicatat sebagai pengeluaran.</p>
          </>}
          {error && <p className="error" role="alert">{error}</p>}
        </div>
        <div className="form-actions"><button className="cancel-button" type="button" disabled={saving || closing} onClick={onClose}>Batal</button><button className="submit-button" type="submit" disabled={saving || closing || (type === 'transfer' && !goals.length)}>{saving ? <BusyLabel>Menyimpan…</BusyLabel> : buttons[type]}</button></div>
      </form>
    </section>
  </div>;
}
