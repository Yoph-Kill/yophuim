# Notes for anyone working in this repository

## Commands

```
npm test                  # node --test test/*.test.mjs — 88 tests
npm run bench             # boot budget; fails above 150 ms median
npm start                 # needs a display
npm run smoke -- --no-sandbox   # opens, prints boot time, quits (CI uses xvfb)
node tools/status.mjs     # rewrites status.json from live probes
```

`npm test` runs on Node 24 with no Electron installed: `test/fakes/electron.mjs`
stands in for Electron and `test/fakes/api.mjs` for the Yoph API. That is how the
whole main process is tested in CI on three operating systems.

## Rules that keep the tests honest

- Anything decidable without Electron goes in `src/shared/` and gets a test.
- The fakes must mirror the real shapes (`WebContentsView`, `ipcMain.handle`,
  `{"error":{"code","message"}}`); when the real API changes, the fake changes in
  the same commit.
- `src/main/app.js` takes `electron` as an argument and `main.js` passes the real
  one. Do not import `electron` anywhere else in `src/main/`.

## Style

- One accent (`#dd7e6b`), white surfaces, sentence case, no shouting. Same rules
  as `yoph-tools/STYLE.md`.
- Comments say why, not what. If a line needs a paragraph, the paragraph belongs
  in `docs/`.
- Preload scripts are CommonJS (`.cjs`): sandboxed preloads cannot be ES modules.
