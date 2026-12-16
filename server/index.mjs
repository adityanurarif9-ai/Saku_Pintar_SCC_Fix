import {database} from './db.mjs';
import {createApp} from './app.mjs';
import nodemailer from 'nodemailer';
const production=process.env.NODE_ENV==='production';
const appUrl=process.env.APP_URL||(production?'':'http://localhost:5173');
const parsedUrl=appUrl?new URL(appUrl):null;
if(!parsedUrl||parsedUrl.pathname!=='/'||parsedUrl.username||parsedUrl.password||parsedUrl.search||parsedUrl.hash||!['http:','https:'].includes(parsedUrl.protocol)||(production&&parsedUrl.protocol!=='https:'))throw new Error('APP_URL harus URL utama HTTPS aplikasi (tanpa subpath).');
const secure=production||new URL(appUrl).protocol==='https:';
const trustProxyHops=Number(process.env.TRUST_PROXY_HOPS||0);
if(![0,1,2].includes(trustProxyHops))throw new Error('TRUST_PROXY_HOPS harus 0, 1, atau 2.');
const pool=database(process.env.DATABASE_URL);
let mailer=null;
if(process.env.SMTP_HOST){
 if(!process.env.SMTP_FROM||!process.env.SMTP_USER||!process.env.SMTP_PASSWORD)throw new Error('Lengkapi SMTP_FROM, SMTP_USER, dan SMTP_PASSWORD.');
 const transport=nodemailer.createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT||465),secure:process.env.SMTP_SECURE!=='false',requireTLS:true,auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD},tls:{minVersion:'TLSv1.2'},connectionTimeout:10000,socketTimeout:20000});
 mailer=message=>transport.sendMail({from:process.env.SMTP_FROM,...message});
}else console.warn('SMTP belum dikonfigurasi: login lama tetap tersedia; daftar dan pemulihan email belum tersedia.');
const server=createApp({pool,appUrl,secure,mailer,mediaDir:process.env.MEDIA_DIR,trustProxyHops}).listen(Number(process.env.PORT||3000),'0.0.0.0',()=>console.log('SakuPintar API siap.'));
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{server.close(async()=>{await pool.end();process.exit(0);});setTimeout(()=>process.exit(1),25000).unref();});
