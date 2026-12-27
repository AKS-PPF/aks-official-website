// English master WebPs are independent from the Chinese swatches and the AI catalog.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import sharp from 'sharp';

const sourceDir = 'assets/en-color-cards';
const widths = [320, 640, 960];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const colors = new Set((await readdir('_colors')).filter(n => n.endsWith('.md')).map(n => n.slice(0, -3)));
const files = (await readdir(sourceDir)).filter(n => !n.startsWith('.')).sort();
const manifest = {};
async function prepare(file) {
  const code = /^aks_colorppf_(GTPU-\d{4})\.webp$/.exec(file)?.[1];
  assert(colors.has(code), 'Unrecognized English swatch: ' + file);
  const path = '/' + sourceDir + '/' + file;
  const source = await readFile(path.slice(1));
  const sha256 = hash(source);
  const image = sharp(source, { limitInputPixels: 40e6, failOn: 'error' });
  const meta = await image.metadata();
  assert(meta.format === 'webp' && meta.width === meta.height && meta.width >= 960, file);
  const folder = 'assets/color-thumbnails/en/' + code + '/' + sha256.slice(0,16) + '-v1';
  await mkdir(folder, { recursive: true });
  const images = [];
  for (const width of widths) {
    const dest = folder + '/' + width + '.webp';
    const output = await image.clone().resize({ width, withoutEnlargement: true })
      .toColourspace('srgb').webp({ quality: 90, effort: 4 }).toBuffer();
    await writeFile(dest, output);
    images.push({ path: '/' + dest, width, height: width, bytes: output.length, sha256: hash(output) });
  }
  manifest[code] = { original: { path, sha256 }, images };
}

assert(files.length, 'No English swatches found');
let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < files.length) await prepare(files[next++]);
}));
await writeFile('_data/en_color_thumbnails.json', JSON.stringify(Object.fromEntries(Object.entries(manifest).sort())) + '\n');
console.log('English swatches:', files.length, 'Responsive images:', files.length * widths.length);
