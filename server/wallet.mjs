import {transaction} from './db.mjs';
import {fail,text,dateInput,uuid} from './security.mjs';
export async function snapshot(db,id){
 const {rows}=await db.query(`SELECT jsonb_build_object('balance',w.balance,
 'income',coalesce((select sum(amount) from saku.wallet_transactions where user_id=$1 and kind='income' and transaction_date>=date_trunc('month',now() at time zone 'Asia/Jakarta')::date and transaction_date<(date_trunc('month',now() at time zone 'Asia/Jakarta')+interval '1 month')::date),0),
 'expense',coalesce((select sum(amount) from saku.wallet_transactions where user_id=$1 and kind='expense' and transaction_date>=date_trunc('month',now() at time zone 'Asia/Jakarta')::date and transaction_date<(date_trunc('month',now() at time zone 'Asia/Jakarta')+interval '1 month')::date),0),
 'goals',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'target',target,'saved',saved,'notes',notes) order by created_at,id) from saku.savings_goals where user_id=$1),'[]'::jsonb),
 'activities',coalesce((select jsonb_agg(jsonb_build_object('id',id,'title',title,'kind',kind,'amount',amount,'category',category,'date',to_char(transaction_date,'DD/MM/YYYY'),'notes',notes) order by transaction_date desc,created_at desc,id) from saku.wallet_transactions where user_id=$1),'[]'::jsonb)) as value FROM saku.wallet_accounts w WHERE w.user_id=$1`,[id]);
 if(!rows[0])fail('Akun dompet belum tersedia.',409);return rows[0].value;
}
export async function mutate(pool,user,p){
 const {p_kind:kind,p_amount:amount,p_initial:initial=0,p_goal:goal}=p;
 if(!['income','expense','transfer','goal'].includes(kind))fail('Transaksi tidak valid.');
 if(!Number.isSafeInteger(amount)||amount<1||amount>999999999999||!Number.isSafeInteger(initial)||initial<0||initial>999999999999)fail('Nominal tidak valid.');
 const notes=text(p.p_notes??'',0,300),date=dateInput(p.p_date);
 const name=kind==='transfer'?'':text(p.p_name,1,60,'Nama wajib diisi.');
 return transaction(pool,async db=>{
  // Status row share lock serializes maintenance changes with wallet commits.
  const status=(await db.query('SELECT maintenance FROM saku.saku_app_settings WHERE singleton FOR SHARE')).rows[0];
  if(status.maintenance&&user.role!=='admin')fail('Maintenance sedang berlangsung. Coba lagi setelah pembaruan selesai.',503);
  const wallet=(await db.query('SELECT balance FROM saku.wallet_accounts WHERE user_id=$1 FOR UPDATE',[user.id])).rows[0];
  if(!wallet)fail('Akun dompet belum tersedia.',409);
  const available=Number(wallet.balance);let title=name,category='Pemasukan',change=amount;
  if(kind==='goal'){
   if(initial>amount)fail('Nominal awal melebihi target.');if(initial>available)fail('Saldo tidak cukup.');
   await db.query('INSERT INTO saku.savings_goals(user_id,name,target,saved,notes) VALUES($1,$2,$3,$4,$5)',[user.id,name,amount,initial,notes]);
   if(!initial)return snapshot(db,user.id);title='Tabungan '+name;category='Transfer ke Celengan';change=-initial;
  }else if(kind!=='income'){
   if(amount>available)fail('Saldo tidak cukup.');change=-amount;
   if(kind==='transfer'){
    if(!uuid(goal))fail('Target tabungan tidak ditemukan.');
    const g=(await db.query('SELECT * FROM saku.savings_goals WHERE id=$1 AND user_id=$2 FOR UPDATE',[goal,user.id])).rows[0];
    if(!g)fail('Target tabungan tidak ditemukan.');if(amount>Number(g.target)-Number(g.saved))fail('Transfer melebihi sisa target.');
    await db.query('UPDATE saku.savings_goals SET saved=saved+$1 WHERE id=$2 AND user_id=$3',[amount,goal,user.id]);title='Tabungan '+g.name;category='Transfer ke Celengan';
   }else{if(!['Makanan','Transportasi','Pendidikan','Hiburan','Belanja','Lainnya'].includes(p.p_category))fail('Kategori tidak valid.');category=p.p_category;}
  }
  if(available+change>9000000000000)fail('Nominal tidak valid.');
  await db.query('UPDATE saku.wallet_accounts SET balance=balance+$1 WHERE user_id=$2',[change,user.id]);
  await db.query('INSERT INTO saku.wallet_transactions(user_id,kind,title,amount,category,transaction_date,notes) VALUES($1,$2,$3,$4,$5,$6,$7)',[user.id,kind==='goal'?'transfer':kind,title,Math.abs(change),category,date,notes]);
  return snapshot(db,user.id);
 });
}
