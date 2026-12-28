'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const hmac=(k,s)=>crypto.createHmac('sha256',k).update(s).digest();
const enc=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
function safe(key){if(!/^(assets|staging)\/[a-z0-9.-]+$/.test(key)||['.','..'].includes(key.split('/')[1]))throw Error('Invalid object key');return key}
function createStorage(c){
 if(c.storage==='volume'){
  const root=path.resolve(c.volume);const store={mode:'volume',init:()=>fs.mkdir(root,{recursive:true}),async put(k,b){let p=path.join(root,safe(k));await fs.mkdir(path.dirname(p),{recursive:true});let t=p+'.'+crypto.randomUUID()+'.tmp';await fs.writeFile(t,b,{flag:'wx'});await fs.rename(t,p)},get:k=>fs.readFile(path.join(root,safe(k))),async del(k){await fs.rm(path.join(root,safe(k)),{force:true})},async health(){const k='staging/health-'+crypto.randomUUID();const b=Buffer.from('ok');await store.put(k,b);try{if(!(await store.get(k)).equals(b))throw Error('Storage read mismatch')}finally{await store.del(k)}}};return store;
 }
 const endpoint=new URL(c.endpoint);if(!['http:','https:'].includes(endpoint.protocol)||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw Error('S3_ENDPOINT tidak valid');if(!c.test&&endpoint.protocol!=='https:')throw Error('S3_ENDPOINT wajib HTTPS');
 async function request(method,key,body){
  const uri=endpoint.pathname.replace(/\/$/,'')+'/'+enc(c.bucket)+'/'+safe(key).split('/').map(enc).join('/');
  const url=new URL(uri,endpoint.origin);let date=new Date().toISOString().replace(/[:-]|\.\d{3}/g,''),day=date.slice(0,8),payload=sha(body||Buffer.alloc(0));
  const headers={'host':url.host,'x-amz-content-sha256':payload,'x-amz-date':date};
  if(c.token)headers['x-amz-security-token']=c.token;
  const signed=Object.keys(headers).sort(),canonical=method+'\n'+url.pathname+'\n\n'+signed.map(k=>k+':'+headers[k]+'\n').join('')+'\n'+signed.join(';')+'\n'+payload;
  const scope=day+'/'+c.region+'/s3/aws4_request';const toSign='AWS4-HMAC-SHA256\n'+date+'\n'+scope+'\n'+sha(canonical);
  const signing=hmac(hmac(hmac(hmac('AWS4'+c.secret,day),c.region),'s3'),'aws4_request');
  headers.authorization='AWS4-HMAC-SHA256 Credential='+c.access+'/'+scope+', SignedHeaders='+signed.join(';')+', Signature='+hmac(signing,toSign).toString('hex');
  if(method==='PUT')headers['content-type']=key.endsWith('.webp')?'image/webp':'application/octet-stream';
  const r=await fetch(url,{method,headers,body:method==='PUT'?body:undefined,signal:AbortSignal.timeout(60000),redirect:'error'});
  if(!r.ok&&!(method==='DELETE'&&r.status===404)){await r.body?.cancel();throw Error('Object storage HTTP '+r.status);}
  if(method==='GET')return Buffer.from(await r.arrayBuffer());await r.body?.cancel();
 }
 return{mode:'s3',init:async()=>{},put:(k,b)=>request('PUT',k,b),get:k=>request('GET',k),del:k=>request('DELETE',k),async health(){const k='staging/health-'+crypto.randomUUID();const b=Buffer.from('ok');await request('PUT',k,b);try{if(!(await request('GET',k)).equals(b))throw Error('Storage read mismatch')}finally{await request('DELETE',k)}}};
}
module.exports={createStorage,sha};
