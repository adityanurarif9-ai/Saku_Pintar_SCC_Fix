import pg from 'pg';
export function database(url) {
 if (!url&&!(process.env.PGHOST&&process.env.PGDATABASE&&process.env.PGUSER&&process.env.PGPASSWORD))throw new Error('Isi DATABASE_URL atau PGHOST, PGDATABASE, PGUSER, PGPASSWORD.');
 return new pg.Pool({...url?{connectionString:url}:{},max:10,connectionTimeoutMillis:5000,idleTimeoutMillis:30000});
}
export async function transaction(pool, work) {
 const db=await pool.connect();
 try { await db.query('BEGIN'); const result=await work(db); await db.query('COMMIT'); return result; }
 catch(error){await db.query('ROLLBACK');throw error;} finally{db.release();}
}
