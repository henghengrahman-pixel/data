'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process'),http=require('node:http'),crypto=require('node:crypto');
const {createApp,config}=require('../server'),{createStorage}=require('../lib/storage');
const B='/TogeNagoya', A='/api/v1';
async function fixture(t,opts={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tmi-test-'));
 const c=config({NODE_ENV:'test',TEST_DATABASE:'sqlite',SQLITE_PATH:path.join(dir,'db.sqlite'),STORAGE_DRIVER:'volume',STORAGE_PATH:path.join(dir,'data'),SESSION_SECRET:'test-'.repeat(9),ADMIN_PASSWORD:'Test-owner-12345',...opts});
 const app=await createApp(c);await new Promise(r=>app.server.listen(0,'127.0.0.1',r));let root='http://127.0.0.1:'+app.server.address().port;
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true})});
 let cookie='',csrf='';
 const request=(url,o={})=>fetch(root+url,{...o,redirect:'manual',headers:{...(cookie?{cookie}:{}),...o.headers}});
 async function login(username='owner',password='Test-owner-12345'){let r=await request(B+'/login');assert.equal(r.status,200);cookie=r.headers.get('set-cookie').split(';')[0];let text=await r.text();let token=text.match(/name="csrf" value="([^"]+)"/)[1];r=await request(B+'/login',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username,password,csrf:token})});assert.equal(r.status,303);cookie=r.headers.get('set-cookie').split(';')[0];r=await request(B+'/');text=await r.text();csrf=text.match(/data-csrf="([^"]+)"/)[1];}
 async function post(p,data,include=true){return request(B+'/'+p,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...data,...(include?{csrf}:{})})})}
 async function upload(provider,filename,bytes,kind='game'){return request(B+'/upload?'+new URLSearchParams({provider,filename,kind}),{method:'POST',headers:{'X-CSRF-Token':csrf,'Content-Type':'application/octet-stream'},body:bytes})}
 async function wait(job){for(let i=0;i<150;i++){let j=await app.db.one('SELECT * FROM jobs WHERE id=$1',[job]);if(j&&['done','failed','partial'].includes(j.status))return j;await new Promise(r=>setTimeout(r,100));}throw Error('Job timeout')}
 // Generate synthetic fixture artwork only.
 execFileSync('python3',['-c','from PIL import Image;import sys,zipfile,io; b=io.BytesIO();Image.new("RGB",(1400,800),"navy").save(b,"PNG"); raw=b.getvalue();open(sys.argv[1]+"/image.png","wb").write(raw);z=zipfile.ZipFile(sys.argv[1]+"/batch.zip","w");z.writestr("folder/First_Game.png",raw);z.writestr("0002.png",raw);z.writestr("bad.png",b"corrupt");z.writestr("games.csv","file,name,code\\nfolder/First_Game.png,First Game Custom,custom-001\\n");z.close()',dir]);
 return{app,dir,root,request,login,post,upload,wait,get cookie(){return cookie},get csrf(){return csrf},set cookie(v){cookie=v}};
}
test('production config fails closed',()=>{assert.throws(()=>config({}),/DATABASE_URL/);assert.throws(()=>config({DATABASE_URL:'postgres://x',SESSION_SECRET:'short'}),/SESSION_SECRET/);assert.throws(()=>config({DATABASE_URL:'postgres://x',SESSION_SECRET:'x'.repeat(32)}),/S3/)});
test('login, ten menu routes, providers, secure upload and batch pipeline, catalogue and revocation',async t=>{
 const f=await fixture(t);let r=await f.request(B+'/');assert.equal(r.status,303);assert.equal((await f.request(A+'/providers')).status,401);await f.login();
 for(const route of ['','providers','games','images','websites','keys','storage','logs','admins','settings']){r=await f.request(B+'/'+route);assert.equal(r.status,200,route);assert.match(await r.text(),/TOGE MASTER IMAGE/)}
 assert.equal((await f.post('providers',{op:'save',name:'Bad',pattern:'standard',active:'1'},false)).status,403);
 r=await f.post('providers',{op:'save',name:'Test Provider',slug:'test-provider',pattern:'standard',position:'10',active:'1'});assert.equal(r.status,303);
 const p=await f.app.db.one("SELECT * FROM providers WHERE slug='test-provider'");
 const raw=await fs.readFile(path.join(f.dir,'image.png'));
 r=await f.upload(p.id,'demo_game.png',raw);assert.equal(r.status,202,await r.clone().text());let job=await f.wait((await r.json()).id);assert.equal(job.status,'done',JSON.stringify(job));
 let g=await f.app.db.one('SELECT * FROM games WHERE provider_id=$1',[p.id]);assert.equal(g.name,'Demo Game');let asset=await f.app.db.one('SELECT * FROM assets WHERE id=$1',[g.asset_id]);assert.equal(asset.width,900);assert.equal(asset.height,514);let b=await f.app.storage.get(asset.object_key);assert.equal(b.subarray(8,12).toString(),'WEBP');
 r=await f.upload(p.id,'batch.zip',await fs.readFile(path.join(f.dir,'batch.zip')));assert.equal(r.status,202);job=await f.wait((await r.json()).id);assert.equal(job.status,'partial',JSON.stringify(job));assert.equal(job.done,2);assert.equal(job.failed,1);
 assert.equal(Number((await f.app.db.one('SELECT COUNT(*) AS n FROM assets')).n),1);assert.equal(Number((await f.app.db.one('SELECT COUNT(*) AS n FROM games WHERE provider_id=$1',[p.id])).n),3);assert.ok(await f.app.db.one("SELECT * FROM games WHERE slug='custom-001'"));
 r=await f.post('images',{op:'retry',id:job.id});assert.equal(r.status,303);job=await f.wait(job.id);assert.equal(job.done,2);assert.equal(Number((await f.app.db.one('SELECT COUNT(*) AS n FROM games WHERE provider_id=$1',[p.id])).n),3);
 r=await f.upload(p.id,'logo.png',raw,'provider');assert.equal(r.status,202);assert.equal((await f.wait((await r.json()).id)).status,'done');
 assert.equal((await f.post('storage',{op:'delete',id:asset.id})).status,409);
 assert.equal((await f.post('storage',{op:'health'})).status,200);
 assert.equal((await f.post('websites',{op:'save',name:'Website A',domain:'test.example',active:'1'})).status,303);
 const site=await f.app.db.one('SELECT * FROM websites WHERE domain=$1',['test.example']);
 r=await f.post('keys',{op:'generate',website_id:site.id,label:'backend'});assert.equal(r.status,200);const key=(await r.text()).match(/id="secret-key">(tmi_[^<]+)</)[1];
 const api=(route,key2=key,opts={})=>f.request(A+route,{...opts,headers:{Authorization:'Bearer '+key2,...opts.headers}});
 r=await api('/providers');assert.equal(r.status,200);assert.ok((await r.json()).data.some(x=>x.slug==='test-provider'&&x.image));
 r=await api('/games?provider=test-provider&limit=1');let list=await r.json();assert.equal(list.data.length,1);assert.equal(list.nextOffset,1);
 r=await api('/games?provider=test-provider&offset=1&limit=2');assert.equal((await r.json()).data.length,2);
 r=await api('/images/'+asset.id+'.webp');assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'image/webp');const tag=r.headers.get('etag');assert.deepEqual(Buffer.from(await r.arrayBuffer()),b);
 r=await api('/images/'+asset.id+'.webp',key,{headers:{'If-None-Match':tag}});assert.equal(r.status,304);
 assert.equal((await api('/games',key,{method:'POST'})).status,405);
 assert.equal((await api('/games','tmi_'+'x'.repeat(43))).status,401);
 const k=await f.app.db.one('SELECT * FROM api_keys WHERE website_id=$1',[site.id]);assert.ok(!k.hash.includes(key));assert.ok(!(await (await f.request(B+'/keys')).text()).includes(key));
 r=await f.post('keys',{op:'rotate',id:k.id,website_id:site.id,label:'backend'});const key2=(await r.text()).match(/id="secret-key">(tmi_[^<]+)</)[1];assert.equal((await api('/games')).status,401);assert.equal((await api('/games',key2)).status,200);
 assert.equal((await f.post('websites',{op:'save',id:site.id,name:'Website A',domain:'test.example',active:'0'})).status,303);assert.equal((await api('/games',key2)).status,401);
 assert.equal((await f.post('websites',{op:'save',id:site.id,name:'Website A',domain:'test.example',active:'1'})).status,303);assert.equal((await api('/games',key2)).status,200);assert.equal((await f.post('keys',{op:'revoke',id:k.id})).status,303);assert.equal((await api('/games',key2)).status,401);
 assert.ok((await f.app.db.one('SELECT COUNT(*) AS n FROM api_logs')).n>0);
 r=await f.post('admins',{op:'add',username:'editor',password:'Editor-pass-1234'});assert.equal(r.status,303);await f.post('logout',{op:'logout'});f.cookie='';await f.login('editor','Editor-pass-1234');assert.equal((await f.request(B+'/keys')).status,403);assert.equal((await f.post('keys',{op:'generate',website_id:site.id,label:'forbidden'})).status,403);
 assert.equal((await f.request(B+'/games')).status,200);
 assert.equal((await f.post('providers',{op:'save',name:'Other',pattern:'standard',active:'1'})).status,303);
});
test('S3 driver signs private object requests and round trips with mock endpoint',async t=>{
 const map=new Map(),sha=x=>crypto.createHash('sha256').update(x).digest('hex'),h=(k,v)=>crypto.createHmac('sha256',k).update(v).digest();
 const s=http.createServer(async(req,res)=>{let chunks=[];for await(const c of req)chunks.push(c);let b=Buffer.concat(chunks),a=req.headers.authorization;try{assert.equal(req.headers['x-amz-content-sha256'],sha(b));const [full,cred,signed,sig]=a.match(/^AWS4-HMAC-SHA256 Credential=test-access\/([^,]+), SignedHeaders=([^,]+), Signature=([a-f0-9]+)$/);let canonical=req.method+'\n'+req.url+'\n\n'+signed.split(';').map(x=>x+':'+req.headers[x]+'\n').join('')+'\n'+signed+'\n'+sha(b);const day=cred.split('/')[0],k=h(h(h(h('AWS4test-secret',day),'auto'),'s3'),'aws4_request');assert.equal(h(k,'AWS4-HMAC-SHA256\n'+req.headers['x-amz-date']+'\n'+cred+'\n'+sha(canonical)).toString('hex'),sig);
 if(req.method==='PUT'){map.set(req.url,b);res.end()}else if(req.method==='GET'){if(!map.has(req.url)){res.statusCode=404;res.end()}else res.end(map.get(req.url))}else if(req.method==='DELETE'){map.delete(req.url);res.end()}else{res.statusCode=405;res.end()}
 }catch(e){res.statusCode=403;res.end(e.message)}});
 await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>s.close(r)));
 const st=createStorage({storage:'s3',endpoint:'http://127.0.0.1:'+s.address().port,bucket:'private',region:'auto',access:'test-access',secret:'test-secret',test:true});
 await st.health();assert.equal(map.size,0);await st.put('assets/test.webp',Buffer.from('data'));assert.equal((await st.get('assets/test.webp')).toString(),'data');await st.del('assets/test.webp');await assert.rejects(st.get('assets/test.webp'),/404/);await assert.rejects(st.get('assets/../secret'),/Invalid/);
});
test('persistent job recovery after restart, storage protection and invalid uploads',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tmi-restart-'));
 const c=config({NODE_ENV:'test',TEST_DATABASE:'sqlite',SQLITE_PATH:path.join(dir,'db.sqlite'),STORAGE_DRIVER:'volume',STORAGE_PATH:path.join(dir,'data'),SESSION_SECRET:'restart-'.repeat(6),ADMIN_PASSWORD:'Restart-owner-12345'});
 let app=await createApp(c);await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 t.after(async()=>{if(app)await app.close();await fs.rm(dir,{recursive:true,force:true})});
 const raw=execFileSync('python3',['-c','from PIL import Image;import sys;Image.new("RGB",(32,24),"red").save(sys.stdout.buffer,"PNG")']);
 const provider=await app.db.one("SELECT id FROM providers WHERE slug='pg-soft'"),job=crypto.randomUUID(),key='staging/'+job;
 await app.worker.stop();await app.storage.put(key,raw);let n=new Date().toISOString();await app.db.q("INSERT INTO jobs(id,provider_id,kind,filename,object_key,status,created,updated) VALUES($1,$2,'game','recover.png',$3,'running',$4,$4)",[job,provider.id,key,n]);
 await app.close();app=null;app=await createApp({...c,password:undefined});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 let j;for(let i=0;i<80;i++){j=await app.db.one('SELECT * FROM jobs WHERE id=$1',[job]);if(j.status==='done')break;await new Promise(r=>setTimeout(r,100))}
 assert.equal(j.status,'done');const g=await app.db.one("SELECT * FROM games WHERE slug='recover'");assert.ok(g.asset_id);
 const root='http://127.0.0.1:'+app.server.address().port;
 assert.equal((await fetch(root+A+'/images/'+g.asset_id+'.webp')).status,401);
 assert.equal((await fetch(root+B+'/asset/'+g.asset_id,{redirect:'manual'})).status,303);
 assert.equal((await fetch(root+B+'/upload?filename=x.png',{method:'POST',body:raw})).status,401);
 assert.equal((await fetch(root+'/assets/'+g.asset_id+'.webp',{redirect:'manual'})).status,404);
 assert.equal((await fetch(root+'/healthz')).status,200);
});
test('API rate limit and login CSRF rejection',async t=>{
 const f=await fixture(t,{API_RATE_LIMIT:'60'});let r=await f.request(B+'/login',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'owner',password:'Test-owner-12345'})});assert.equal(r.status,403);
 const site=crypto.randomUUID(),kid=crypto.randomUUID(),key='tmi_'+crypto.randomBytes(32).toString('base64url'),now=new Date().toISOString(),hash=crypto.createHash('sha256').update(key).digest('hex');
 await f.app.db.q("INSERT INTO websites(id,name,domain,created) VALUES($1,$2,$3,$4)",[site,'Rate Test','rate.example',now]);
 await f.app.db.q("INSERT INTO api_keys(id,website_id,label,prefix,hash,created) VALUES($1,$2,$3,$4,$5,$6)",[kid,site,'Rate',key.slice(0,12),hash,now]);
 for(let i=0;i<60;i++){r=await f.request(A+'/providers',{headers:{Authorization:'Bearer '+key}});assert.equal(r.status,200);await r.text()}
 r=await f.request(A+'/providers',{headers:{Authorization:'Bearer '+key}});assert.equal(r.status,429);assert.equal(r.headers.get('retry-after'),'60');
});
