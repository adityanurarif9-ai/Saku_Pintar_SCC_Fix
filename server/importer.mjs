import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {transaction} from './db.mjs';
const tables=['accounts','profiles','wallet_accounts','wallet_transactions','savings_goals','saku_app_settings'];
const keys={accounts:'id',profiles:'id',wallet_accounts:'user_id',wallet_transactions:'id',savings_goals:'id',saku_app_settings:'singleton'};
const sum=(rows,key)=>rows.reduce((total,row)=>total+Number(row[key]),0);
export function validateBackup(data){
 if(data?.format!=='sakupintar-private-export-v1'||data.project_ref!=='muclpkrlxcvfypibjjgz')throw new Error('Format/sumber backup bukan SakuPintar.');
 for(const table of tables){if(!Array.isArray(data[table])||data[table].length!==data.counts?.[table])throw new Error('Jumlah baris backup tidak cocok: '+table);const ids=new Set(data[table].map(row=>row[keys[table]]));if(ids.size!==data[table].length)throw new Error('ID duplikat: '+table);}
 if(!data.accounts.length||data.accounts.length!==data.profiles.length||data.accounts.length!==data.wallet_accounts.length||data.saku_app_settings.length!==1)throw new Error('Hubungan akun/saldo backup tidak lengkap.');
 const ids=new Set(data.accounts.map(row=>row.id));
 for(const row of data.profiles)if(!ids.has(row.id))throw new Error('Profil tanpa akun.');
 for(const table of ['wallet_accounts','wallet_transactions','savings_goals'])for(const row of data[table])if(!ids.has(row.user_id))throw new Error('Data tanpa akun: '+table);
 const emails=data.accounts.map(row=>row.email?.trim().toLowerCase());if(emails.some(email=>!email)||new Set(emails).size!==emails.length)throw new Error('Email kosong/duplikat.');
 if(data.accounts.some(row=>!/^(?:\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}|scrypt\$[a-f0-9]{32}\$[a-f0-9]{128})$/.test(row.encrypted_password||'')))throw new Error('Hash akun tidak dikenali.');
 const totals={balance:sum(data.wallet_accounts,'balance'),income:sum(data.wallet_transactions.filter(t=>t.kind==='income'),'amount'),expense:sum(data.wallet_transactions.filter(t=>t.kind==='expense'),'amount'),transfer:sum(data.wallet_transactions.filter(t=>t.kind==='transfer'),'amount'),savings_saved:sum(data.savings_goals,'saved')};
 if(!isDeepStrictEqual(totals,data.totals))throw new Error('Total nominal backup tidak cocok.');
 return totals;
}
export async function importBackup(pool,data){
 const totals=validateBackup(data),checksum=createHash('sha256').update(JSON.stringify(data)).digest('hex');
 return transaction(pool,async db=>{
  await db.query("SET LOCAL TIME ZONE 'UTC'");await db.query("SELECT pg_advisory_xact_lock(hashtext('saku-schema-setup'))");
  if((await db.query('SELECT checksum FROM saku.imports WHERE checksum=$1',[checksum])).rows.length)throw new Error('Backup ini sudah pernah diimpor. Tidak ada data ditimpa.');
  // A writable lock prevents registration or wallet writes racing with an initial import.
  await db.query('LOCK TABLE saku.accounts,saku.profiles,saku.wallet_accounts,saku.wallet_transactions,saku.savings_goals,saku.saku_app_settings IN ACCESS EXCLUSIVE MODE');
  for(const table of tables.filter(t=>t!=='saku_app_settings'))if(Number((await db.query('SELECT count(*) AS n FROM saku.'+table)).rows[0].n)!==0)throw new Error('Database tujuan sudah berisi data. Gunakan database kosong; import dibatalkan.');
  for(const table of tables){
   if(table==='saku_app_settings')await db.query('UPDATE saku.saku_app_settings SET maintenance=$1,message=$2,updated_at=$3 WHERE singleton',[data[table][0].maintenance,data[table][0].message,data[table][0].updated_at]);
   else await db.query('INSERT INTO saku.'+table+' SELECT * FROM jsonb_populate_recordset(NULL::saku.'+table+',$1::jsonb)',[JSON.stringify(data[table])]);
   const restored=(await db.query(`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY ${keys[table]}),'[]'::jsonb) AS data FROM saku.${table} t`)).rows[0].data;
   const expected=[...data[table]].sort((a,b)=>String(a[keys[table]]).localeCompare(String(b[keys[table]])));
   if(!isDeepStrictEqual(restored,expected))throw new Error('Verifikasi nilai gagal: '+table+'. Seluruh import dibatalkan.');
  }
  const manifest={counts:data.counts,totals,source_project:data.project_ref,exported_at:data.exported_at};
  await db.query('INSERT INTO saku.imports(checksum,manifest) VALUES($1,$2)',[checksum,JSON.stringify(manifest)]);return {checksum,...manifest};
 });
}
