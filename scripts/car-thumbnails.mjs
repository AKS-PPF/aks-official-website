import { readdir, readFile, mkdir, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

// Refresh after a photo-library push; ordinary builds use the committed snapshot.
// This process only writes website photo fields and public derived image assets.
const locked = process.argv.includes('--locked');
const repository = 'AKS-PPF/color-ppf-car-images';
const publicBase = 'https://aks-ppf.github.io/color-ppf-car-images/';
const snapshotPath = 'docs/car-photo-snapshot.json';
const manifestPath = '_data/car_thumbnails.json';
const config = JSON.parse(await readFile('scripts/car-photo-sources.json', 'utf8'));
const previous = JSON.parse(await readFile(manifestPath, 'utf8'));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const encodedPath = path => path.split('/').map(encodeURIComponent).join('/');
const sourceUrl = (commit, path) => `https://raw.githubusercontent.com/${repository}/${commit}/${encodedPath(path)}`;
const validPath = path => typeof path === 'string' && !path.startsWith('/') && !path.split('/').some(part => !part || part === '.' || part === '..') && !/[\\?#\r\n]/.test(path);
async function json(path) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, { headers, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error(`Photo source metadata HTTP ${response.status}`);
  return response.json();
}
async function treeAt(commit) {
  const tree = await json(`git/trees/${commit}?recursive=1`);
  if (tree.truncated || !Array.isArray(tree.tree)) throw Error('Incomplete photo source tree');
  return Object.fromEntries(tree.tree.filter(entry => entry.type === 'blob' && /\.(?:jpe?g|png|webp)$/i.test(entry.path))
    .sort((a, b) => a.path.localeCompare(b.path)).map(entry => [entry.path, { sha: entry.sha, bytes: entry.size }]));
}
let snapshot;
if (locked) snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
else {
  const requested = process.env.CAR_PHOTO_COMMIT;
  if (requested && !/^[a-f0-9]{40}$/.test(requested)) throw Error('CAR_PHOTO_COMMIT must be an exact commit');
  const commit = requested || (await json('commits/main')).sha;
  if (!/^[a-f0-9]{40}$/.test(commit)) throw Error('Invalid photo source commit');
  snapshot = { repository, sourceCommit: commit, files: await treeAt(commit) };
}
if (snapshot.repository !== repository || !/^[a-f0-9]{40}$/.test(snapshot.sourceCommit)) throw Error('Invalid photo snapshot');
const files = snapshot.files;
for (const [path, file] of Object.entries(files)) {
  if (!validPath(path) || !/^[a-f0-9]{40}$/.test(file.sha)) throw Error('Invalid photo source path or blob');
}
function existingPath(source) {
  if (!source) return null;
  if (!source.startsWith(publicBase)) throw Error('Review unexpected image_car source');
  const path = decodeURIComponent(new URL(source).pathname.slice('/color-ppf-car-images/'.length));
  if (!validPath(path)) throw Error('Invalid existing image_car path');
  return path;
}
const oldTrees = new Map();
async function previousBlob(entry) {
  if (entry.sourceBlobSha) return entry.sourceBlobSha;
  if (!/^[a-f0-9]{40}$/.test(entry.sourceCommit || '')) return null;
  // One-time adoption of the previous manifest without re-downloading all originals.
  if (!oldTrees.has(entry.sourceCommit)) oldTrees.set(entry.sourceCommit, treeAt(entry.sourceCommit));
  const tree = await oldTrees.get(entry.sourceCommit);
  const prefix = `https://raw.githubusercontent.com/${repository}/${entry.sourceCommit}/`;
  return entry.source.startsWith(prefix) ? tree[decodeURIComponent(entry.source.slice(prefix.length))]?.sha : null;
}
async function usableImages(entry) {
  if (!entry?.images?.length) return false;
  try { for (const image of entry.images) await access('.' + image.path); return true; }
  catch { return false; }
}
async function writeChanged(path, content) {
  let existing;
  try { existing = await readFile(path, 'utf8'); } catch { /* New public metadata file. */ }
  if (existing !== content) await writeFile(path, content);
}
const result = {}, edits = [], changed = [], mappings = {};
for (const name of (await readdir('_colors')).filter(file => file.endsWith('.md')).sort()) {
  const path = `_colors/${name}`, text = await readFile(path, 'utf8');
  if (!/^show_page:\s*true\s*$/m.test(text)) continue;
  const code = text.match(/^code:\s*"?(GTPU-\d{4})/m)?.[1];
  if (!code) throw Error(`Missing code in ${path}`);
  const source = text.match(/^image_car:\s*"([^"\n]*)"/m)?.[1] || '';
  const mapped = config.aliases[code] || existingPath(source);
  const candidates = Object.keys(files).filter(file => file.split('/').at(-1).replace(/\.(?:jpe?g|png|webp)$/i, '').toUpperCase() === code);
  let sourcePath = mapped;
  if (!sourcePath && candidates.length === 1) sourcePath = candidates[0];
  if (!sourcePath && candidates.length > 1) throw Error(`Ambiguous photo mapping for ${code}; add an explicit alias`);
  if (!sourcePath) continue;
  if (!files[sourcePath]) throw Error(`Mapped photo missing for ${code}: ${sourcePath}; review before publication`);
  mappings[code] = sourcePath;
  const entry = previous[code], blobSha = files[sourcePath].sha;
  const unchanged = entry && await usableImages(entry) && await previousBlob(entry) === blobSha;
  if (unchanged) {
    result[code] = { ...entry, source: sourceUrl(snapshot.sourceCommit, sourcePath), sourceCommit: snapshot.sourceCommit, sourcePath, sourceBlobSha: blobSha };
  } else {
    const response = await fetch(sourceUrl(snapshot.sourceCommit, sourcePath), { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error(`Photo download HTTP ${response.status} for ${code}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    // The downloaded object must be the exact blob from this batch's snapshot.
    const gitSha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    if (gitSha !== blobSha) throw Error(`Photo snapshot mismatch for ${code}`);
    const hash = sha256(bytes), metadata = await sharp(bytes, { limitInputPixels: 40e6 }).metadata();
    const width = metadata.autoOrient?.width || metadata.width;
    if (!width || !metadata.height) throw Error(`Invalid photo dimensions for ${code}`);
    const folder = `assets/car-thumbnails/${code}/${hash.slice(0, 16)}-v2`;
    await mkdir(folder, { recursive: true });
    const images = [];
    const widths = [320, 640, 960].filter(size => size <= width);
    if (!widths.length) widths.push(width);
    for (const size of widths) {
      const outputPath = `${folder}/${size}.webp`;
      try { await access(outputPath); }
      catch {
        await sharp(bytes, { limitInputPixels: 40e6 }).rotate().resize({ width: size, withoutEnlargement: true })
          .toColourspace('srgb').webp({ quality: 90, effort: 5 }).toFile(outputPath);
      }
      const output = await readFile(outputPath), meta = await sharp(output).metadata();
      images.push({ path: `/${outputPath}`, width: meta.width, height: meta.height, bytes: output.length, sha256: sha256(output) });
    }
    result[code] = { source: sourceUrl(snapshot.sourceCommit, sourcePath), sourceCommit: snapshot.sourceCommit,
      sourcePath, sourceBlobSha: blobSha, sourceSha256: hash, originalBytes: bytes.length, images };
    changed.push(code);
  }
  const nextSource = publicBase + encodedPath(sourcePath);
  if (source !== nextSource) {
    if (!/^image_car:/m.test(text)) throw Error(`Missing image_car field in ${path}`);
    edits.push([path, text.replace(/^image_car:.*$/m, `image_car: ${JSON.stringify(nextSource)}`)]);
  }
}
// Commit metadata only after the whole batch resolves successfully. No timestamps:
// the same source snapshot and mappings produce byte-identical output on reruns.
for (const [path, text] of edits) await writeChanged(path, text);
await writeChanged(manifestPath, JSON.stringify(result, null, 2) + '\n');
await writeChanged(snapshotPath, JSON.stringify(snapshot, null, 2) + '\n');
await writeChanged('docs/car-thumbnail-sources.json', JSON.stringify({ sourceCommit: snapshot.sourceCommit,
  published: Object.keys(result).length, missing: [], mappings }, null, 2) + '\n');
console.log(JSON.stringify({ sourceCommit: snapshot.sourceCommit, published: Object.keys(result).length,
  generated: changed, photoFieldsUpdated: edits.map(([path]) => path), locked }));
