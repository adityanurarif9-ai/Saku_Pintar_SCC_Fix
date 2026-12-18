// Isolated PostgreSQL engine + the real HTTP routes. No environment database,
// production account, Resend API key, or external email service is used.
import {mock} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {readFile,readdir,mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';

export async function localApp(){
 process.env.NODE_ENV='test';process.env.RESEND_API_KEY='';
 const storage=await mkdtemp(path.join(os.tmpdir(),'saku-local-qa-'));process.env.STORAGE_PATH=storage;
 const db=new PGlite();await db.exec("SET TIME ZONE 'UTC'");
 for(const file of (await readdir('database/migrations')).filter(f=>f.endsWith('.sql')).sort()){
  const sql=(await readFile('database/migrations/'+file,'utf8')).replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;','');await db.exec(sql);
 }
 let tail=Promise.resolve();
 async function acquire(){let release;const turn=new Promise(r=>{release=r;});const previous=tail;tail=turn;await previous;return release;}
 const query=async(sql,args)=>{const result=await db.query(sql,args);return {...result,rowCount:result.rows.length||result.affectedRows||0};};
 const pool={query:async(sql,args)=>{const release=await acquire();try{return await query(sql,args);}finally{release();}},connect:async()=>{const release=await acquire();return {query,release};},on(){}};
 const transaction=async(work)=>{const client=await pool.connect();try{await client.query('BEGIN');const value=await work(client);await client.query('COMMIT');return value;}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}};
 mock.module(new URL('../../backend/src/db.js',import.meta.url).href,{namedExports:{pool,query:pool.query,transaction,closePool:()=>db.close()}});
 const {default:app}=await import('../../backend/src/app.js');
 const password='Local-QA-Password123!';
 async function user(email,name,role='user',verified=true){const id=crypto.randomUUID();await pool.query('INSERT INTO users(id,email,display_name,password_hash,role,email_verified_at) VALUES($1,$2,$3,$4,$5,$6)',[id,email,name,await bcrypt.hash(password,4),role,verified?new Date():null]);await pool.query('INSERT INTO wallet_accounts(user_id) VALUES($1)',[id]);return id;}
 const member=await user('qa-member@example.test','QA Lokal'),admin=await user('qa-admin@example.test','Admin QA','admin'),other=await user('qa-other@example.test','QA Lain');
 return {app,pool,transaction,password,member,admin,other,async close(){await db.close();await rm(storage,{recursive:true,force:true});}};
}
