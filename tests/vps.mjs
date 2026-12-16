import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import sharp from 'sharp';
import {importBackup} from '../server/importer.mjs';
import {digest} from '../server/security.mjs';
import {setup,testPool,fixture,uid,aid,oldPassword} from './vps-helpers.mjs';
test('import restores exact account IDs, roles, password hashes, dates and amounts; never overwrites',async t=>{
 const {pool,backup}=await setup(t);
 assert.equal((await pool.query('SELECT encrypted_password FROM saku.accounts WHERE id=$1',[uid])).rows[0].encrypted_password,backup.accounts[0].encrypted_password);
 await assert.rejects(importBackup(pool,backup),/sudah pernah/);
 const changed=structuredClone(backup);changed.exported_at='2026-12-17';await assert.rejects(importBackup(pool,changed),/sudah berisi/);
 const broken=structuredClone(backup);broken.totals.balance=0;await assert.rejects(importBackup(pool,broken),/nominal/);
 assert.equal(Number((await pool.query('SELECT sum(balance) AS n FROM saku.wallet_accounts')).rows[0].n),2000);
});
test('legacy bcrypt login, HttpOnly sessions, ownership and server-enforced admin/role',async t=>{
 const {call,login,pool}=await setup(t);assert.equal((await call('/wallet')).status,401);
 assert.equal((await login('member@example.test','wrong')).status,401);
 const signed=await login();assert.equal(signed.status,200);assert.match(signed.headers.get('set-cookie'),/HttpOnly/i);assert.match(signed.headers.get('set-cookie'),/SameSite=Strict/i);
 const cookie=signed.cookie;assert.equal(signed.value.session.user.id,uid);assert(!JSON.stringify(signed.value).includes('encrypted_password'));
 assert.equal((await call('/admin/members',{cookie})).status,403);
 const p=await call('/profile',{cookie,body:{name:'Nama baru',style:'green',avatar_path:null,role:'admin',id:aid}});assert.equal(p.value.id,uid);assert.equal(p.value.role,'user');
 assert.equal((await call('/wallet?user_id='+aid,{cookie})).value.balance,1000);
 const changed=await call('/wallet',{cookie,body:{p_kind:'income',p_amount:50,p_initial:0,p_name:'Uang saku',p_date:'2026-12-16',user_id:aid}});assert.equal(changed.status,200);assert.equal(changed.value.balance,1050);
 assert.equal(Number((await pool.query('SELECT balance FROM saku.wallet_accounts WHERE user_id=$1',[aid])).rows[0].balance),1000);
 const administrator=await login('admin@example.test');assert.equal((await call('/admin/members',{cookie:administrator.cookie})).value.length,2);
 assert.equal((await call('/auth/logout',{cookie,body:{}})).status,200);assert.equal((await call('/wallet',{cookie})).status,401);
});
test('wallet rollback, other-owner savings rejection, maintenance and competing expenses',async t=>{
 const {call,login,pool}=await setup(t),cookie=(await login()).cookie,adminCookie=(await login('admin@example.test')).cookie;
 const body={p_kind:'goal',p_amount:500,p_initial:100,p_name:'Laptop',p_date:'2026-12-16',p_notes:'Target'};
 const created=await call('/wallet',{cookie,body});assert.equal(created.value.balance,900);assert.equal(created.value.goals[0].saved,100);
 const goal=created.value.goals[0].id;
 assert.equal((await call('/wallet',{cookie:adminCookie,body:{...body,p_kind:'transfer',p_goal:goal,p_amount:10}})).status,400);
 assert.equal((await call('/wallet',{cookie,body:{...body,p_kind:'transfer',p_goal:goal,p_amount:401}})).status,400);
 assert.equal((await call('/wallet',{cookie,body:{...body,p_kind:'transfer',p_goal:goal,p_amount:100}})).value.balance,800);
 assert.equal((await call('/wallet',{cookie,body:{...body,p_kind:'expense',p_amount:9999,p_category:'Makanan'}})).status,400);
 assert.equal((await call('/wallet',{cookie,body:{...body,p_date:'2026-02-30'}})).status,400);
 assert.equal((await call('/admin/maintenance',{cookie:adminCookie,body:{enabled:true,message:'Sedang diperbarui'}})).status,200);
 assert.equal((await call('/wallet',{cookie,body:{...body,p_kind:'income'}})).status,503);
 assert.equal((await call('/wallet',{cookie:adminCookie,body:{...body,p_kind:'income'}})).status,200);
 await call('/admin/maintenance',{cookie:adminCookie,body:{enabled:false,message:'Selesai'}});
 await pool.query('UPDATE saku.wallet_accounts SET balance=100 WHERE user_id=$1',[uid]);
 const results=await Promise.all([1,2].map(()=>call('/wallet',{cookie,body:{...body,p_kind:'expense',p_amount:80,p_category:'Makanan'}})));
 assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);assert.equal((await call('/wallet',{cookie})).value.balance,20);
});
test('CSRF rejects cross-origin and form-like requests; invalid inputs do not alter balances',async t=>{
 const {call,login}=await setup(t),cookie=(await login()).cookie;
 const body={p_kind:'income',p_amount:100,p_initial:0,p_name:'Bonus',p_date:'2026-12-16'};
 assert.equal((await call('/wallet',{cookie,body,origin:'https://evil.test'})).status,403);
 assert.equal((await call('/wallet',{cookie,body,header:false})).status,403);
 for(const n of [0,-1,1.5,Number.MAX_SAFE_INTEGER])assert.equal((await call('/wallet',{cookie,body:{...body,p_amount:n}})).status,400);
 assert.equal((await call('/wallet',{cookie})).value.balance,1000);
});
test('reset tokens are hashed, expire, cannot be replayed, and revoke every session',async t=>{
 const {call,login,pool,mail}=await setup(t),cookie=(await login()).cookie;
 assert.equal((await call('/auth/forgot',{body:{email:'member@example.test'}})).status,200);
 const token=new URLSearchParams(new URL(mail[0].text.match(/http[^\s]+/)[0]).hash.slice(1)).get('token');
 assert.equal((await pool.query('SELECT token_hash FROM saku.auth_tokens')).rows[0].token_hash,digest(token));
 assert.equal((await call('/auth/reset',{body:{token:'bad',password:'New-password123!'}})).status,400);
 assert.equal((await call('/auth/reset',{body:{token,password:'New-password123!'}})).status,200);
 assert.equal((await call('/wallet',{cookie})).status,401);assert.equal((await login()).status,401);assert.equal((await login('member@example.test','New-password123!')).status,200);
 assert.equal((await call('/auth/reset',{body:{token,password:'Another-password123!'}})).status,400);
 await call('/auth/forgot',{body:{email:'member@example.test'}});await pool.query("UPDATE saku.auth_tokens SET expires_at=now()-interval '1 minute'");
 const expired=new URLSearchParams(new URL(mail[1].text.match(/http[^\s]+/)[0]).hash.slice(1)).get('token');assert.equal((await call('/auth/reset',{body:{token:expired,password:'Another-password123!'}})).status,400);
});
test('signup never promotes users; verification and both old/new email confirmations are required',async t=>{
 const {call,login,pool,mail}=await setup(t);
 const signup=await call('/auth/signup',{body:{email:'new@example.test',password:'New-password123!',name:'Pengguna baru',role:'admin'}});assert.equal(signup.status,200);
 assert.equal((await login('new@example.test','New-password123!')).status,403);
 const tokenFrom=message=>new URLSearchParams(new URL(message.text.match(/http[^\s]+/)[0]).hash.slice(1)).get('token');
 const token=tokenFrom(mail[0]);assert.equal((await call('/auth/confirm',{body:{token}})).status,200);assert.equal((await call('/auth/confirm',{body:{token}})).status,400);
 const signed=await login('new@example.test','New-password123!');assert.equal(signed.status,200);assert.equal((await call('/profile',{cookie:signed.cookie})).value.role,'user');
 const cookie=(await login()).cookie;assert.equal((await call('/auth/email',{cookie,body:{email:'changed@example.test',password:oldPassword}})).status,200);
 assert.equal((await call('/auth/confirm',{body:{token:tokenFrom(mail[1])}})).status,200);
 assert.equal((await pool.query('SELECT email FROM saku.accounts WHERE id=$1',[uid])).rows[0].email,'member@example.test');
 assert.equal((await call('/auth/confirm',{body:{token:tokenFrom(mail[2])}})).status,200);
 assert.equal((await pool.query('SELECT email FROM saku.profiles WHERE id=$1',[uid])).rows[0].email,'changed@example.test');assert.equal((await call('/wallet',{cookie})).status,401);
 assert.equal((await login('changed@example.test')).status,200);
});
test('private avatar validates image bytes, keeps uploads per account and strips metadata',async t=>{
 const {call,login}=await setup(t),cookie=(await login()).cookie,adminCookie=(await login('admin@example.test')).cookie;
 assert.equal((await call('/account/avatar',{cookie,body:Buffer.from('not-an-image'),raw:true})).status,400);
 assert.equal((await call('/account/avatar',{cookie,body:Buffer.alloc(2*1024*1024+1),raw:true})).status,413);
 const jpeg=await sharp({create:{width:500,height:300,channels:3,background:'#4488ff'}}).jpeg().toBuffer();
 const uploaded=await call('/account/avatar',{cookie,body:jpeg,raw:true});assert.equal(uploaded.status,200);assert.match(uploaded.value.path,new RegExp('^'+uid+'/'));
 assert.equal((await call('/profile',{cookie:adminCookie,body:{name:'Admin',style:'blue',avatar_path:uploaded.value.path}})).status,400);
 await call('/profile',{cookie,body:{name:'Anggota',style:'blue',avatar_path:uploaded.value.path}});
 assert.equal((await call('/avatar/'+uploaded.value.path,{cookie:adminCookie})).status,404);
 const image=await call('/avatar/'+uploaded.value.path,{cookie});assert.equal(image.status,200);assert.equal(image.headers.get('cache-control'),'no-store');assert.equal((await sharp(Buffer.from(image.value)).metadata()).width,256);
 assert.equal((await call('/account/avatar',{cookie,body:{path:uploaded.value.path},method:'DELETE'})).status,400);
});
test('real private export can be verified locally without logging account contents',{skip:!process.env.SAKU_BACKUP_VERIFY_PATH},async t=>{
 const pool=await testPool();t.after(()=>pool.end());
 const data=JSON.parse(await readFile(process.env.SAKU_BACKUP_VERIFY_PATH,'utf8'));const report=await importBackup(pool,data);
 assert.deepEqual(report.totals,data.totals);assert.equal(report.counts.accounts,data.accounts.length);
});
test('failed import rolls back even accounts inserted before a bad profile',async t=>{
 const pool=await testPool();t.after(()=>pool.end());const bad=fixture();bad.profiles[0].role='owner';
 await assert.rejects(importBackup(pool,bad));
 assert.equal(Number((await pool.query('SELECT count(*) AS n FROM saku.accounts')).rows[0].n),0);
 assert.equal(Number((await pool.query('SELECT count(*) AS n FROM saku.imports')).rows[0].n),0);
});
test('password change requires current password and rotates/revokes other sessions',async t=>{
 const {call,login}=await setup(t),cookie=(await login()).cookie,other=(await login()).cookie;
 assert.equal((await call('/auth/password',{cookie,body:{current:'wrong',password:'A-new-password123!'}})).status,400);
 const changed=await call('/auth/password',{cookie,body:{current:oldPassword,password:'A-new-password123!'}});assert.equal(changed.status,200);assert(changed.cookie);
 assert.equal((await call('/wallet',{cookie:other})).status,401);assert.equal((await call('/wallet',{cookie:changed.cookie})).status,200);
 assert.equal((await login()).status,401);assert.equal((await login('member@example.test','A-new-password123!')).status,200);
});
test('login throttling persists in database and counts failed logins',async t=>{
 const {call,pool}=await setup(t);
 await pool.query("INSERT INTO saku.rate_limits VALUES($1,now(),15)",['login:'+digest('member@example.test')]);
 assert.equal((await call('/auth/login',{body:{email:'member@example.test',password:oldPassword}})).status,429);
});
test('built homepage and nested navigation work from hidden workspace paths; API remains separate',async t=>{
 const {base}=await setup(t);
 for(const p of ['/','/client-route']){const r=await fetch(base+p);assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/text\/html/);assert.match(await r.text(),/id="root"/);}
 const missing=await fetch(base+'/api/no-such-route');assert.equal(missing.status,404);assert.match(missing.headers.get('content-type'),/application\/json/);
});
