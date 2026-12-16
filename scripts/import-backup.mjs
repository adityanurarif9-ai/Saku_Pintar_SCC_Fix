import {readFile} from 'node:fs/promises';
import {database} from '../server/db.mjs';
import {importBackup} from '../server/importer.mjs';
const file=process.argv[2];if(!file){console.error('Pemakaian: npm run db:import -- /lokasi-privat/sakupintar-data-PRIVATE.json');process.exit(1);}
const pool=database(process.env.DATABASE_URL);
try{const data=JSON.parse(await readFile(file,'utf8'));const report=await importBackup(pool,data);console.log('Import dan verifikasi berhasil.');console.log(JSON.stringify(report,null,2));}catch(error){console.error('Import dibatalkan:',error.code||error.message);process.exitCode=1;}finally{await pool.end();}
