'use strict';
const {randomUUID}=require('node:crypto');
const now=()=>new Date().toISOString();
const schema=[
`CREATE TABLE IF NOT EXISTS admins(id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, pass TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','editor')), active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL)`,
`CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, admin_id TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE, csrf TEXT NOT NULL, expires TEXT NOT NULL)`,
`CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, object_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, created TEXT NOT NULL)`,
`CREATE TABLE IF NOT EXISTS providers(id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, pattern TEXT NOT NULL CHECK(pattern IN ('pragmatic','standard','none')), position INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL, created TEXT NOT NULL)`,
`CREATE TABLE IF NOT EXISTS games(id TEXT PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE RESTRICT, slug TEXT NOT NULL, name TEXT NOT NULL, asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL, label TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, UNIQUE(provider_id,slug))`,
`CREATE TABLE IF NOT EXISTS websites(id TEXT PRIMARY KEY, name TEXT NOT NULL, domain TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL)`,
`CREATE TABLE IF NOT EXISTS api_keys(id TEXT PRIMARY KEY, website_id TEXT NOT NULL REFERENCES websites(id) ON DELETE CASCADE, label TEXT NOT NULL, prefix TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, used_at TEXT)`,
`CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE RESTRICT, kind TEXT NOT NULL, filename TEXT NOT NULL, object_key TEXT NOT NULL, status TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, errors TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL, updated TEXT NOT NULL)`,
`CREATE TABLE IF NOT EXISTS api_logs(id TEXT PRIMARY KEY, website_id TEXT, path TEXT NOT NULL, status INTEGER NOT NULL, created TEXT NOT NULL)`,
`CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
`CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, created TEXT NOT NULL)`,
`CREATE INDEX IF NOT EXISTS game_provider_index ON games(provider_id,active,position,id)`,
`CREATE INDEX IF NOT EXISTS log_created_index ON api_logs(created)`,
`CREATE INDEX IF NOT EXISTS job_status_index ON jobs(status,created)`,
`CREATE INDEX IF NOT EXISTS session_expiry_index ON sessions(expires)`
];
async function open(config){
 let db;
 if(config.test){
  const {DatabaseSync}=require('node:sqlite');const conn=new DatabaseSync(config.sqlite);
  conn.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
  const run=(sql,args=[])=>{let vals=[];const s=sql.replace(/\$(\d+)/g,(_,n)=>{vals.push(args[Number(n)-1]);return '?'});const stmt=conn.prepare(s);return /^\s*(SELECT|WITH|PRAGMA)/i.test(s)?{rows:stmt.all(...vals)}:{rowCount:Number(stmt.run(...vals).changes),rows:[]}};
  db={q:async(s,a)=>run(s,a),close:async()=>conn.close(),lockWorker:async()=>()=>{}};
 }else{
  const {Pool}=require('pg');const pool=new Pool({connectionString:config.database,max:8,connectionTimeoutMillis:10000,idleTimeoutMillis:30000});pool.on('error',e=>console.error('Database pool:',e.message));db={q:(s,a)=>pool.query(s,a),close:()=>pool.end(),async lockWorker(){const client=await pool.connect();let locked=false;try{locked=(await client.query('SELECT pg_try_advisory_lock(1414352197) AS locked')).rows[0].locked;if(!locked){client.release();return null}const lost=()=>{console.error('Worker database lock lost; restarting');process.exit(1)};client.on('error',lost);return async()=>{client.removeListener('error',lost);try{await client.query('SELECT pg_advisory_unlock(1414352197)')}finally{client.release()}}}catch(e){client.release(true);throw e}}};
 }
 for(const sql of schema)await db.q(sql);
 db.all=async(s,a)=>(await db.q(s,a)).rows;
 db.one=async(s,a)=>(await db.all(s,a))[0];
 return db;
}
const providers=[['idn-slot','IDN Slot','standard'],['pragmatic-play','Pragmatic Play','pragmatic'],['pg-soft','PG Soft','standard'],['habanero','Habanero','standard'],['gmw','GMW','standard'],['top-trend','Top Trend','standard'],['micro-gaming','Micro Gaming','standard'],['nolimit','Nolimit','standard'],['playstar','Playstar','standard']];
async function seed(db){const mark=await db.one("SELECT value FROM settings WHERE key='initialized'");if(!mark){for(let i=0;i<providers.length;i++){let [slug,name,pattern]=providers[i];await db.q('INSERT INTO providers(id,slug,name,pattern,position,created) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(slug) DO NOTHING',[randomUUID(),slug,name,pattern,i+1,now()]);}await db.q("INSERT INTO settings(key,value) VALUES('initialized','1') ON CONFLICT(key) DO NOTHING");}}
module.exports={open,seed,now};
