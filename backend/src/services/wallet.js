import { badRequest, conflict, notFound } from '../lib/errors.js';
import {createHash,randomUUID} from 'node:crypto';

export const EXPENSE_CATEGORIES = ['Makanan', 'Transportasi', 'Pendidikan', 'Hiburan', 'Belanja', 'Lainnya'];
export const num = value => (value == null ? 0 : Number(value));

function todayJakarta() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function assertNotMaintenance(db, user) {
  if (user.role === 'admin') return;
  const result = await db.query('SELECT maintenance FROM app_settings WHERE singleton=true');
  if (result.rows[0]?.maintenance) throw Object.assign(new Error('Maintenance sedang berlangsung. Coba lagi setelah pembaruan selesai.'), { status: 503 });
}

async function snapshot(db, userId) {
  const wallet = await db.query(
    `SELECT w.balance,
            COALESCE(sum(t.amount) FILTER (WHERE t.kind='income'),0) income,
            COALESCE(sum(t.amount) FILTER (WHERE t.kind='expense'),0) expense
       FROM wallet_accounts w
       LEFT JOIN wallet_transactions t
         ON t.user_id=w.user_id AND t.reversed_at IS NULL
        AND to_char(t.transaction_date,'YYYY-MM') = to_char((now() AT TIME ZONE 'Asia/Jakarta'),'YYYY-MM')
      WHERE w.user_id=$1 GROUP BY w.balance`, [userId]);
  const goals = await db.query('SELECT id,name,target,saved,notes FROM savings_goals WHERE user_id=$1 AND archived_at IS NULL ORDER BY created_at,id', [userId]);
  const activities = await db.query(
    `SELECT id,title,kind,amount,category,to_char(transaction_date,'DD/MM/YYYY') date,notes,goal_id
       FROM wallet_transactions WHERE user_id=$1 AND reversed_at IS NULL
      ORDER BY transaction_date DESC,created_at DESC,id DESC`, [userId]);
  const base = wallet.rows[0] || { balance: 0, income: 0, expense: 0 };
  return {
    balance: num(base.balance), income: num(base.income), expense: num(base.expense),
    goals: goals.rows.map(g => ({ ...g, target: num(g.target), saved: num(g.saved) })),
    activities: activities.rows.map(a => ({ ...a, amount: num(a.amount) })),
  };
}

export async function getSummary(db, userId) {
  return snapshot(db, userId);
}

export async function createSavingsGoal(client,userId,input,key) {
  const {name,target,initialAmount=0,notes='',date}=input;
  const title=String(name||'').trim(),value=Number(target),initial=Number(initialAmount),note=String(notes),txDate=date||todayJakarta();
  if(!title||title.length>60||!Number.isSafeInteger(value)||value<1||value>999999999999||!Number.isSafeInteger(initial)||initial<0||initial>value||note.length>300||!validDate(txDate))throw badRequest('Data target tabungan tidak valid.');
  if(key&&(typeof key!=='string'||key.length>200))throw badRequest('Idempotency-Key tidak valid.');
  const fingerprint=JSON.stringify({name:title,target:value,initialAmount:initial,notes:note,date:txDate});
  if(key){
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`goal:${userId}:${key}`]);
    const previous=await client.query("SELECT data FROM audit_logs WHERE user_id=$1 AND action='savings.goal.created' AND data->>'idempotency_key'=$2 LIMIT 1",[userId,key]);
    if(previous.rowCount){if(previous.rows[0].data.fingerprint!==fingerprint)throw conflict('Idempotency-Key sudah digunakan untuk data berbeda.');return {goal:previous.rows[0].data.goal,duplicate:true};}
  }
  const wallet=await client.query('SELECT balance FROM wallet_accounts WHERE user_id=$1 FOR UPDATE',[userId]);
  if(!wallet.rows[0]||num(wallet.rows[0].balance)<initial)throw badRequest('Saldo tidak cukup.');
  const inserted=await client.query('INSERT INTO savings_goals(user_id,name,target,saved,notes) VALUES($1,$2,$3,0,$4) RETURNING id',[userId,title,value,note]);
  if(initial){
    // The initial allocation is a real savings transfer, recorded by the same
    // atomic ledger engine as later deposits, so Excel can reconcile the balance.
    const initialKey='goal-initial:'+createHash('sha256').update(key||randomUUID()).digest('hex');
    await mutateWallet(client,{userId,kind:'transfer',amount:initial,name:'Tabungan '+title,category:'Tabungan',date:txDate,notes:note,goalId:inserted.rows[0].id,idempotencyKey:initialKey});
  }
  const goal=(await client.query('SELECT id,name,target,saved,notes FROM savings_goals WHERE id=$1 AND user_id=$2',[inserted.rows[0].id,userId])).rows[0];
  await client.query('INSERT INTO audit_logs(user_id,action,data) VALUES($1,$2,$3)',[userId,'savings.goal.created',JSON.stringify({idempotency_key:key||null,fingerprint,goal})]);
  return {goal,duplicate:false};
}

