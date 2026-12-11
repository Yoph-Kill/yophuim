/* Boot the real main process against the fake Electron and time it.
   This measures our own work: module graph, files read, window and views
   created. It is not a Chromium launch time, and the README says so. */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createFakeElectron } from '../test/fakes/electron.mjs';
import { start } from '../src/main/app.js';

const runs = Number(process.argv[2] || 10);
const times = [];

for (let i = 0; i < runs; i += 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yophuim-bench-'));
  const fake = createFakeElectron({ userData: dir });
  const startedAt = performance.now();
  const result = await start(fake.electron, { userData: dir, startedAt, smoke: false });
  times.push(result.bootMs);
  result.win.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

times.sort((a, b) => a - b);
const median = times[Math.floor(times.length / 2)];
const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
console.log(`boot: median ${median} ms · p95 ${p95} ms · fastest ${times[0]} ms · slowest ${times.at(-1)} ms · ${runs} runs`);
if (median > 150) {
  console.error('boot is slower than the 150 ms budget');
  process.exit(1);
}
