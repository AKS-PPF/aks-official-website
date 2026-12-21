import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
const origin = new URL(process.env.CF_PAGES_URL || 'https://aks-official-staging.pages.dev');
if (!origin.hostname.endsWith('.pages.dev') && !['localhost', '127.0.0.1'].includes(origin.hostname)) throw new Error('Staging URL must be pages.dev or localhost');
const temp = await mkdtemp(join(tmpdir(), 'aks-jekyll-config-'));
try {
  // Refresh generated photo metadata from the reviewed, committed source pin.
  // Discovering a new upstream batch is a separate sync/PR, never a visitor GET.
  const photos = spawnSync(process.execPath, ['scripts/car-thumbnails.mjs', '--locked'], { stdio: 'inherit' });
  if (photos.status !== 0) throw new Error('Car-photo synchronization failed');
  const scoped = spawnSync(process.execPath, ['scripts/scope-ai-workbench.mjs'], { stdio: 'inherit' });
  if (scoped.status !== 0) throw new Error('Workbench stylesheet build failed');
  const config = join(temp, 'url.yml');
  await writeFile(config, `url: ${JSON.stringify(origin.origin)}\n`);
  const result = spawnSync('bundle', ['exec', 'jekyll', 'build', '--config', `_config.yml,_config.staging.yml,${config}`], { stdio: 'inherit', env: { ...process.env, JEKYLL_ENV: 'staging' } });
  if (result.status !== 0) throw new Error('Jekyll build failed');
  let pages = 0;
  async function harden(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { await harden(path); continue; }
      if (!/\.(html|xml|json|webmanifest)$/.test(entry.name)) continue;
      let text = await readFile(path, 'utf8');
      // Existing article links and structured data may contain hardcoded production URLs.
      text = text.replace(/((?:href|action)=["'])https?:\/\/(?:www\.)?aks-ppf\.com(?=[/"'])/g, '$1');
      text = text.replace(/https?:\/\/(?:www\.)?aks-ppf\.com(?=[/"'\s<]|$)/g, origin.origin);
      if (entry.name.endsWith('.html')) {
        if (/googletagmanager\.com\/gtag|gtag\(['"](?:config|event)/.test(text)) throw new Error(`Tracking leaked into ${path}`);
        pages++;
      }
      await writeFile(path, text);
    }
  }
  await harden('_site');
  await writeFile('_site/robots.txt', 'User-agent: *\nDisallow: /\n');
  // Prevent production form/API calls even on pages outside the catalog; keep static assets usable.
  await writeFile('_site/_headers', '/*\n  X-Robots-Tag: noindex, nofollow, noarchive\n  Referrer-Policy: no-referrer\n  Content-Security-Policy: connect-src \'self\'; form-action \'self\'; frame-src https://challenges.cloudflare.com\n  Cache-Control: public, max-age=0, must-revalidate\n/assets/color-thumbnails/*\n  Cache-Control: public, max-age=31536000, immutable\n/assets/car-thumbnails/*\n  Cache-Control: public, max-age=31536000, immutable\n/assets/ai-color-thumbnails/*\n  Cache-Control: public, max-age=31536000, immutable\n');
  // Advanced-mode Pages Function: only consumer API paths invoke the bridge.
  // Static pages keep their existing headers and free static-asset delivery.
  await writeFile('_site/_worker.js', await readFile('scripts/ai-staging-worker.js', 'utf8'));
  await writeFile('_site/_routes.json', JSON.stringify({ version: 1, include: ['/api/*'], exclude: [] }, null, 2));
  await writeFile('_site/staging-build.json', JSON.stringify({ commit: process.env.CF_PAGES_COMMIT_SHA || spawnSync('git',['rev-parse','HEAD'], { encoding:'utf8' }).stdout.trim(), pages, builtAt: new Date().toISOString() }, null, 2));
  console.log(`Staging: ${pages} HTML pages; tracking disabled; production links isolated.`);
} finally { await rm(temp, { recursive: true, force: true }); }
