// Import the already approved material crops without re-encoding or changing
// the shared image library. Run with a local aks-ai-platform checkout path.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';

const sourceRoot = process.argv[2];
if (!sourceRoot) throw new Error('Usage: node scripts/import-ai-color-thumbnails.mjs /path/to/aks-ai-platform');
const snapshot = JSON.parse(await readFile(join(resolve(sourceRoot), 'config/display-catalog.json'), 'utf8'));
if (!Array.isArray(snapshot.entries) || !/^aks-display-[a-zA-Z0-9-]+$/.test(snapshot.version)) throw new Error('Invalid display catalog');
const colors = {};
for (const entry of snapshot.entries) {
  if (!/^GTPU-\d{4}$/.test(entry.colorId) || colors[entry.colorId]) throw new Error('Invalid or duplicate color');
  if (!entry.display) continue;
  const expected = entry.display;
  const bytes = await readFile(join(resolve(sourceRoot), 'assets/color-thumbnails', `${entry.colorId}.webp`));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== expected.thumbnailSha256 || bytes.length !== expected.thumbnailBytes) throw new Error(`Thumbnail mismatch: ${entry.colorId}`);
  const folder = `assets/ai-color-thumbnails/${entry.colorId}`;
  const path = `${folder}/${sha256.slice(0, 16)}.webp`;
  await mkdir(folder, { recursive: true });
  let existing; try { existing = await readFile(path); } catch { /* New public asset. */ }
  if (!existing?.equals(bytes)) await writeFile(path, bytes);
  colors[entry.colorId] = { path: `/${path}`, sha256, bytes: bytes.length };
}
const manifest = {
  sourceRepository: 'AKS-PPF/aks-ai-platform', sourceVersion: snapshot.version,
  thumbnailMethod: snapshot.thumbnailMethod, colors,
};
await writeFile('_data/ai_color_thumbnails.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(`Imported ${Object.keys(colors).length} approved public color thumbnails`);
