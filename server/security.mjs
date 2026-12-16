import {randomBytes,createHash,scrypt as derive,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import bcrypt from 'bcryptjs';
const scrypt=promisify(derive);
export const opaque=()=>randomBytes(32).toString('base64url');
export const digest=value=>createHash('sha256').update(value).digest('hex');
export function fail(message,status=400,code='validation_error'){throw Object.assign(new Error(message),{status,code,publicError:true});}
export function emailAddress(value){const s=String(value||'').trim().toLowerCase();if(s.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))fail('Alamat email tidak valid.');return s;}
export function passwordInput(value){if(typeof value!=='string'||value.length<8||value.length>128)fail('Password minimal 8 dan maksimal 128 karakter.',400,'weak_password');return value;}
export async function hashPassword(value){passwordInput(value);const salt=randomBytes(16);const key=await scrypt(value,salt,64,{N:16384,r:8,p:1});return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;}
export async function verifyPassword(value,hash){
 if(typeof value!=='string'||value.length>128||typeof hash!=='string')return false;
 try {
  if(/^\$2[aby]\$/.test(hash))return await bcrypt.compare(value,hash.replace(/^\$2y\$/,'$2b$'));
  const parts=hash.split('$');if(parts.length!==3||parts[0]!=='scrypt'||!/^[a-f0-9]{32}$/.test(parts[1])||!/^[a-f0-9]{128}$/.test(parts[2]))return false;
  const expected=Buffer.from(parts[2],'hex'),actual=await scrypt(value,Buffer.from(parts[1],'hex'),64,{N:16384,r:8,p:1});return timingSafeEqual(expected,actual);
 }catch{return false;}
}
export async function limit(db,key,max,seconds){
 const {rows}=await db.query(`INSERT INTO saku.rate_limits(key,window_start,attempts) VALUES($1,now(),1)
 ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN saku.rate_limits.window_start<now()-($2*interval '1 second') THEN 1 ELSE saku.rate_limits.attempts+1 END,
 window_start=CASE WHEN saku.rate_limits.window_start<now()-($2*interval '1 second') THEN now() ELSE saku.rate_limits.window_start END RETURNING attempts`,[key,seconds]);
 if(rows[0].attempts>max)fail('Permintaan terlalu sering.',429,'over_request_rate_limit');
}
export function text(value,min,max,message='Isian tidak valid.'){if(typeof value!=='string'||value.trim().length<min||value.trim().length>max)fail(message);return value.trim();}
export function dateInput(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)fail('Tanggal tidak valid.');return value;}
export const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
