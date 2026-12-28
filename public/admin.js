'use strict';
const base='/TogeNagoya';const csrf=document.querySelector('main')?.dataset.csrf;
document.querySelector('.menu-toggle')?.addEventListener('click',()=>document.body.classList.toggle('collapsed'));
document.addEventListener('click',async e=>{
 const confirmButton=e.target.closest('[data-confirm]');if(confirmButton&&!window.confirm(confirmButton.dataset.confirm)){e.preventDefault();return}
 const b=e.target.closest('.copy');if(b){try{await navigator.clipboard.writeText(b.dataset.copy);b.textContent='Tersalin';setTimeout(()=>b.textContent='Salin',2000)}catch{window.prompt('Salin ID / API Key:',b.dataset.copy)}}
});
const upload=document.querySelector('#upload-form');
if(upload){
 const button=document.querySelector('#upload-button'),status=document.querySelector('#upload-status'),progress=document.querySelector('#upload-progress');
 upload.addEventListener('submit',async e=>{
  e.preventDefault();const files=[...document.querySelector('#files').files,...document.querySelector('#folder').files].filter(f=>/\.(zip|png|jpe?g|webp|gif|bmp|avif|tiff?)$/i.test(f.name));
  if(!files.length){status.textContent='Pilih file gambar atau ZIP.';return}
  if(upload.kind.value==='provider'&&files.length!==1){status.textContent='Untuk logo, pilih satu gambar.';return}
  button.disabled=true;let accepted=0,errors=[];
  for(let i=0;i<files.length;i++){
   const f=files[i];status.textContent='Memasukkan antrean '+(i+1)+' / '+files.length+' · '+f.name;
   try{const q=new URLSearchParams({provider:upload.provider.value,kind:upload.kind.value,filename:f.name});const r=await fetch(base+'/upload?'+q,{method:'POST',headers:{'X-CSRF-Token':csrf,'Content-Type':'application/octet-stream'},body:f});const result=await r.json();if(!r.ok)throw Error(result.error||'Upload gagal');accepted++}catch(err){errors.push(f.name+': '+err.message)}
   progress.value=(i+1)*100/files.length;
  }
  status.textContent=accepted+' file masuk antrean. '+(errors.length?errors.length+' gagal: '+errors.slice(0,5).join('; '):'Proses berjalan di server.');
  button.disabled=false;document.querySelector('#files').value='';document.querySelector('#folder').value='';
  if(!errors.length)setTimeout(()=>location.reload(),700);
 });
 async function refresh(){try{const r=await fetch(base+'/json/jobs');if(!r.ok)return;const data=await r.json();for(const j of data.jobs){const status=document.querySelector('[data-job-status="'+j.id+'"]'),progress=document.querySelector('[data-job-progress="'+j.id+'"]'),errors=document.querySelector('[data-job-errors="'+j.id+'"]');if(status){const changed=status.textContent!==j.status;status.textContent=j.status;if(changed&&['done','partial','failed'].includes(j.status)&&!button.disabled){location.reload();return}}if(progress)progress.textContent=j.done+' berhasil / '+j.failed+' gagal / '+j.total;if(errors)errors.textContent=JSON.parse(j.errors||'[]').map(x=>x.file+': '+x.error).join(' · ')}}catch{}}
 setInterval(refresh,3000);
}
