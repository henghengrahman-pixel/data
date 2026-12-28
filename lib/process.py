"""Isolated image normalization. Input is data only, never executed or extracted by path."""
import sys,os,json,zipfile,io,csv,re,unicodedata,warnings
from pathlib import PurePosixPath
from PIL import Image, ImageOps
Image.MAX_IMAGE_PIXELS=25000000
warnings.simplefilter("error",Image.DecompressionBombWarning)
MAX_FILE=20*1024*1024
MAX_TOTAL=350*1024*1024
MAX_IMAGES=1000
EXT={'.jpg','.jpeg','.png','.webp','.gif','.bmp','.avif','.tiff','.tif'}
def image(data, out):
    if len(data)>MAX_FILE: raise ValueError('File gambar melebihi 20 MB')
    with Image.open(io.BytesIO(data)) as src:
        src.seek(0)
        if src.width*src.height>25000000: raise ValueError('Resolusi terlalu besar')
        img=ImageOps.exif_transpose(src)
        img.thumbnail((900,900),Image.Resampling.LANCZOS)
        img=img.convert('RGBA' if 'A' in img.getbands() or 'transparency' in src.info else 'RGB')
        img.save(out,'WEBP',quality=82,method=4,exif=b'')
        return img.size
def work(source, filename, outdir):
    records=[]
    def emit(record):
        print(json.dumps(record,ensure_ascii=False),flush=True)
    if zipfile.is_zipfile(source):
        with zipfile.ZipFile(source) as archive:
            infos=archive.infolist()
            if len(infos)>MAX_IMAGES+100 or sum(x.file_size for x in infos)>MAX_TOTAL: raise ValueError('ZIP terlalu besar: maksimal 1.000 gambar / 350 MB setelah ekstraksi')
            valid=[x for x in infos if not x.is_dir() and not x.filename.startswith('__MACOSX/') and PurePosixPath(x.filename).suffix.lower() in EXT]
            if len(valid)>MAX_IMAGES: raise ValueError('Maksimal 1.000 gambar dalam satu ZIP')
            mapping={}
            for x in infos:
                if PurePosixPath(x.filename).name.lower()=='games.csv' and x.file_size<=1024*1024:
                    for row in csv.DictReader(io.StringIO(archive.read(x).decode('utf-8-sig'))):
                        key=(row.get('file') or '').strip().lower()
                        if key: mapping[key]=row
                    break
            if not valid: raise ValueError("Tidak ada gambar yang didukung dalam ZIP")
            emit(dict(total=len(valid)))
            seen={}
            for x in valid:
                stem=PurePosixPath(x.filename).stem.lower()
                seen[stem]=seen.get(stem,0)+1
            for i,x in enumerate(valid):
                name=PurePosixPath(x.filename).name
                try:
                    if x.flag_bits&1: raise ValueError('ZIP terenkripsi')
                    if x.file_size>MAX_FILE: raise ValueError('File terlalu besar')
                    data=archive.read(x)
                    row=mapping.get(x.filename.lower(),mapping.get(name.lower(),{}))
                    w,h=image(data,os.path.join(outdir,str(i)+'.webp'))
                    code=(row.get('code') or '').strip()
                    if not code and seen[PurePosixPath(x.filename).stem.lower()]>1:
                        code=str(PurePosixPath(x.filename).with_suffix(''))
                    emit(dict(file=name,name=(row.get('name') or '').strip(),code=code,out=str(i)+'.webp',width=w,height=h))
                except Exception as exc: emit(dict(file=name,error=str(exc)[:240]))
    else:
        emit(dict(total=1))
        try:
            with open(source,'rb') as f:data=f.read(MAX_FILE+1)
            w,h=image(data,os.path.join(outdir,'0.webp'))
            emit(dict(file=filename,out='0.webp',width=w,height=h))
        except Exception as exc: emit(dict(file=filename,error=str(exc)[:240]))
if __name__=='__main__':
    try: work(*sys.argv[1:])
    except Exception as e: print(str(e)[:350],file=sys.stderr);sys.exit(1)
