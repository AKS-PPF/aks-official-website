import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
let pages=0, images=0;
async function check(dir) {
 for(const entry of await readdir(dir,{withFileTypes:true})) {
  const path=`${dir}/${entry.name}`;
  if(entry.isDirectory()){await check(path);continue;}
  if(!entry.name.endsWith('.html'))continue;
  const html=await readFile(path,'utf8');pages++;
  assert.match(html, /<meta name="robots" content="noindex, nofollow, noarchive">/,path);
  assert.doesNotMatch(html,/https?:\/\/(?:www\.)?aks-ppf\.com(?:\/|["'])/,path);
  assert.doesNotMatch(html,/googletagmanager\.com\/gtag|gtag\(['"](?:config|event)/,path);
 }
}
await check('_site');
for(const name of ['color_thumbnails','car_thumbnails']) {
 const manifest=JSON.parse(await readFile(`_data/${name}.json`,'utf8'));
 for(const asset of Object.values(manifest)) for(const image of asset.images) {
  const bytes=await readFile(`_site${image.path}`);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),image.sha256,image.path);images++;
 }
}
const catalog=await readFile('_site/pages/color-chart/index.html','utf8');
assert.equal((catalog.match(/class="aks-card color-item"/g)||[]).length,399);
assert.match(catalog,/data-srcset=/);
assert.match(catalog,/const PAGE_SIZE = 16/);
assert.match(catalog,/preflight: false/);
assert(catalog.indexOf('<script src="https://cdn.tailwindcss.com"')<catalog.indexOf('tailwind.config'));
assert.equal((await readFile('_site/robots.txt','utf8')).trim(),'User-agent: *\nDisallow: /');
const tracked=execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
const secretPattern=/(?:\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{24,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bAKIA[A-Z0-9]{16}\b)/;
for(const file of tracked) {
 assert(!/(^|\/)\.env(?:\.|$)|\.wrangler\//.test(file),`Sensitive path: ${file}`);
 if(/\.(?:webp|png|jpg|jpeg|ico|woff2?|ttf)$/.test(file))continue;
 const text=await readFile(file,'utf8');assert(!secretPattern.test(text),`Potential credential in ${file}`);
}
console.log(JSON.stringify({htmlPages:pages,thumbnailHashes:images,catalogColors:399,noindex:true,productionTracking:false,secretScan:'pass'}));
