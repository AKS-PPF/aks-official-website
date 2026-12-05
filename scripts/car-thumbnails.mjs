import { readdir, readFile, mkdir, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
const commit='c78ca99e78b736edb183723d4728ff050485eb05', result={}, missing=[];
for(const name of (await readdir('_colors')).filter(f=>f.endsWith('.md')).sort()) {
 const text=await readFile(`_colors/${name}`,'utf8');
 const source=text.match(/^image_car:\s*"([^"\n]+)"/m)?.[1];
 if(!source || !/^show_page:\s*true\s*$/m.test(text))continue;
 const code=text.match(/^code:\s*"?(GTPU-\d{4})/m)[1], url=new URL(source);
 if(url.origin!=='https://aks-ppf.github.io' || !url.pathname.startsWith('/color-ppf-car-images/'))throw Error('Review unexpected car source');
 const original=`https://raw.githubusercontent.com/AKS-PPF/color-ppf-car-images/${commit}/${url.pathname.split('/').at(-1)}`;
 const response=await fetch(original,{signal:AbortSignal.timeout(30000)});
 if(!response.ok){missing.push({code,source:original,status:response.status});continue;}
 const bytes=Buffer.from(await response.arrayBuffer()), hash=createHash('sha256').update(bytes).digest('hex');
 const metadata=await sharp(bytes,{limitInputPixels:40e6}).metadata();
 const folder=`assets/car-thumbnails/${code}/${hash.slice(0,16)}-v1`;await mkdir(folder,{recursive:true});
 const images=[];
 for(const width of [320,640,960].filter(w=>w<=metadata.width)) {
  const path=`${folder}/${width}.webp`;
  try {await access(path);} catch {await sharp(bytes,{limitInputPixels:40e6}).rotate().resize({width,withoutEnlargement:true}).toColourspace('srgb').webp({quality:90,effort:5}).toFile(path);}
  const output=await readFile(path), meta=await sharp(output).metadata();
  images.push({path:`/${path}`,width:meta.width,height:meta.height,bytes:output.length,sha256:createHash('sha256').update(output).digest('hex')});
 }
 result[code]={source:original,sourceCommit:commit,sourceSha256:hash,originalBytes:bytes.length,images};
}
await writeFile('_data/car_thumbnails.json',JSON.stringify(result,null,2)+'\n');
await writeFile('docs/car-thumbnail-sources.json',JSON.stringify({sourceCommit:commit,published:Object.keys(result).length,missing},null,2)+'\n');
console.log(JSON.stringify({published:Object.keys(result).length,missing}));
