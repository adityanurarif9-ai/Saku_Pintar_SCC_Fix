
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {PGlite} from '@electric-sql/pglite';
import bcrypt from 'bcryptjs';
import sharp from 'sharp';
import {createApp} from '../server/app.mjs';
import {importBackup} from '../server/importer.mjs';
import {digest} from '../server/security.mjs';
export const uid='00000000-0000-4000-8000-000000000001',aid='00000000-0000-4000-8000-000000000002';
export const oldPassword='Fixture-old-password!';
export async function testPool(){
 const db=new PGlite();await db.exec("SET TIME ZONE 'UTC'");await db.exec(await readFile(new URL('../server/schema.sql',import.meta.url),'utf8'));
 // PGlite has one connection. Serialize acquired clients; deployed pg.Pool uses real connections and FOR UPDATE.
 let tail=Promise.resolve();
 async function acquire(){let release;const turn=new Promise(r=>{release=r;});const previous=tail;tail=turn;await previous;return release;}
 return {query:async(sql,args)=>{const release=await acquire();try{return await db.query(sql,args);}finally{release();}},connect:async()=>{const release=await acquire();return {query:(sql,args)=>db.query(sql,args),release};},end:()=>db.close()};
}
export function fixture(){
 const created='2026-10-28T00:04:03.496983+00:00',hash=bcrypt.hashSync(oldPassword,4);
 const accounts=[uid,aid].map((id,i)=>({id,email:i?'admin@example.test':'member@example.test',encrypted_password:hash,email_confirmed_at:created,created_at:created,updated_at:created,banned_until:null,is_anonymous:false}));
 return {format:'sakupintar-private-export-v1',project_ref:'muclpkrlxcvfypibjjgz',exported_at:created,accounts,profiles:accounts.map((a,i)=>({id:a.id,display_name:i?'Admin':'Anggota',email:a.email,role:i?'admin':'user',created_at:created,avatar_path:null,avatar_style:'blue'})),wallet_accounts:accounts.map(a=>({user_id:a.id,balance:1000})),wallet_transactions:[],savings_goals:[],saku_app_settings:[{singleton:true,maintenance:false,message:'Maintenance pengujian',updated_at:created}],counts:{accounts:2,profiles:2,wallet_accounts:2,wallet_transactions:0,savings_goals:0,saku_app_settings:1},totals:{balance:2000,income:0,expense:0,transfer:0,savings_saved:0}};
}
export async function setup(t,{port=0,origin='http://saku.test'}={}){
 const pool=await testPool(),backup=fixture(),mail=[];await importBackup(pool,backup);
 const mediaDir=await mkdtemp(path.join(os.tmpdir(),'saku-vps-test-'));
 const app=createApp({pool,appUrl:origin,secure:false,mediaDir,mailer:async message=>mail.push(message)});
 const server=app.listen(port,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{await new Promise(r=>server.close(r));await pool.end();await rm(mediaDir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 async function call(url,{cookie,body,method=body===undefined?'GET':'POST',origin='http://saku.test',header=true,raw=false}={}){
  const response=await fetch(base+'/api'+url,{method,headers:{Origin:origin,...(header?{'X-Saku-Request':'1'}:{}),...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':raw?'image/jpeg':'application/json'})},body:body===undefined?undefined:raw?body:JSON.stringify(body)});
  const value=response.headers.get('content-type')?.includes('application/json')?await response.json():await response.arrayBuffer();
  return {status:response.status,value,cookie:response.headers.get('set-cookie')?.split(';')[0],headers:response.headers};
 }
 async function login(email='member@example.test',password=oldPassword){return call('/auth/login',{body:{email,password}});}
 return {pool,backup,mail,base,call,login};
}