export async function mutateWallet(client, input) {
  const { userId, kind, amount, name, category, date, notes, idempotencyKey, goalId } = input;
  if (!idempotencyKey || idempotencyKey.length > 200) throw badRequest('Idempotency-Key diperlukan.');
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 999999999999) throw badRequest('Nominal tidak valid.');
  const title = String(name || '').trim();
  if (!title || title.length > 100) throw badRequest('Nama transaksi tidak valid.');
  const txDate = date || todayJakarta();
  if (!validDate(txDate)) throw badRequest('Tanggal tidak valid.');
  const note = String(notes || '').trim();
  if (note.length > 300) throw badRequest('Catatan terlalu panjang.');
  let txCategory;
  if (kind === 'income') txCategory = 'Pemasukan';
  else if (kind === 'expense') { if (!EXPENSE_CATEGORIES.includes(category)) throw badRequest('Kategori pengeluaran tidak valid.'); txCategory = category; }
  else txCategory = category || 'Tabungan';

  // Serialize concurrent requests carrying the same key before touching balances.
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`idem:${userId}:${idempotencyKey}`]);
  const existing = await client.query('SELECT id,kind,title,amount,category,to_char(transaction_date,\'YYYY-MM-DD\') AS tx_date,notes,request_fingerprint FROM wallet_transactions WHERE user_id=$1 AND idempotency_key=$2', [userId, idempotencyKey]);
  const fingerprint = JSON.stringify({ kind, amount, title, category: txCategory, date: txDate, notes: note });
  if (existing.rowCount) {
    if (existing.rows[0].request_fingerprint && existing.rows[0].request_fingerprint !== fingerprint) throw conflict('Idempotency-Key sudah digunakan untuk data berbeda.');
    return { duplicate: true, transaction: existing.rows[0] };
  }

  const wallet = await client.query('SELECT balance FROM wallet_accounts WHERE user_id=$1 FOR UPDATE', [userId]);
  if (!wallet.rows[0]) throw notFound('Dompet tidak ditemukan.');
  let balance = num(wallet.rows[0].balance);

  if (kind === 'expense' && balance < amount) throw badRequest('Saldo tidak cukup.');
  if (kind === 'income' && balance + amount > 9000000000000) throw badRequest('Saldo melebihi batas maksimum.');

  let finalGoalId = null;
  if (kind === 'transfer') {
    const goal = await client.query('SELECT id,name,target,saved FROM savings_goals WHERE id=$1 AND user_id=$2 AND archived_at IS NULL FOR UPDATE', [goalId, userId]);
    if (!goal.rows[0]) throw notFound('Target tabungan tidak ditemukan.');
    const g = goal.rows[0];
    if (balance < amount) throw badRequest('Saldo tidak cukup.');
    if (num(g.saved) + amount > num(g.target)) throw badRequest('Nominal melebihi sisa target tabungan.');
    await client.query('UPDATE savings_goals SET saved=saved+$1, updated_at=now() WHERE id=$2', [amount, g.id]);
    finalGoalId = g.id;
  }

  balance = kind === 'income' ? balance + amount : balance - amount;
  const inserted = await client.query(
    `INSERT INTO wallet_transactions(user_id,kind,title,amount,category,transaction_date,notes,goal_id,idempotency_key,request_fingerprint,balance_after)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING id,kind,title,amount,category,to_char(transaction_date,'YYYY-MM-DD') AS tx_date,notes,goal_id`, [userId, kind, title, amount, txCategory, txDate, note, finalGoalId, idempotencyKey, fingerprint, balance]);
  await client.query('UPDATE wallet_accounts SET balance=balance+$1 WHERE user_id=$2', [kind === 'income' ? amount : -amount, userId]);
  await client.query('INSERT INTO audit_logs(user_id,action,data) VALUES($1,$2,$3)', [userId, `wallet.${kind}`, JSON.stringify({ transaction_id: inserted.rows[0].id, amount, balance_after: balance })]);
  return { duplicate: false, transaction: inserted.rows[0] };
}
