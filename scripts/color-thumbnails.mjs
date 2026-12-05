import { readdir, readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
const sourceCommit = '38c88527bbb22c20224d1a0713d4808a1c796279';
const widths = [320, 640, 960];
const cache = '.cache/color-originals';
await mkdir(cache, { recursive: true });
await mkdir('_data', { recursive: true });
const files = (await readdir('_colors')).filter(f => f.endsWith('.md')).sort();
const colors = [];
for (const file of files) {
  const text = await readFile(`_colors/${file}`, 'utf8');
  if (!/^show_page:\s*true\s*$/m.test(text)) continue;
  const code = text.match(/^code:\s*"?(GTPU-\d{4})"?\s*$/m)?.[1];
  if (!code) throw new Error(`Unrecognized code in ${file}`);
  colors.push(code);
}
const results = {}, failures = []; let next = 0;
async function prepare(code) {
  const source = `https://raw.githubusercontent.com/AKS-PPF/color-ppf-images/${sourceCommit}/aks_colorppf_${code}.jpg`;
  let bytes;
  try { bytes = await readFile(`${cache}/${sourceCommit}-${code}.jpg`); }
  catch {
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await fetch(source, { signal: AbortSignal.timeout(30000) });
        if (response.status === 404) { failures.push({ code, reason: 'source-404', source }); return; }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        bytes = Buffer.from(await response.arrayBuffer()); break;
      } catch(error) { if (attempt) throw error; }
    }
    await writeFile(`${cache}/${sourceCommit}-${code}.jpg`, bytes);
  }
  const hash = createHash('sha256').update(bytes).digest('hex');
  const meta = await sharp(bytes, { limitInputPixels: 40e6, failOn: 'error' }).metadata();
  if (meta.format !== 'jpeg' || !meta.width || !meta.height) throw new Error('Invalid original JPEG');
  const folder = `assets/color-thumbnails/${code}/${hash.slice(0,16)}-v1`;
  await mkdir(folder, { recursive: true });
  const images = [];
  for (const width of widths.filter(w=>w<=meta.width)) {
    const path = `${folder}/${width}.webp`;
    try { await access(path); } catch {
      await sharp(bytes, { limitInputPixels:40e6 }).rotate().resize({ width, withoutEnlargement: true }).toColourspace('srgb').webp({ quality:90, effort:5 }).toFile(path);
    }
    const output = await readFile(path), info = await sharp(output).metadata();
    images.push({ path: `/${path}`, width:info.width, height:info.height, bytes:output.length, sha256:createHash('sha256').update(output).digest('hex') });
  }
  if (!images.length) throw new Error('Source below smallest thumbnail size');
  results[code] = { source, sourceCommit, sourceSha256:hash, originalBytes:bytes.length, images };
}
await Promise.all(Array.from({length:4},async()=>{
  while(next<colors.length) {
    const code=colors[next++];
    try { await prepare(code); } catch(error) { failures.push({code,reason:error.message}); }
    if (Object.keys(results).length % 50 === 0) console.log(`Prepared ${Object.keys(results).length} colors`);
  }
}));
await writeFile('_data/color_thumbnails.json', JSON.stringify(Object.fromEntries(Object.entries(results).sort()),null,2)+'\n');
await writeFile('docs/color-thumbnail-sources.json', JSON.stringify({sourceCommit,widths,format:'webp',quality:90,resize:'proportional, no crop, no enlargement, sRGB',published:Object.keys(results).length,missing:failures.sort((a,b)=>a.code.localeCompare(b.code))},null,2)+'\n');
console.log(JSON.stringify({published:Object.keys(results).length, missing:failures}));
if(failures.some(f=>f.reason!=='source-404'))process.exitCode=1;
