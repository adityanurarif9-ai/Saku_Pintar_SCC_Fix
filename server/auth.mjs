import {Router} from 'express';
import {transaction} from './db.mjs';
import {opaque,digest,fail,emailAddress,passwordInput,hashPassword,verifyPassword,limit,text} from './security.mjs';
const COOKIE='saku_session';
export function cookieToken(req){const value=req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith(COOKIE+'='))?.slice(COOKIE.length+1);return value&&/^[A-Za-z0-9_-]{43}$/.test(value)?value:null;}
export function cookie(res,token,secure){res.cookie(COOKIE,token,{httpOnly:true,secure,sameSite:'strict',path:'/',maxAge:token?14*86400000:0});}
export function publicSession(user){return {user:{id:user.id,email:user.email},access_token:'cookie-session'};}
export function authMiddleware(pool){return async(req,res,next)=>{
 const token=cookieToken(req);if(!token)fail('Login diperlukan.',401,'invalid_session');
 const {rows}=await pool.query(`SELECT p.*,a.email_confirmed_at FROM saku.sessions s JOIN saku.accounts a ON a.id=s.user_id JOIN saku.profiles p ON p.id=a.id WHERE s.token_hash=$1 AND s.expires_at>now() AND (a.banned_until IS NULL OR a.banned_until<=now()) AND a.email_confirmed_at IS NOT NULL`,[digest(token)]);
 if(!rows[0])fail('Sesi berakhir. Masuk kembali.',401,'invalid_session');req.user=rows[0];next();
};}
export const admin=(req,res,next)=>{if(req.user.role!=='admin')fail('Akses admin diperlukan.',403);next();};
async function newSession(db,res,id,secure){const token=opaque();await db.query("INSERT INTO saku.sessions VALUES($1,$2,now()+interval '14 days')",[digest(token),id]);cookie(res,token,secure);}
async function authToken(db,id,kind,payload={}){const token=opaque();await db.query("INSERT INTO saku.auth_tokens VALUES($1,$2,$3,$4,now()+interval '1 hour')",[digest(token),id,kind,JSON.stringify(payload)]);return token;}
export function authRoutes({pool,appUrl,secure,mailer}){
 const router=Router(),auth=authMiddleware(pool);
 const link=(kind,token)=>`${appUrl}/#action=${kind}&token=${encodeURIComponent(token)}`;
 async function deliver(to,kind,token){if(!mailer)fail('Layanan email belum dikonfigurasi.',503,'email_address_not_authorized');await mailer({to,subject:kind==='reset'?'Atur ulang password SakuPintar':'Konfirmasi email SakuPintar',text:`Buka tautan berikut untuk ${kind==='reset'?'mengatur ulang password':'mengonfirmasi alamat email'} SakuPintar:\n${link(kind,token)}\n\nTautan berlaku 1 jam. Abaikan jika kamu tidak meminta ini.`});}
 router.use(async(req,res,next)=>{if(req.method!=='GET')await limit(pool,'auth-ip:'+digest(req.ip||''),60,900);next();});
 router.get('/session',async(req,res)=>{
  const token=cookieToken(req);if(!token)return res.json({session:null});
  const {rows}=await pool.query(`SELECT a.id,a.email FROM saku.sessions s JOIN saku.accounts a ON a.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.email_confirmed_at IS NOT NULL AND (a.banned_until IS NULL OR a.banned_until<=now())`,[digest(token)]);
  res.json({session:rows[0]?publicSession(rows[0]):null});
 });
 router.post('/login',async(req,res)=>{
  const email=emailAddress(req.body.email),password=req.body.password;
  await limit(pool,'login:'+digest(email),15,900);
  const user=await transaction(pool,async db=>{
   const user=(await db.query('SELECT * FROM saku.accounts WHERE lower(email)=$1 FOR UPDATE',[email])).rows[0];
   const valid=await verifyPassword(password,user?.encrypted_password||'$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy');
   if(!user||!valid||(user.banned_until&&new Date(user.banned_until)>new Date()))fail('Email atau password belum cocok.',401,'invalid_credentials');
   if(!user.email_confirmed_at)fail('Konfirmasi email diperlukan.',403,'email_not_confirmed');
   // Account lock makes reset/password changes and session issuance atomic.
   const old=cookieToken(req);if(old)await db.query('DELETE FROM saku.sessions WHERE token_hash=$1',[digest(old)]);await newSession(db,res,user.id,secure);return user;
  });
  res.json({session:publicSession(user)});
 });
 router.post('/logout',async(req,res)=>{const token=cookieToken(req);if(token)await pool.query('DELETE FROM saku.sessions WHERE token_hash=$1',[digest(token)]);cookie(res,'',secure);res.json({});});
 router.post('/signup',async(req,res)=>{
  if(!mailer)fail('Layanan email belum dikonfigurasi.',503,'email_address_not_authorized');
  const email=emailAddress(req.body.email),name=text(req.body.name,1,60),hash=await hashPassword(req.body.password);
  await limit(pool,'mail:'+digest(email),3,3600);
  const token=await transaction(pool,async db=>{
   if((await db.query('SELECT maintenance FROM saku.saku_app_settings WHERE singleton FOR SHARE')).rows[0].maintenance)fail('Maintenance sedang berlangsung.',503);
   await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['signup:'+email]);
   let user=(await db.query('SELECT * FROM saku.accounts WHERE lower(email)=$1',[email])).rows[0];
   if(user?.email_confirmed_at)return null;
   if(!user){user=(await db.query('INSERT INTO saku.accounts(email,encrypted_password) VALUES($1,$2) RETURNING id',[email,hash])).rows[0];await db.query('INSERT INTO saku.profiles(id,email,display_name) VALUES($1,$2,$3)',[user.id,email,name]);await db.query('INSERT INTO saku.wallet_accounts(user_id) VALUES($1)',[user.id]);}
   await db.query("DELETE FROM saku.auth_tokens WHERE user_id=$1 AND kind='verify'",[user.id]);return authToken(db,user.id,'verify');
  });
  if(token)await deliver(email,'verify',token);res.json({session:null});
 });
 for(const [route,kind] of [['forgot','reset'],['resend','verify']])router.post('/'+route,async(req,res)=>{
  if(!mailer)fail('Layanan email belum dikonfigurasi.',503,'email_address_not_authorized');
  const email=emailAddress(req.body.email);await limit(pool,'mail:'+digest(email),3,3600);
  const user=(await pool.query('SELECT id,email_confirmed_at FROM saku.accounts WHERE lower(email)=$1',[email])).rows[0];
  if(user&&(kind==='reset'||!user.email_confirmed_at)){
   const token=await transaction(pool,async db=>{await db.query('SELECT id FROM saku.accounts WHERE id=$1 FOR UPDATE',[user.id]);await db.query('DELETE FROM saku.auth_tokens WHERE user_id=$1 AND kind=$2',[user.id,kind]);return authToken(db,user.id,kind);});await deliver(email,kind,token);
  }
  res.json({});
 });
 router.post('/confirm',async(req,res)=>{
  if(typeof req.body.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(req.body.token))fail('Tautan tidak valid atau kedaluwarsa.',400,'invalid_token');
  const result=await transaction(pool,async db=>{
   const token=(await db.query('SELECT * FROM saku.auth_tokens WHERE token_hash=$1 AND expires_at>now() FOR UPDATE',[digest(req.body.token)])).rows[0];
   if(!token||token.kind==='reset')fail('Tautan tidak valid atau kedaluwarsa.',400,'invalid_token');
   await db.query('SELECT id FROM saku.accounts WHERE id=$1 FOR UPDATE',[token.user_id]);
   if(token.kind==='verify'){await db.query('UPDATE saku.accounts SET email_confirmed_at=coalesce(email_confirmed_at,now()),updated_at=now() WHERE id=$1',[token.user_id]);}
   else if(['email_old','email_new'].includes(token.kind)){
    const request=(await db.query('SELECT * FROM saku.email_changes WHERE id=$1 AND user_id=$2 AND expires_at>now() FOR UPDATE',[token.payload.request_id,token.user_id])).rows[0];
    if(!request)fail('Tautan tidak valid atau kedaluwarsa.',400,'invalid_token');
    const old=token.kind==='email_old'||request.old_confirmed,next=token.kind==='email_new'||request.new_confirmed;
    await db.query('UPDATE saku.email_changes SET old_confirmed=$1,new_confirmed=$2 WHERE id=$3',[old,next,request.id]);
    if(old&&next){await db.query('UPDATE saku.accounts SET email=$1,updated_at=now() WHERE id=$2',[request.email,token.user_id]);await db.query('UPDATE saku.profiles SET email=$1 WHERE id=$2',[request.email,token.user_id]);await db.query('DELETE FROM saku.sessions WHERE user_id=$1',[token.user_id]);await db.query('DELETE FROM saku.email_changes WHERE user_id=$1',[token.user_id]);}
   }else fail('Tautan tidak valid.',400,'invalid_token');
   await db.query('DELETE FROM saku.auth_tokens WHERE token_hash=$1',[token.token_hash]);return {confirmed:true};
  });res.json(result);
 });
 router.post('/reset',async(req,res)=>{
  if(typeof req.body.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(req.body.token))fail('Tautan tidak valid atau kedaluwarsa.',400,'invalid_token');
  const hash=await hashPassword(req.body.password);
  await transaction(pool,async db=>{
   const token=(await db.query("SELECT * FROM saku.auth_tokens WHERE token_hash=$1 AND kind='reset' AND expires_at>now() FOR UPDATE",[digest(req.body.token)])).rows[0];
   if(!token)fail('Tautan tidak valid atau kedaluwarsa.',400,'invalid_token');
   await db.query('UPDATE saku.accounts SET encrypted_password=$1,updated_at=now() WHERE id=$2',[hash,token.user_id]);
   await db.query('DELETE FROM saku.sessions WHERE user_id=$1',[token.user_id]);await db.query('DELETE FROM saku.auth_tokens WHERE user_id=$1',[token.user_id]);await db.query('DELETE FROM saku.email_changes WHERE user_id=$1',[token.user_id]);
  });cookie(res,'',secure);res.json({});
 });
 router.post('/password',auth,async(req,res)=>{
  await limit(pool,'password:'+req.user.id,10,900);
  passwordInput(req.body.password);
  await transaction(pool,async db=>{
   const user=(await db.query('SELECT encrypted_password FROM saku.accounts WHERE id=$1 FOR UPDATE',[req.user.id])).rows[0];
   if(!await verifyPassword(req.body.current,user.encrypted_password))fail('Password saat ini belum benar.',400,'invalid_credentials');
   if(await verifyPassword(req.body.password,user.encrypted_password))fail('Gunakan password berbeda.',400,'same_password');
   await db.query('UPDATE saku.accounts SET encrypted_password=$1,updated_at=now() WHERE id=$2',[await hashPassword(req.body.password),req.user.id]);
   await db.query('DELETE FROM saku.sessions WHERE user_id=$1',[req.user.id]);await db.query('DELETE FROM saku.auth_tokens WHERE user_id=$1',[req.user.id]);await db.query('DELETE FROM saku.email_changes WHERE user_id=$1',[req.user.id]);
   await newSession(db,res,req.user.id,secure);
  });res.json({});
 });
 router.post('/email',auth,async(req,res)=>{
  if(!mailer)fail('Layanan email belum dikonfigurasi.',503,'email_address_not_authorized');
  const email=emailAddress(req.body.email);if(email===req.user.email.toLowerCase())fail('Email baru masih sama.');
  await limit(pool,'mail:'+digest(req.user.email),3,3600);
  const tokens=await transaction(pool,async db=>{
   const user=(await db.query('SELECT * FROM saku.accounts WHERE id=$1 FOR UPDATE',[req.user.id])).rows[0];
   if(!await verifyPassword(req.body.password,user.encrypted_password))fail('Password saat ini belum benar.',400,'invalid_credentials');
   await db.query('DELETE FROM saku.email_changes WHERE user_id=$1',[req.user.id]);await db.query("DELETE FROM saku.auth_tokens WHERE user_id=$1 AND kind IN ('email_old','email_new')",[req.user.id]);
   const request=(await db.query("INSERT INTO saku.email_changes(user_id,email,expires_at) VALUES($1,$2,now()+interval '1 hour') RETURNING id",[req.user.id,email])).rows[0];
   return [await authToken(db,req.user.id,'email_old',{request_id:request.id}),await authToken(db,req.user.id,'email_new',{request_id:request.id})];
  });await deliver(req.user.email,'email_old',tokens[0]);await deliver(email,'email_new',tokens[1]);res.json({});
 });
 return router;
}
