// Called only by the trusted photo-library workflow. Targets are deliberately
// constants: caller-controlled refs or inputs cannot select production/main.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, appendFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const repository = 'AKS-PPF/aks-official-website';
const sourceRepository = 'AKS-PPF/color-ppf-car-images';
const stagingRef = 'refs/heads/staging';
const manifestUrl = 'https://aks-official-staging.pages.dev/staging-build.json';
const token = process.env.WEBSITE_STAGING_TOKEN;
const cloudflareToken = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const sourceToken = process.env.GITHUB_TOKEN;
const shaPattern = /^[a-f0-9]{40}$/;
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== sourceRepository
  || process.env.GITHUB_REF !== 'refs/heads/main'
  || !['push', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME)) {
  throw Error('Only the photo-library main push/manual workflow may synchronize website staging');
}
if (!token || !cloudflareToken || !/^[a-f0-9]{32}$/i.test(account || '')) {
  throw Error('Configure WEBSITE_STAGING_TOKEN, CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the photo-library caller');
}

// Build tools receive no repository write credential or Cloudflare credential.
const cleanEnv = { ...process.env };
for (const key of ['WEBSITE_STAGING_TOKEN', 'CLOUDFLARE_API_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'CF_PAGES_COMMIT_SHA']) delete cleanEnv[key];
function run(command, args, { live = false, raw = false, env = {} } = {}) {
  try {
    const output = execFileSync(command, args, { encoding: 'utf8', stdio: live ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      env: { ...cleanEnv, ...env } }) || '';
    return raw ? output : output.trim();
  } catch (error) {
    // Do not print child_process's command/argument dump or any credential.
    const detail = error.stderr?.toString().trim();
    throw Error(`${command} failed (${error.status ?? 'transport'})${detail ? `: ${detail}` : ''}`);
  }
}
const git = (...args) => run('git', args);
async function api(path, { method = 'GET', body, missing = false } = {}) {
  const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
  });
  if (missing && response.status === 404) return null;
  if (!response.ok) throw Error(`GitHub ${method} ${path.split('?')[0]} returned HTTP ${response.status}`);
  return response.status === 204 ? null : response.json();
}
async function stagingHead() {
  const ref = await api('git/ref/heads/staging');
  if (ref.ref !== stagingRef || !shaPattern.test(ref.object?.sha)) throw Error('Invalid staging ref');
  return ref.object.sha;
}
async function requireStaging(expected, phase) {
  if (await stagingHead() !== expected) throw Error(`Staging advanced ${phase}; stop and rerun from its latest commit.`);
}
async function waitForCI(sha, event, prNumber = null) {
  const deadline = Date.now() + 15 * 60 * 1000;
  let previous = '';
  while (Date.now() < deadline) {
    const result = await api(`actions/workflows/staging-site.yml/runs?head_sha=${sha}&event=${event}&per_page=100`);
    const latest = result.workflow_runs?.filter(item => item.head_sha === sha && item.event === event)
      .sort((a, b) => b.id - a.id)[0];
    const state = latest ? `${latest.id}: ${latest.status}${latest.conclusion ? `/${latest.conclusion}` : ''}` : 'waiting for CI';
    if (state !== previous) { console.log(`${event} ${sha.slice(0, 7)} ${state}`); previous = state; }
    if (latest?.status === 'completed') {
      if (latest.conclusion !== 'success') throw Error(`Staging site CI did not succeed: ${latest.html_url}`);
      return;
    }
    if (prNumber) {
      const pr = await api(`pulls/${prNumber}`);
      if (pr.head.sha !== sha || pr.base.ref !== 'staging' || pr.state !== 'open') throw Error('Photo PR changed while waiting for CI');
    }
    await pause(15000);
  }
  throw Error(`Timed out waiting for ${event} CI; the workflow can be rerun without resending photos`);
}

