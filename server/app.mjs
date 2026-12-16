import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import {mkdir,readFile,writeFile,unlink,access} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {authRoutes,authMiddleware,admin} from './auth.mjs';
import {fail,text,limit} from './security.mjs';
import {snapshot,mutate} from './wallet.mjs';
const ownedPath=(value,id)=>typeof value==='string'&&value.startsWith(id+'/')&&/^[a-f0-9-]{36}\/[a-f0-9-]{36}\.jpg$/i.test(value);
export function createApp({pool,appUrl,secure=true,mailer=null,mediaDir=path.resolve('.local-data/avatars'),distDir=path.resolve('dist'),trustProxyHops=0}){
 const origin=new URL(appUrl).origin;
 const app=express();app.disable('x-powered-by');app.set('trust proxy',trustProxyHops);
 app.use(helmet({contentSecurityPolicy:{directives:{'connect-src':["'self'"],'img-src':["'self'",'data:','blob:'],'upgrade-insecure-requests':secure?[]:null}},strictTransportSecurity:secure?undefined:false}));
 app.use('/api',(req,res,next)=>{
  res.set('Cache-Control','no-store');res.set('Referrer-Policy','no-referrer');
  if(!['GET','HEAD','OPTIONS'].includes(req.method)&&(req.get('origin')!==origin||req.get('X-Saku-Request')!=='1'))fail('Permintaan tidak diizinkan.',403,'invalid_origin');
  next();
 });
 app.use(express.json({limit:'32kb'}));
 app.get('/api/health',async(req,res)=>{await pool.query('SELECT singleton FROM saku.saku_app_settings LIMIT 1');res.json({status:'ready'});});
 app.use('/api/auth',authRoutes({pool,appUrl:origin,secure,mailer}));
 app.get('/api/status',async(req,res)=>res.json((await pool.query('SELECT maintenance,message,updated_at FROM saku.saku_app_settings WHERE singleton')).rows[0]));
 const auth=authMiddleware(pool);
 app.get('/api/profile',auth,(req,res)=>{const {email_confirmed_at,...profile}=req.user;res.json(profile);});
 app.get('/api/wallet',auth,async(req,res)=>res.json(await snapshot(pool,req.user.id)));
 app.post('/api/wallet',auth,async(req,res)=>{await limit(pool,'wallet:'+req.user.id,120,60);res.json(await mutate(pool,req.user,req.body));});
 app.get('/api/admin/members',auth,admin,async(req,res)=>res.json((await pool.query('SELECT id,display_name,email,role,created_at FROM saku.profiles ORDER BY created_at DESC')).rows));
 app.post('/api/admin/maintenance',auth,admin,async(req,res)=>{
  if(typeof req.body.enabled!=='boolean')fail('Pengaturan tidak valid.');const message=text(req.body.message,1,240);
  res.json((await pool.query('UPDATE saku.saku_app_settings SET maintenance=$1,message=$2,updated_at=now() WHERE singleton RETURNING maintenance,message,updated_at',[req.body.enabled,message])).rows[0]);
 });
 app.post('/api/profile',auth,async(req,res)=>{
  const name=text(req.body.name,1,60,'Nama harus 1 sampai 60 karakter.'),style=req.body.style,photo=req.body.avatar_path;
  if(!['blue','green','purple','peach'].includes(style))fail('Pilih avatar yang tersedia.');
  if(photo!==null&&!ownedPath(photo,req.user.id))fail('Foto profil tidak valid.');
  if(photo&&photo!==req.user.avatar_path)try{await access(path.join(mediaDir,photo));}catch{fail('Foto belum berhasil diunggah.');}
  // Role and ID never come from the request body.
  const {rows}=await pool.query('UPDATE saku.profiles SET display_name=$1,avatar_style=$2,avatar_path=$3 WHERE id=$4 RETURNING *',[name,style,photo,req.user.id]);res.json(rows[0]);
 });
 app.post('/api/account/avatar',auth,express.raw({type:['image/jpeg','image/png','image/webp'],limit:'2mb'}),async(req,res)=>{
  await limit(pool,'avatar:'+req.user.id,20,3600);if(!Buffer.isBuffer(req.body)||!req.body.length)fail('Foto tidak valid.');
  let image;try{const input=sharp(req.body,{limitInputPixels:20000000});const meta=await input.metadata();if(!['jpeg','png','webp'].includes(meta.format)||meta.pages>1)fail('Foto tidak valid.');image=await input.rotate().resize(256,256,{fit:'cover'}).jpeg({quality:85}).toBuffer();}catch{fail('Foto tidak valid.');}
  const folder=path.join(mediaDir,req.user.id);await mkdir(folder,{recursive:true,mode:0o700});const name=randomUUID()+'.jpg';await writeFile(path.join(folder,name),image,{flag:'wx',mode:0o600});res.json({path:req.user.id+'/'+name});
 });
 app.delete('/api/account/avatar',auth,async(req,res)=>{
  const value=req.body.path;if(!ownedPath(value,req.user.id)||value===req.user.avatar_path)fail('Foto tidak dapat dihapus.');
  await unlink(path.join(mediaDir,value)).catch(error=>{if(error.code!=='ENOENT')throw error;});res.json({});
 });
 app.get('/api/avatar/:owner/:file',auth,async(req,res)=>{
  const value=req.params.owner+'/'+req.params.file;if(!ownedPath(value,req.user.id))fail('Foto tidak ditemukan.',404);
  let bytes;try{bytes=await readFile(path.join(mediaDir,value));}catch{fail('Foto tidak ditemukan.',404);}res.type('image/jpeg').send(bytes);
 });
 app.use('/api',(req,res)=>res.status(404).json({error:{message:'Endpoint tidak ditemukan.',code:'not_found'}}));
 app.use(express.static(distDir,{index:false,setHeaders(res,file){res.setHeader('Cache-Control',/[/\\]assets[/\\]/.test(file)?'public, max-age=31536000, immutable':'no-cache');}}));
 app.use((req,res,next)=>{if(req.method!=='GET')return next();res.set('Cache-Control','no-store');res.sendFile('index.html',{root:distDir},error=>{if(error)next(error);});});
 app.use((error,req,res,next)=>{
  const status=error.status||(['23505'].includes(error.code)?409:500);
  if(status>=500&&!error.publicError)console.error('API failure:',/^[A-Z0-9_]+$/.test(error.code||'')?error.code:'internal_error');
  res.status(status).json({error:{message:error.publicError?error.message:status===413?'Ukuran berkas terlalu besar.':'Permintaan belum berhasil. Coba lagi.',code:error.publicError?error.code:status===413?'file_too_large':'request_failed'}});
 });
 return app;
}
