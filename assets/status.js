/* Reads status.json and paints it. The rules for "up", "partly up" and the
   time words live in src/shared/status.js, the same file the app's tests use. */

import { stateOf, summarise, ago } from '../src/shared/status.js';

const $ = id => document.getElementById(id);
const API = 'https://yoph.yoph-tools.workers.dev/';

function row(check) {
  const item = document.createElement('li');
  item.className = 'row';
  const dot = document.createElement('span');
  dot.className = 'state ' + (check.ok ? 'up' : check.informational ? 'unknown' : 'down');
  const label = document.createElement('div');
  label.className = 'label';
  const name = document.createElement('b');
  name.textContent = check.label;
  const note = document.createElement('span');
  note.textContent = check.note || (check.ok ? 'Answering' : 'No answer');
  label.append(name, note);
  const ms = document.createElement('span');
  ms.className = 'ms';
  ms.textContent = Number.isFinite(check.ms) ? `${check.ms} ms` : '';
  item.append(dot, label, ms);
  return item;
}

function paint(payload) {
  const checks = Array.isArray(payload.checks) ? payload.checks : [];
  const state = payload.state || stateOf(checks);
  const head = $('state');
  head.className = state;
  head.textContent = state === 'up' ? 'All systems up'
    : state === 'down' ? 'Down'
    : state === 'partial' ? 'Partly up' : 'No checks yet';
  /* The heading already says how things stand; the line under it says when. */
  $('note').textContent = payload.generatedAt
    ? `Checked ${ago(payload.generatedAt)}.`
    : summarise(checks);

  const list = $('checks');
  list.textContent = '';
  for (const check of checks) list.append(row(check));

  if (payload.release && payload.release.version) {
    $('release-card').hidden = false;
    $('release-title').textContent = `Yophuim ${payload.release.version}`;
    const bits = [];
    if (payload.release.at) bits.push(`published ${ago(payload.release.at)}`);
    if (Number.isFinite(payload.release.assets)) bits.push(`${payload.release.assets} file(s) to download`);
    $('release-note').textContent = bits.join(' · ') || 'The newest published build.';
    if (payload.release.url) $('release-link').href = payload.release.url;
  }

  const bars = $('bars');
  bars.textContent = '';
  for (const point of (payload.history || []).slice(0, 96).reverse()) {
    const bar = document.createElement('i');
    bar.className = point.state || 'unknown';
    bar.title = `${new Date(point.at).toLocaleString()} — ${point.state}`;
    bars.append(bar);
  }
  $('foot').textContent = payload.history && payload.history.length
    ? `Last ${payload.history.length} checks, oldest on the left.`
    : '';
}

async function live() {
  /* No status file yet (a fresh clone, or Pages not on): check the two things
     a browser can check for itself, and say so. */
  const checks = [];
  const started = Date.now();
  try {
    const res = await fetch(API + '?action=health', { cache: 'no-store' });
    const body = await res.json().catch(() => null);
    checks.push({ label: 'Yoph API', ok: Boolean(res.ok && body && body.ok), note: body && body.ok ? 'Answering' : `Answered ${res.status}`, ms: Date.now() - started });
  } catch {
    checks.push({ label: 'Yoph API', ok: false, note: 'Could not be reached', ms: Date.now() - started });
  }
  paint({ state: stateOf(checks), checks, generatedAt: new Date().toISOString() });
  $('note').textContent = 'Checked just now, in this browser. The written status file could not be read.';
}

try {
  const res = await fetch('status.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('answered ' + res.status);
  paint(await res.json());
} catch {
  await live();
}
