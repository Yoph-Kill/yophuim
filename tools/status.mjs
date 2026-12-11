/* Probe the three things that can be down for Yophuim and write status.json.
   Runs from GitHub Actions every half hour; the page reads the file, so a
   visitor never waits on a probe. */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'status.json');
const API = process.env.YOPH_API_URL || 'https://yoph.yoph-tools.workers.dev/';
const REPO = process.env.GITHUB_REPOSITORY || 'Yoph-Kill/yophuim';
const SITE = process.env.YOPHUIM_SITE || 'https://yoph-kill.github.io/yophuim/';
const HISTORY = 96;

async function probe(id, label, run, { informational = false } = {}) {
  const started = Date.now();
  const base = { id, label, informational };
  try {
    const note = await run();
    return { ...base, ok: true, ms: Date.now() - started, note: note || 'Answering' };
  } catch (error) {
    return { ...base, ok: false, ms: Date.now() - started, note: String(error && error.message || 'No answer') };
  }
}

const timeout = ms => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms).unref?.();
  return controller.signal;
};

const checks = [];

checks.push(await probe('site', 'Download page', async () => {
  const res = await fetch(SITE, { method: 'HEAD', signal: timeout(8000), cache: 'no-store' });
  if (!res.ok) throw new Error('Answered ' + res.status);
  return 'Serving pages';
}));

checks.push(await probe('api', 'Yoph API', async () => {
  const res = await fetch(API + '?action=health', { signal: timeout(8000), cache: 'no-store' });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || !body.ok) throw new Error('Answered ' + res.status);
  return body.offline ? 'Running, with a notice up' : 'Answering';
}));

let release = null;
checks.push(await probe('release', 'Latest release', async () => {
  const headers = { accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=1`, { headers, signal: timeout(8000) });
  if (!res.ok) throw new Error('Answered ' + res.status);
  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('No release published');
  const latest = rows[0];
  release = {
    version: String(latest.tag_name || '').replace(/^v/, ''),
    name: String(latest.name || ''),
    at: latest.published_at || '',
    url: latest.html_url || '',
    assets: (latest.assets || []).length,
  };
  return release.version ? 'Version ' + release.version : 'Published';
}, { informational: true }));

const previous = (() => {
  try {
    return JSON.parse(fs.readFileSync(OUT, 'utf8'));
  } catch {
    return null;
  }
})();

const at = new Date().toISOString();
const counted = checks.filter(check => !check.informational);
const down = counted.filter(check => !check.ok).length;
const state = down === 0 ? 'up' : down === counted.length ? 'down' : 'partial';

const history = Array.isArray(previous && previous.history) ? previous.history.slice(0, HISTORY - 1) : [];
history.unshift({ at, state });

const payload = {
  generatedAt: at,
  state,
  checks,
  release: release || (previous && previous.release) || null,
  history,
};

const body = JSON.stringify(payload, null, 2) + '\n';
const before = (() => {
  try {
    return fs.readFileSync(OUT, 'utf8');
  } catch {
    return '';
  }
})();

if (before !== body) {
  fs.writeFileSync(OUT, body);
  console.log('status.json written: ' + state);
} else {
  console.log('status.json unchanged: ' + state);
}

for (const check of checks) console.log(`${check.ok ? 'ok  ' : 'down'} ${check.label}: ${check.note} (${check.ms} ms)`);
