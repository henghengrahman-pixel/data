# API v1 · TOGE MASTER IMAGE

Seluruh endpoint katalog perlu `Authorization: Bearer tmi_...` (atau header `X-API-Key`). GET saja, tanpa cookie admin. Endpoint admin tidak tersedia melalui API key. Gunakan HTTPS. Domain pada Website Manager adalah informasi administratif, bukan pemeriksaan Origin; key unik merupakan autentikasi server-to-server. API tidak mengembalikan storage credentials, URL bucket, password, atau key.

## Endpoints
- GET /api/v1/providers — provider aktif diurutkan berdasarkan position dan nama. Setiap entri: id, slug, name, pattern, position, image (objek {id,path,etag} atau null).
- GET /api/v1/games?provider=pg-soft&limit=60&offset=0&q= — game aktif dari provider aktif. Filter provider oleh slug atau UUID; q opsional; limit 1–100. Response {data:[{id,code,name,provider,pattern,label,position,image}],nextOffset:null atau integer}. Ambil lebih banyak sesuai nextOffset. Default 60.
- GET /api/v1/images/{id}.webp — gambar dari provider/game aktif, Content-Type image/webp. ETag berdasarkan SHA-256, Cache-Control private max-age 86400 immutable. If-None-Match yang cocok menghasilkan 304. Tidak mengakses file arbiter atau staging.
- 401 key salah/tidak aktif, 404 resource tidak tersedia, 429 rate limit (Retry-After), 405 metode bukan GET, 500 masalah server. Tangani timeout dan simpan cache terakhir yang valid.

Pattern metadata:
- pragmatic: tiga baris, tipe label Manual/Auto dan tiga indikator state pada template client.
- standard: tiga baris, label dan Turbo ON/OFF dan satu indikator state.
- none: tanpa pola.
Jenis provider editable, nilai pola/RTP yang sebenarnya bukan bagian layanan Master Image. Nilai sah hanya dari sumber yang dapat diverifikasi. Tidak menampilkan nilai acak sebagai RTP resmi.

## Contoh pengujian dari terminal (gunakan key milik sendiri)
```bash
curl -H "Authorization: Bearer $MASTER_IMAGE_API_KEY" "$MASTER_IMAGE_URL/api/v1/providers"
curl -H "Authorization: Bearer $MASTER_IMAGE_API_KEY" "$MASTER_IMAGE_URL/api/v1/games?provider=pg-soft&limit=60"
```

## Rancangan client tahap berikutnya
Pada Railway Variables tiap client:
- MASTER_IMAGE_URL=https://domain-master
- MASTER_IMAGE_API_KEY=tmi_...

Client memanggil Master dari backend lalu merender katalog. Jangan memberi key Master ke frontend. Data metadata disimpan dalam cache per client (TTL, misalnya 5 menit) dan fallback last-good jika Master gagal. Gunakan URL path internal client seperti `/media/games/UUID.webp` yang memproxy gambar dari Master dengan API key server-side. Tidak redirect langsung ke master/bucket. Untuk keamanan, validasi UUID dan gunakan master origin dari env, jangan menerima URL dari pengguna. Proxy hanya path gambar yang dikenal, tidak meneruskan cookie admin ataupun Authorization pengunjung.

Contoh helper backend minimal (bukan revisi aplikasi prediksi):
```js
const master = new URL(process.env.MASTER_IMAGE_URL);
const key = process.env.MASTER_IMAGE_API_KEY;
async function getCatalogue(provider, offset=0) {
  const url = new URL('/api/v1/games', master);
  url.search = new URLSearchParams({provider,offset,limit:60});
  const r = await fetch(url,{headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(5000),redirect:'error'});
  if (!r.ok) throw Error('Master catalogue HTTP '+r.status);
  return r.json();
}
async function getSharedImage(id, etag) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error('Invalid image ID');
  const headers={Authorization:'Bearer '+key};
  if(etag) headers['If-None-Match']=etag;
  const r=await fetch(new URL('/api/v1/images/'+id+'.webp',master),{headers,signal:AbortSignal.timeout(8000),redirect:'error'});
  if(r.status===304) return {status:304,etag:r.headers.get('etag')};
  if(!r.ok||r.headers.get('content-type')!=='image/webp') throw Error('Image not available');
  return {status:200,body:Buffer.from(await r.arrayBuffer()),etag:r.headers.get('etag')};
}
```
Client route mengirim WebP pada domain website yang sedang dipakai dengan public cache header (jika konten memang publik) dan respect ETag. Gunakan cache CDN/local, bukan request Master setiap pageview. API key tetap bukan perlindungan anti-copy absolut karena gambar publik dapat disimpan pengguna browser.
