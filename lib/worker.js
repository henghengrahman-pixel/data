'use strict';
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process'),{createInterface}=require('node:readline'),{randomUUID}=require('node:crypto');
const {sha}=require('./storage'),{now}=require('./db');const {mutex}=require('./mutex');
function slug(s){return String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,120)||'image-'+sha(String(s)).slice(0,12)}
function nameFrom(file){return path.basename(file,path.extname(file)).replace(/[_-]+/g,' ').replace(/\s+/g,' ').trim().replace(/\b\w/g,x=>x.toUpperCase()).slice(0,150)||'Game'}
function createWorker(db,storage,c,assetLock=mutex()){
 let busy=false,stopped=false,timer,release=null;
 async function work(){
  if(busy||stopped)return;busy=true;
  try{
   // PostgreSQL session lock prevents duplicate workers during rolling deploys.
   if(!release){release=await db.lockWorker();if(!release)return;await db.q("UPDATE jobs SET status='queued',updated=$1 WHERE status='running'",[now()]);}
   const job=await db.one("SELECT * FROM jobs WHERE status='queued' ORDER BY created,id LIMIT 1");if(!job)return;
   if(!(await db.q("UPDATE jobs SET status='running',updated=$1,total=0,done=0,failed=0,errors='[]' WHERE id=$2 AND status='queued'",[now(),job.id])).rowCount)return;
   let dir,child,killTimer,exit;let errors=[],done=0,failed=0,total=0;const seenCodes=new Set();
   try{
    dir=await fs.mkdtemp(path.join(os.tmpdir(),'toge-'));const input=path.join(dir,'input');
    await fs.writeFile(input,await storage.get(job.object_key));
    child=spawn(c.python,[path.join(__dirname,'process.py'),input,job.filename,dir],{stdio:['ignore','pipe','pipe']});
    let stderr='';child.stderr.on('data',b=>{stderr=(stderr+b.toString()).slice(-2048)});
    exit=new Promise(resolve=>{child.once('error',e=>resolve({error:e}));child.once('close',(code,signal)=>resolve({code,signal}))});
    killTimer=setTimeout(()=>child.kill('SIGKILL'),1800000);
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
    for await(const line of lines){
     const rec=JSON.parse(line);
     if(Number.isInteger(rec.total)){total=rec.total;await db.q('UPDATE jobs SET total=$1,updated=$2 WHERE id=$3',[total,now(),job.id]);continue}
     try{
      if(rec.error)throw Error(rec.error);
      if(job.kind==='provider'&&total!==1)throw Error('Logo provider hanya menerima satu gambar');
      const code=slug(rec.code||path.basename(rec.file,path.extname(rec.file)));if(job.kind==='game'&&seenCodes.has(code))throw Error('Kode game duplikat dalam ZIP: '+code);seenCodes.add(code);
      await assetLock(async()=>{
       const data=await fs.readFile(path.join(dir,rec.out));const hash=sha(data),key='assets/'+hash+'.webp';let a=await db.one('SELECT * FROM assets WHERE hash=$1',[hash]);
       if(!a){await storage.put(key,data);await db.q('INSERT INTO assets(id,hash,object_key,name,bytes,width,height,created) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(hash) DO NOTHING',[randomUUID(),hash,key,rec.file.slice(0,180),data.length,rec.width,rec.height,now()]);a=await db.one('SELECT * FROM assets WHERE hash=$1',[hash]);}
       if(job.kind==='provider')await db.q('UPDATE providers SET asset_id=$1 WHERE id=$2',[a.id,job.provider_id]);
       else{
        const name=(rec.name||nameFrom(rec.file)).slice(0,150);
        await db.q('INSERT INTO games(id,provider_id,slug,name,asset_id,created) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(provider_id,slug) DO UPDATE SET asset_id=excluded.asset_id',[randomUUID(),job.provider_id,code,name,a.id,now()]);
       }
      });
      done++;
     }catch(e){failed++;errors.push({file:rec.file,error:String(e.message).slice(0,240)});}
     await db.q('UPDATE jobs SET done=$1,failed=$2,errors=$3,updated=$4 WHERE id=$5',[done,failed,JSON.stringify(errors.slice(0,100)),now(),job.id]);
     if(rec.out)await fs.rm(path.join(dir,rec.out),{force:true});
    }
    const outcome=await exit;if(outcome.error||outcome.code!==0||done+failed!==total||!total)throw Error(stderr||outcome.error?.message||'Proses gambar berhenti sebelum selesai');
    const status=failed?(done?'partial':'failed'):'done';await db.q('UPDATE jobs SET status=$1,updated=$2 WHERE id=$3',[status,now(),job.id]);
    if(status==='done')await storage.del(job.object_key).catch(e=>console.error('Staging cleanup:',e.message));
   }catch(e){errors.push({file:job.filename,error:String(e.message).slice(0,240)});await db.q('UPDATE jobs SET status=$1,failed=$2,errors=$3,updated=$4 WHERE id=$5',[done?'partial':'failed',Math.max(1,failed),JSON.stringify(errors.slice(0,100)),now(),job.id]);}
   finally{clearTimeout(killTimer);if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exit}if(dir)await fs.rm(dir,{recursive:true,force:true})}
  }catch(e){console.error('Worker:',e.message)}finally{busy=false}
 }
 return{async start(){timer=setInterval(work,800);timer.unref();},work,async stop(){stopped=true;clearInterval(timer);while(busy)await new Promise(r=>setTimeout(r,50));if(release){const unlock=release;release=null;await unlock()}}};
}
module.exports={createWorker,slug,nameFrom};
