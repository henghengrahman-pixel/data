'use strict';
const http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),{promisify}=require('node:util');
const {mutex}=require('./lib/mutex');
const {open,seed,now}=require('./lib/db'),{createStorage,sha}=require('./lib/storage'),{createWorker,slug}=require('./lib/worker'),V=require('./lib/views');
const random=()=>crypto.randomBytes(32).toString('base64url'),id=()=>crypto.randomUUID(),scrypt=promisify(crypto.scrypt);
const BASE='/TogeNagoya',API='/api/v1';
const eq=(a,b)=>{const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return x.length===y.length&&crypto.timingSafeEqual(x,y)};
class HttpError extends Error{constructor(status,message){super(message);this.status=status}}
function required(s,name,min=1,max=200){s=String(s??'').trim();if(s.length<min||s.length>max)throw new HttpError(400,name+' tidak valid');return s}
const int=(v,def=0,min=0,max=100000)=>{if(v==null||v==='')return def;let n=Number(v);if(!Number.isInteger(n)||n<min||n>max)throw new HttpError(400,'Angka tidak valid');return n};
const active=v=>v==='1'?1:0;
const uid=s=>{if(!/^[a-f0-9-]{36}$/.test(String(s)))throw new HttpError(400,'ID tidak valid');return s};
const limit=(v,d=50,max=100)=>int(v,d,1,max),offset=v=>int(v,0,0,1000000);
function config(e=process.env){
 const test=e.NODE_ENV==='test'&&e.TEST_DATABASE==='sqlite';
 const c={test,sqlite:e.SQLITE_PATH||':memory:',database:e.DATABASE_URL,port:Number(e.PORT||8080),session:e.SESSION_SECRET,owner:e.ADMIN_USERNAME||'owner',password:e.ADMIN_PASSWORD,storage:e.STORAGE_DRIVER||'s3',volume:e.STORAGE_PATH||'/data/master',endpoint:e.S3_ENDPOINT,bucket:e.S3_BUCKET,region:e.S3_REGION||'auto',access:e.S3_ACCESS_KEY_ID,secret:e.S3_SECRET_ACCESS_KEY,token:e.S3_SESSION_TOKEN,python:e.PYTHON_BIN||'python3',secure:!test,origin:e.ADMIN_ORIGIN||'',apiLimit:Number(e.API_RATE_LIMIT||1200)};
 if(!test&&!c.database)throw Error('DATABASE_URL wajib diisi');
 if(!c.session||c.session.length<32)throw Error('SESSION_SECRET minimal 32 karakter');
 if(!/^[a-zA-Z0-9_.-]{3,50}$/.test(c.owner))throw Error('ADMIN_USERNAME tidak valid');
 if(!['s3','volume'].includes(c.storage))throw Error('STORAGE_DRIVER harus s3 atau volume');
 if(c.storage==='s3'&&![c.endpoint,c.bucket,c.access,c.secret].every(Boolean))throw Error('Variabel S3 belum lengkap');
 if(!Number.isInteger(c.apiLimit)||c.apiLimit<60||c.apiLimit>10000)throw Error('API_RATE_LIMIT 60–10000');
 if(c.origin){const u=new URL(c.origin);if(u.origin!==c.origin||(!test&&u.protocol!=='https:'))throw Error('ADMIN_ORIGIN harus origin HTTPS tanpa slash');}
 return c;
}
async function hashPass(p){const salt=crypto.randomBytes(16).toString('hex');return salt+':'+Buffer.from(await scrypt(p,salt,64)).toString('hex')}
async function checkPass(p,hash){if(typeof p!=='string'||p.length>128)return false;const [salt,h]=hash.split(':');return eq(Buffer.from(await scrypt(p,salt,64)).toString('hex'),h)}
async function readBody(req,max){const n=Number(req.headers['content-length']||0);if(n>max)throw new HttpError(413,'File terlalu besar');let a=[],size=0;for await(const chunk of req){size+=chunk.length;if(size>max){req.destroy();throw new HttpError(413,'File terlalu besar')}a.push(chunk)}return Buffer.concat(a)}
async function form(req){if(!(req.headers['content-type']||'').startsWith('application/x-www-form-urlencoded'))throw new HttpError(415,'Format form tidak didukung');return Object.fromEntries(new URLSearchParams((await readBody(req,65536)).toString()))}
function cookie(req,key){return (req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(key+'='))?.slice(key.length+1)||''}
function setCookie(res,name,val,age,c){res.setHeader('Set-Cookie',name+'='+val+'; Path='+BASE+'/; HttpOnly; SameSite=Strict; Max-Age='+age+(c.secure?'; Secure':''))}
function send(res,status,body,type='text/html; charset=utf-8'){res.statusCode=status;res.setHeader('Content-Type',type);res.end(body)}
function json(res,status,obj){send(res,status,JSON.stringify(obj),'application/json; charset=utf-8')}
function redirect(res,loc){res.statusCode=303;res.setHeader('Location',loc);res.end()}
function headers(res){for(const [k,v] of Object.entries({'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=()','Content-Security-Policy':"default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'","Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"}))res.setHeader(k,v)}
function domain(v){let s=required(v,'Domain',3,253);try{const u=new URL(s.includes('://')?s:'https://'+s);if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.search||u.hash||u.port)throw Error();return u.hostname.toLowerCase()}catch{throw new HttpError(400,'Domain harus berupa hostname, tanpa path')}}
const patterns=['pragmatic','standard','none'];
function validPattern(v){if(!patterns.includes(v))throw new HttpError(400,'Format pola tidak valid');return v}
const label=v=>['','HOT','TOP','NEW'].includes(v)?v:'';
const rate=new Map();function rateOK(key,max,window=60000){let t=Date.now(),r=rate.get(key);if(!r||r.end<t){r={n:0,end:t+window};rate.set(key,r)}r.n++;return r.n<=max}
async function createApp(c){
 const db=await open(c),storage=createStorage(c);await storage.init();await storage.health();await seed(db);
 if(!await db.one("SELECT id FROM admins WHERE role='owner'")){
  if(!c.password||c.password.length<12||c.password.length>128)throw Error('ADMIN_PASSWORD awal minimal 12 dan maksimal 128 karakter');
  await db.q('INSERT INTO admins(id,username,pass,role,created) VALUES($1,$2,$3,$4,$5)',[id(),c.owner.toLowerCase(),await hashPass(c.password),'owner',now()]);
 }
 const assetLock=mutex();const worker=createWorker(db,storage,c,assetLock);await worker.start();
 let uploading=0,maintenance=false;
 const audit=(usr,msg)=>db.q('INSERT INTO audit(id,actor,action,created) VALUES($1,$2,$3,$4)',[id(),usr.username,msg,now()]);
 const apiLog=(site,p,status)=>db.q('INSERT INTO api_logs(id,website_id,path,status,created) VALUES($1,$2,$3,$4,$5)',[id(),site,p.slice(0,160),status,now()]);
 const timer=setInterval(async()=>{if(maintenance)return;maintenance=true;try{const t=Date.now();for(let [k,v] of rate)if(v.end<t)rate.delete(k);await db.q('DELETE FROM sessions WHERE expires<$1',[now()]);await db.q('DELETE FROM api_logs WHERE created<$1',[new Date(t-30*86400000).toISOString()]);}catch(e){console.error('Maintenance:',e.message)}finally{maintenance=false}},60000);timer.unref();
 const sessionKey=t=>crypto.createHmac('sha256',c.session).update(t).digest('hex');
 async function session(req){const token=cookie(req,'toge_session');if(!/^[A-Za-z0-9_-]{40,50}$/.test(token))return null;return db.one('SELECT a.id,a.username,a.role,s.csrf,s.id AS session_id FROM sessions s JOIN admins a ON a.id=s.admin_id WHERE s.id=$1 AND s.expires>$2 AND a.active=1',[sessionKey(token),now()]);}
 function csrf(req,user,f){if(!eq(req.headers['x-csrf-token']||f?.csrf,user.csrf))throw new HttpError(403,'Token keamanan tidak valid')}
 function owner(user){if(user.role!=='owner')throw new HttpError(403,'Khusus Owner')}
 function checkOrigin(req){if(req.headers['sec-fetch-site']==='cross-site')throw new HttpError(403,'Permintaan lintas situs ditolak');if(c.origin&&req.headers.origin&&req.headers.origin!==c.origin)throw new HttpError(403,'Origin tidak valid')}
 const pList=()=>db.all('SELECT p.*,a.id AS image_id,(SELECT COUNT(*) FROM games g WHERE g.provider_id=p.id) AS game_count FROM providers p LEFT JOIN assets a ON a.id=p.asset_id ORDER BY p.position,p.name');
 function imageInfo(row){return row.asset_id?{id:row.asset_id,path:API+'/images/'+row.asset_id+'.webp',etag:row.image_hash||null}:null}
 async function page(which,u,url,message='',extra={}){
  const o={...extra};o.settings=Object.fromEntries((await db.all('SELECT * FROM settings')).map(x=>[x.key,x.value]));const q=url.searchParams,off=offset(q.get('offset')),size=50;o.offset=off;o.q=(q.get('q')||'').slice(0,100);o.provider=q.get('provider')||'';
  if(which==='dashboard'){for(const t of ['providers','games','assets','websites','api_keys','jobs'])o[t]=Number((await db.one('SELECT COUNT(*) AS n FROM '+t)).n);o.bytes=Number((await db.one('SELECT COALESCE(SUM(bytes),0) AS n FROM assets')).n);o.recent=await db.all('SELECT * FROM jobs ORDER BY created DESC LIMIT 8');}
  if(['providers','games','images'].includes(which))o.providers=await pList();
  if(which==='games'){let like='%'+o.q.toLowerCase()+'%';o.items=await db.all("SELECT g.*,p.name AS provider_name FROM games g JOIN providers p ON p.id=g.provider_id WHERE ($1='' OR g.provider_id=$1) AND (LOWER(g.name) LIKE $2 OR g.slug LIKE $2) ORDER BY p.position,g.position,g.name,g.id LIMIT $3 OFFSET $4",[o.provider,like,size+1,off]);}
  if(which==='images'){o.jobs=await db.all('SELECT j.*,p.name AS provider_name FROM jobs j JOIN providers p ON p.id=j.provider_id ORDER BY j.created DESC LIMIT 30');o.items=await db.all('SELECT * FROM assets WHERE LOWER(name) LIKE $1 ORDER BY created DESC,id LIMIT $2 OFFSET $3',['%'+o.q.toLowerCase()+'%',size+1,off]);}
  if(which==='websites'||which==='keys'){o.websites=await db.all('SELECT * FROM websites ORDER BY name');}
  if(which==='keys')o.keys=await db.all('SELECT k.id,k.website_id,k.label,k.prefix,k.active,k.created,k.used_at,w.name AS website_name FROM api_keys k JOIN websites w ON w.id=k.website_id ORDER BY k.created DESC LIMIT 200');
  if(which==='storage'){o.stats=await db.one('SELECT COUNT(*) AS n,COALESCE(SUM(bytes),0) AS bytes FROM assets');o.unused=await db.all('SELECT a.* FROM assets a WHERE NOT EXISTS(SELECT 1 FROM providers p WHERE p.asset_id=a.id) AND NOT EXISTS(SELECT 1 FROM games g WHERE g.asset_id=a.id) ORDER BY created DESC LIMIT 50');o.mode=storage.mode;}
  if(which==='logs')o.logs=await db.all('SELECT l.*,w.name AS website FROM api_logs l LEFT JOIN websites w ON w.id=l.website_id ORDER BY l.created DESC LIMIT $1 OFFSET $2',[51,off]);
  if(which==='admins')o.admins=await db.all('SELECT id,username,role,active,created FROM admins ORDER BY created');
  if(which==='settings'){o.audit=await db.all('SELECT * FROM audit ORDER BY created DESC LIMIT 30');}
  return V.page(which,u,o,message);
 }
 async function handleAPI(req,res,url){
  let site=null,code=500,shouldLog=true;try{
   const peer=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',').pop().trim();if(!rateOK('api-ip:'+peer,c.apiLimit*4)){shouldLog=false;res.setHeader('Retry-After','60');throw new HttpError(429,'Rate limit exceeded')}
   if(req.method!=='GET')throw new HttpError(405,'Read-only API');
   const raw=req.headers.authorization?.match(/^Bearer (tmi_[A-Za-z0-9_-]{40,80})$/)?.[1]||req.headers['x-api-key'];
   if(typeof raw!=='string'||!/^tmi_[A-Za-z0-9_-]{40,80}$/.test(raw))throw new HttpError(401,'API key required');
   const k=await db.one('SELECT k.id,k.website_id FROM api_keys k JOIN websites w ON w.id=k.website_id WHERE k.hash=$1 AND k.active=1 AND w.active=1',[sha(raw)]);
   if(!k)throw new HttpError(401,'Invalid API key');site=k.website_id;
   if(!rateOK('api:'+k.id,c.apiLimit)){res.setHeader('Retry-After','60');throw new HttpError(429,'Rate limit exceeded')}
   // At most one last-used update per minute per key.
   await db.q('UPDATE api_keys SET used_at=$1 WHERE id=$2 AND (used_at IS NULL OR used_at<$3)',[now(),k.id,new Date(Date.now()-60000).toISOString()]);
   const p=url.pathname;
   if(p===API+'/providers'){
    const rows=await db.all('SELECT p.*,a.hash AS image_hash FROM providers p LEFT JOIN assets a ON a.id=p.asset_id WHERE p.active=1 ORDER BY p.position,p.name');
    code=200;res.setHeader('Cache-Control','private, max-age=60');json(res,200,{data:rows.map(p=>({id:p.id,slug:p.slug,name:p.name,pattern:p.pattern,position:p.position,image:imageInfo(p)}))});
   }else if(p===API+'/games'){
    const q=url.searchParams;const provider=q.get('provider')||'',size=limit(q.get('limit'),60,100),off=offset(q.get('offset'));const query='%'+(q.get('q')||'').slice(0,100).toLowerCase()+'%';
    const rows=await db.all("SELECT g.*,p.slug AS provider_slug,p.pattern,a.hash AS image_hash FROM games g JOIN providers p ON p.id=g.provider_id LEFT JOIN assets a ON a.id=g.asset_id WHERE g.active=1 AND p.active=1 AND ($1='' OR p.slug=$1 OR p.id=$1) AND LOWER(g.name) LIKE $2 ORDER BY p.position,g.position,g.id LIMIT $3 OFFSET $4",[provider,query,size+1,off]);
    code=200;res.setHeader('Cache-Control','private, max-age=60');json(res,200,{data:rows.slice(0,size).map(g=>({id:g.id,code:g.slug,name:g.name,provider:g.provider_slug,pattern:g.pattern,label:g.label,position:g.position,image:imageInfo(g)})),nextOffset:rows.length>size?off+size:null});
   }else if(/^\/api\/v1\/images\/[a-f0-9-]{36}\.webp$/.test(p)){
    const asset=await db.one('SELECT * FROM assets WHERE id=$1 AND (EXISTS(SELECT 1 FROM providers p WHERE p.asset_id=assets.id AND p.active=1) OR EXISTS(SELECT 1 FROM games g JOIN providers p ON p.id=g.provider_id WHERE g.asset_id=assets.id AND g.active=1 AND p.active=1))',[p.split('/').pop().slice(0,-5)]);
    if(!asset)throw new HttpError(404,'Image not found');const etag='"'+asset.hash+'"';res.setHeader('ETag',etag);res.setHeader('Cache-Control','private, max-age=86400, immutable');if(req.headers['if-none-match']===etag){code=304;res.writeHead(304);res.end()}else{const bytes=await storage.get(asset.object_key);code=200;send(res,200,bytes,'image/webp')}
   }else throw new HttpError(404,'API route not found');
  }catch(e){code=e.status||500;if(code===500)console.error('API:',e.message);if(!res.headersSent)json(res,code,{error:code===500?'Internal server error':e.message});}
  finally{if(shouldLog)await apiLog(site,[API+'/providers',API+'/games'].includes(url.pathname)?url.pathname:/^\/api\/v1\/images\/[a-f0-9-]{36}\.webp$/.test(url.pathname)?API+'/images/:id':'/api/v1/unknown',code).catch(e=>console.error('API log:',e.message));}
 }
 async function mutate(req,res,u,which,url){
  checkOrigin(req);
  if(which==='upload'){
   csrf(req,u);if(uploading>=2)throw new HttpError(429,'Upload sedang sibuk, coba lagi');
   const provider=uid(url.searchParams.get('provider')),kind=url.searchParams.get('kind')||'game',filename=required(url.searchParams.get('filename'),'Nama file',1,180);
   if(!['game','provider'].includes(kind)||!/\.(zip|png|jpe?g|webp|gif|bmp|avif|tiff?)$/i.test(filename)||/[\/\\\x00-\x1f]/.test(filename))throw new HttpError(400,'Format file tidak didukung');
   if(kind==='provider'&&/\.zip$/i.test(filename))throw new HttpError(400,'Logo provider tidak bisa ZIP');
   if(!await db.one('SELECT id FROM providers WHERE id=$1',[provider]))throw new HttpError(404,'Provider tidak ditemukan');
   uploading++;try{const bytes=await readBody(req,/\.zip$/i.test(filename)?80*1024*1024:20*1024*1024);if(!bytes.length)throw new HttpError(400,'File kosong');const job=id(),key='staging/'+job;await storage.put(key,bytes);try{await db.q("INSERT INTO jobs(id,provider_id,kind,filename,object_key,status,created,updated) VALUES($1,$2,$3,$4,$5,'queued',$6,$6)",[job,provider,kind,filename,key,now()]);}catch(e){await storage.del(key).catch(()=>{});throw e}json(res,202,{id:job,status:'queued'});}finally{uploading--;}return;
  }
  const f=await form(req);csrf(req,u,f);const op=f.op;
  if(which==='logout'){await db.q('DELETE FROM sessions WHERE id=$1',[u.session_id]);setCookie(res,'toge_session','',0,c);return redirect(res,BASE+'/login')}
  if(which==='providers'){
   if(op==='save'){let name=required(f.name,'Nama',1,100),s=slug(f.slug||name),pattern=validPattern(f.pattern),pos=int(f.position),asset=f.asset_id?uid(f.asset_id):null;
    if(asset&&!await db.one('SELECT id FROM assets WHERE id=$1',[asset]))throw new HttpError(400,'Gambar tidak ditemukan');
    if(f.id)await db.q('UPDATE providers SET name=$1,slug=$2,pattern=$3,position=$4,active=$5,asset_id=$6 WHERE id=$7',[name,s,pattern,pos,active(f.active),asset,uid(f.id)]);
    else await db.q('INSERT INTO providers(id,name,slug,pattern,position,active,asset_id,created) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id(),name,s,pattern,pos,active(f.active),asset,now()]);
   }else if(op==='delete'){let v=uid(f.id);if(await db.one('SELECT id FROM games WHERE provider_id=$1 LIMIT 1',[v])||await db.one('SELECT id FROM jobs WHERE provider_id=$1 LIMIT 1',[v]))throw new HttpError(409,'Provider masih memiliki game atau riwayat upload. Nonaktifkan saja.');await db.q('DELETE FROM providers WHERE id=$1',[v]);}
   else throw new HttpError(400,'Aksi tidak valid');
  }else if(which==='games'){
   if(op==='save'){let provider=uid(f.provider_id),name=required(f.name,'Nama game',1,150),s=slug(f.slug||name),pos=int(f.position),asset=f.asset_id?uid(f.asset_id):null;
    if(asset&&!await db.one('SELECT id FROM assets WHERE id=$1',[asset]))throw new HttpError(400,'Gambar tidak ditemukan');
    if(f.id)await db.q('UPDATE games SET provider_id=$1,name=$2,slug=$3,position=$4,active=$5,label=$6,asset_id=$7 WHERE id=$8',[provider,name,s,pos,active(f.active),label(f.label),asset,uid(f.id)]);
    else await db.q('INSERT INTO games(id,provider_id,name,slug,position,active,label,asset_id,created) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id(),provider,name,s,pos,active(f.active),label(f.label),asset,now()]);
   }else if(op==='delete')await db.q('DELETE FROM games WHERE id=$1',[uid(f.id)]);else throw new HttpError(400,'Aksi tidak valid');
  }else if(which==='images'){
   let job=await db.one('SELECT * FROM jobs WHERE id=$1',[uid(f.id)]);if(!job)throw new HttpError(404,'Upload tidak ditemukan');if(!['failed','partial','done'].includes(job.status))throw new HttpError(409,'Upload masih berjalan');
   if(op==='retry'){if(job.status==='done')throw new HttpError(400,'Upload sudah selesai');await db.q("UPDATE jobs SET status='queued',updated=$1 WHERE id=$2",[now(),job.id]);}
   else if(op==='delete'){await storage.del(job.object_key);await db.q('DELETE FROM jobs WHERE id=$1',[job.id]);}else throw new HttpError(400,'Aksi tidak valid');
  }else if(which==='websites'){owner(u);
   if(op==='save'){let n=required(f.name,'Nama website',1,100),d=domain(f.domain);if(f.id)await db.q('UPDATE websites SET name=$1,domain=$2,active=$3 WHERE id=$4',[n,d,active(f.active),uid(f.id)]);else await db.q('INSERT INTO websites(id,name,domain,active,created) VALUES($1,$2,$3,$4,$5)',[id(),n,d,active(f.active),now()]);}
   else if(op==='delete')await db.q('DELETE FROM websites WHERE id=$1',[uid(f.id)]);else throw new HttpError(400,'Aksi tidak valid');
  }else if(which==='keys'){owner(u);
   if(op==='generate'||op==='rotate'){let website=uid(f.website_id),name=required(f.label,'Label',1,100),key='tmi_'+random(),keyId=id();
    if(op==='rotate'){const old=await db.one('SELECT * FROM api_keys WHERE id=$1 AND website_id=$2',[uid(f.id),website]);if(!old)throw new HttpError(404,'API key tidak ditemukan');await db.q('UPDATE api_keys SET hash=$1,prefix=$2,label=$3,active=1,used_at=NULL WHERE id=$4',[sha(key),key.slice(0,12),name,old.id]);}
    else await db.q('INSERT INTO api_keys(id,website_id,label,prefix,hash,created) VALUES($1,$2,$3,$4,$5,$6)',[keyId,website,name,key.slice(0,12),sha(key),now()]);
    await audit(u,'API key '+op);return send(res,200,await page('keys',u,url,'API key hanya ditampilkan sekali',{newKey:key}));
   }else if(op==='revoke')await db.q('UPDATE api_keys SET active=0 WHERE id=$1',[uid(f.id)]);
   else if(op==='delete')await db.q('DELETE FROM api_keys WHERE id=$1',[uid(f.id)]);
   else throw new HttpError(400,'Aksi tidak valid');
  }else if(which==='storage'){owner(u);
   if(op==='health'){await storage.health();await audit(u,'Storage connection test');return send(res,200,await page('storage',u,url,'Storage berhasil ditulis, dibaca dan dihapus.'))}
   if(op==='delete'){
    if(await db.one("SELECT id FROM jobs WHERE status IN ('queued','running') LIMIT 1"))throw new HttpError(409,'Tunggu upload selesai sebelum menghapus gambar');
    const a=await db.one('SELECT * FROM assets WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM games WHERE asset_id=assets.id) AND NOT EXISTS(SELECT 1 FROM providers WHERE asset_id=assets.id)',[uid(f.id)]);
    if(!a)throw new HttpError(409,'Gambar sedang digunakan atau tidak ditemukan');await storage.del(a.object_key);await db.q('DELETE FROM assets WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM games WHERE asset_id=assets.id) AND NOT EXISTS(SELECT 1 FROM providers WHERE asset_id=assets.id)',[a.id]);
   }else throw new HttpError(400,'Aksi tidak valid');
  }else if(which==='admins'){owner(u);
   if(op==='add'){let user=required(f.username,'Username',3,50).toLowerCase();if(!/^[a-z0-9_.-]+$/.test(user))throw new HttpError(400,'Username tidak valid');await db.q("INSERT INTO admins(id,username,pass,role,created) VALUES($1,$2,$3,'editor',$4)",[id(),user,await hashPass(required(f.password,'Password',12,128)),now()]);}
   else if(op==='disable'||op==='enable'||op==='delete'||op==='reset'){const a=await db.one("SELECT * FROM admins WHERE id=$1 AND role='editor'",[uid(f.id)]);if(!a)throw new HttpError(400,'Owner tidak dapat diubah dari menu ini');
    if(op==='delete')await db.q('DELETE FROM admins WHERE id=$1',[a.id]);
    else if(op==='reset')await db.q('UPDATE admins SET pass=$1 WHERE id=$2',[await hashPass(required(f.password,'Password',12,128)),a.id]);
    else await db.q('UPDATE admins SET active=$1 WHERE id=$2',[op==='enable'?1:0,a.id]);await db.q('DELETE FROM sessions WHERE admin_id=$1',[a.id]);
   }else throw new HttpError(400,'Aksi tidak valid');
  }else if(which==='settings'){
   if(op==='password'){let a=await db.one('SELECT pass FROM admins WHERE id=$1',[u.id]);if(!await checkPass(f.current,a.pass))throw new HttpError(400,'Password lama salah');await db.q('UPDATE admins SET pass=$1 WHERE id=$2',[await hashPass(required(f.password,'Password baru',12,128)),u.id]);await db.q('DELETE FROM sessions WHERE admin_id=$1',[u.id]);setCookie(res,'toge_session','',0,c);return redirect(res,BASE+'/login')}
   owner(u);if(op!=='save')throw new HttpError(400,'Aksi tidak valid');await db.q("INSERT INTO settings(key,value) VALUES('site_name',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[required(f.site_name,'Nama panel',1,100)]);
  }else throw new HttpError(404,'Menu tidak ditemukan');
  await audit(u,which+': '+op);redirect(res,BASE+'/'+which+'?saved=1');
 }
 async function handler(req,res){headers(res);if(c.secure)res.setHeader('Strict-Transport-Security','max-age=31536000');let u,which;let url;
  try{
   url=new URL(req.url,'http://local');const p=url.pathname;
   if(p==='/healthz'&&req.method==='GET'){await db.one('SELECT 1 AS ok');return json(res,200,{ok:true})}
   if(p===BASE)return redirect(res,BASE+'/');
   if(p==='/')return redirect(res,BASE+'/');
   if(p.startsWith(API+'/'))return await handleAPI(req,res,url);
   if(!p.startsWith(BASE+'/'))throw new HttpError(404,'Tidak ditemukan');
   if(p.startsWith(BASE+'/static/')){const filename=p.split('/').pop();const types={'admin.css':'text/css; charset=utf-8','admin.js':'application/javascript; charset=utf-8','toge-logo.webp':'image/webp','favicon.png':'image/png'};if(req.method!=='GET'||!types[filename])throw new HttpError(404,'Tidak ditemukan');res.setHeader('Cache-Control','public, max-age=3600');return send(res,200,await fs.readFile(path.join(__dirname,'public',filename)),types[filename])}
   if(p===BASE+'/login'){
    if(req.method==='GET'){if(await session(req))return redirect(res,BASE+'/');const token=random();setCookie(res,'toge_login',token,600,c);return send(res,200,V.login(token))}
    if(req.method!=='POST')throw new HttpError(405,'Method tidak diizinkan');
    checkOrigin(req);const f=await form(req);if(!eq(f.csrf,cookie(req,'toge_login'))||!f.csrf)throw new HttpError(403,'Token login tidak valid');
    const name=String(f.username||'').toLowerCase().trim().slice(0,50);const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',').pop().trim();if(!rateOK('login:'+ip,20,600000)||!rateOK('account:'+name,10,600000))throw new HttpError(429,'Terlalu banyak percobaan, tunggu 10 menit');
    const a=await db.one('SELECT * FROM admins WHERE username=$1 AND active=1',[name]);
    if(!a||!await checkPass(f.password,a.pass)){const token=random();setCookie(res,'toge_login',token,600,c);return send(res,401,V.login(token,'Username atau password salah'));}
    const token=random();await db.q('INSERT INTO sessions(id,admin_id,csrf,expires) VALUES($1,$2,$3,$4)',[sessionKey(token),a.id,random(),new Date(Date.now()+12*3600000).toISOString()]);setCookie(res,'toge_session',token,43200,c);return redirect(res,BASE+'/');
   }
   u=await session(req);if(!u){if(req.method==='POST'||p.startsWith(BASE+'/json/'))return json(res,401,{error:'Login diperlukan'});return redirect(res,BASE+'/login')}
   if(p.startsWith(BASE+'/asset/')&&req.method==='GET'){const a=await db.one('SELECT * FROM assets WHERE id=$1',[uid(p.split('/').pop())]);if(!a)throw new HttpError(404,'Gambar tidak ditemukan');return send(res,200,await storage.get(a.object_key),'image/webp')}
   if(p===BASE+'/json/jobs'&&req.method==='GET')return json(res,200,{jobs:await db.all('SELECT id,status,total,done,failed,filename,errors,updated FROM jobs ORDER BY created DESC LIMIT 30')});
   which=p.slice(BASE.length+1)||'dashboard';if(req.method==='POST')return await (which==='upload'?mutate(req,res,u,which,url):assetLock(()=>mutate(req,res,u,which,url)));
   if(req.method!=='GET')throw new HttpError(405,'Method tidak diizinkan');
   if(!V.menus.some(m=>m[0]===which))throw new HttpError(404,'Menu tidak ditemukan');
   if(['keys','websites','storage','admins','logs'].includes(which))owner(u);
   return send(res,200,await page(which,u,url,url.searchParams.has('saved')?'Perubahan tersimpan.':''));
  }catch(e){const status=e.status||(['23505','23503','23514'].includes(e.code)||String(e.code).startsWith('SQLITE_CONSTRAINT')?409:500);if(status===500)console.error(e.stack);const message=status===500?'Terjadi kesalahan server. Cek log Railway.':status===409&&!e.status?'Data sudah ada atau sedang digunakan.':e.message;
   if(!res.headersSent){if(which==='upload'||url?.pathname.startsWith(API+'/'))json(res,status,{error:message});else send(res,status,V.error(message,u));}
  }
 }
 const server=http.createServer(handler);server.requestTimeout=120000;server.headersTimeout=15000;
 return{server,db,storage,worker,async close(){clearInterval(timer);await worker.stop();await new Promise(r=>server.close(r));await db.close()}};
}
if(require.main===module){(async()=>{const c=config();const app=await createApp(c);app.server.listen(c.port,'0.0.0.0',()=>console.log('TOGE MASTER IMAGE listening on '+c.port));let stopping=false;for(const s of ['SIGTERM','SIGINT'])process.on(s,async()=>{if(stopping)return;stopping=true;await app.close();process.exit(0)})})().catch(e=>{console.error('Startup:',e.message);process.exit(1)})}
module.exports={createApp,config,hashPass,checkPass};
