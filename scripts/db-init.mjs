import {readFile} from 'node:fs/promises';
import {database,transaction} from '../server/db.mjs';
const pool=database(process.env.DATABASE_URL);
try{await transaction(pool,async db=>{
 await db.query("SELECT pg_advisory_xact_lock(hashtext('saku-schema-setup'))");await db.query(await readFile(new URL('../server/schema.sql',import.meta.url),'utf8'));
 const name=process.env.APP_DB_USER,password=process.env.APP_DB_PASSWORD;
 if(name||password){
  if(!/^[a-z][a-z0-9_]{0,40}$/.test(name||'')||!password||password.length<24)throw new Error('Role aplikasi/password tidak valid.');
  const role='"'+name+'"',secret="'"+password.replaceAll("'","''")+"'";
  if(!(await db.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[name])).rows.length)await db.query('CREATE ROLE '+role);
  await db.query('ALTER ROLE '+role+' WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '+secret);
  await db.query('GRANT USAGE ON SCHEMA saku TO '+role);await db.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA saku TO '+role);
 }
});console.log('Schema SakuPintar siap; data yang ada tidak dihapus.');}catch(error){console.error('Setup gagal:',error.code||'configuration_error');process.exitCode=1;}finally{await pool.end();}