const metadata = new Set(['_data/car_thumbnails.json', 'docs/car-thumbnail-sources.json', 'docs/car-photo-snapshot.json']);
async function stagePhotoChanges(base) {
  const status = run('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { raw: true });
  const records = status ? status.split('\0').filter(Boolean) : [];
  const paths = [];
  for (const record of records) {
    const code = record.slice(0, 2), path = record.slice(3);
    if (/[DRCU]/.test(code)) throw Error(`Unexpected photo-sync change type: ${path}`);
    const color = /^_colors\/GTPU-\d{4}\.md$/.test(path);
    const thumbnail = /^assets\/car-thumbnails\/GTPU-\d{4}\/[a-f0-9]{16}-v2\/\d+\.webp$/.test(path);
    if (!color && !thumbnail && !metadata.has(path)) throw Error(`Photo sync attempted to change an unrelated file: ${path}`);
    if (color) {
      const before = git('show', `${base}:${path}`);
      const after = (await readFile(path, 'utf8')).trim();
      const withoutPhoto = value => value.replace(/^image_car:.*$/m, 'image_car:');
      if (withoutPhoto(before) !== withoutPhoto(after)) throw Error(`Photo sync changed more than image_car: ${path}`);
    }
    paths.push(path);
  }
  if (paths.length) git('add', '--', ...paths);
  return paths.length > 0;
}

const authDirectory = await mkdtemp(join(tmpdir(), 'aks-photo-sync-auth-'));
try {
  const remote = git('remote', 'get-url', 'origin');
  if (!/^https:\/\/github\.com\/AKS-PPF\/aks-official-website(?:\.git)?$/i.test(remote)) throw Error('Unexpected checkout repository');
  if (git('branch', '--show-current') !== 'staging' || git('status', '--porcelain')) throw Error('Expected a clean staging checkout');
  const base = await stagingHead();
  if (git('rev-parse', 'HEAD') !== base) throw Error('Staging advanced after checkout; rerun to use its latest code');

  // Coalesce queued source pushes into the newest source snapshot at execution.
  run(process.execPath, ['scripts/car-thumbnails.mjs'], { live: true, env: { GITHUB_TOKEN: sourceToken || '' } });
  const source = JSON.parse(await readFile('docs/car-photo-snapshot.json', 'utf8')).sourceCommit;
  if (!shaPattern.test(source)) throw Error('Invalid synchronized photo commit');
  let target = base, prUrl = null;
  if (await stagePhotoChanges(base)) {
    const branch = `codex/car-photo-sync-${source.slice(0, 12)}-${base.slice(0, 8)}`;
    const existing = await api(`git/ref/heads/${branch}`, { missing: true });
    let head;
    if (existing) {
      head = existing.object.sha;
      git('fetch', 'origin', `refs/heads/${branch}`);
      if (git('rev-parse', 'FETCH_HEAD') !== head || git('write-tree') !== git('rev-parse', `${head}^{tree}`)) {
        throw Error('Existing batch branch differs from generated photo data; review its PR instead of overwriting it');
      }
      // The index/worktree already match this commit's tree exactly. Create a
      // local branch and move only HEAD; do not reset or overwrite any files.
      git('branch', branch, head);
      git('symbolic-ref', 'HEAD', `refs/heads/${branch}`);
    } else {
      git('switch', '-c', branch);
      run('git', ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit', '-m', `Sync public car photos ${source.slice(0, 12)} to staging`]);
      head = git('rev-parse', 'HEAD');
      const askpass = join(authDirectory, 'askpass.sh');
      await writeFile(askpass, '#!/bin/sh\ncase "$1" in\n  *Username*) printf "%s\\n" "x-access-token" ;;\n  *Password*) printf "%s\\n" "$WEBSITE_STAGING_TOKEN" ;;\n  *) exit 1 ;;\nesac\n', { mode: 0o700 });
      run('git', ['-c', 'credential.helper=', 'push', 'origin', `HEAD:refs/heads/${branch}`], {
        env: { GIT_ASKPASS: askpass, GIT_TERMINAL_PROMPT: '0', WEBSITE_STAGING_TOKEN: token },
      });
    }
    const open = await api(`pulls?state=open&base=staging&head=${encodeURIComponent(`AKS-PPF:${branch}`)}&per_page=100`);
    if (open.length > 1) throw Error('Multiple PRs found for the same photo batch');
    const pr = open[0] || await api('pulls', { method: 'POST', body: { base: 'staging', head: branch,
      title: `Sync car-photo batch ${source.slice(0, 12)} to staging`,
      body: `Updates only public photo mappings, content-addressed WebP thumbnails and their pinned source snapshot.\n\nPhoto source: ${sourceRepository}@${source}\n\nThe existing Staging site CI must pass for this exact head before automatic merge and deployment to aks-official-staging. Production main, domains, DNS and Railway are outside this workflow.`,
    } });
    if (pr.base.ref !== 'staging' || pr.head.sha !== head || pr.head.repo.full_name !== repository || pr.draft) throw Error('Unexpected photo PR target or head');
    prUrl = pr.html_url; console.log(`Photo PR: ${prUrl}`);
    await waitForCI(head, 'pull_request', pr.number);
    await requireStaging(base, 'before photo PR merge');
    const current = await api(`pulls/${pr.number}`);
    if (current.head.sha !== head || current.base.ref !== 'staging' || current.state !== 'open') throw Error('Photo PR changed before merge');
    const merge = await api(`pulls/${pr.number}/merge`, { method: 'PUT', body: { sha: head, merge_method: 'merge' } });
    if (!merge.merged || !shaPattern.test(merge.sha)) throw Error('Photo PR was not merged; repository protections remain in force');
    target = merge.sha;
  } else console.log('Photo snapshot is already synchronized; using the current staging commit');

  await waitForCI(target, 'push');
  await requireStaging(target, 'before the deployment build');
  git('fetch', 'origin', stagingRef);
  if (git('rev-parse', 'FETCH_HEAD') !== target) throw Error('Staging changed while fetching the deployment commit');
  git('switch', 'staging'); git('merge', '--ff-only', target);
  run('npm', ['run', 'build:staging'], { live: true, env: { CF_PAGES_COMMIT_SHA: target } });
  await requireStaging(target, 'before deployment');
  if (git('branch', '--show-current') !== 'staging' || git('rev-parse', 'HEAD') !== target) throw Error('Deployment must use the checked staging commit');
  // The existing deploy script enforces a clean checkout and matching manifest,
  // runs existing safety verification, and fixes the Cloudflare project name.
  run(process.execPath, ['scripts/deploy-staging.mjs'], { live: true, env: {
    CF_PAGES_COMMIT_SHA: target, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: cloudflareToken,
  } });
  let verified = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await fetch(manifestUrl, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30000) });
    if (response.ok && (await response.json()).commit === target) { verified = true; break; }
    await pause(15000);
  }
  if (!verified) throw Error('Deployment completed but the fixed staging build manifest has not confirmed this commit');
  await requireStaging(target, 'during deployment');
  const summary = `## Website staging photo sync\n\n- Photo source: \`${source}\`\n- Website staging: \`${target}\`\n- PR: ${prUrl || 'No photo data changes'}\n- Fixed manifest verified: ${manifestUrl}\n- Preview: https://aks-official-staging.pages.dev/pages/color-chart/\n`;
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(`Verified staging deployment ${target}`);
} finally { await rm(authDirectory, { recursive: true, force: true }); }
