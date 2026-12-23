# Notes for anyone working in this repository

## Commands

```
npm test                  # node --test test/*.test.mjs — the whole suite
npm run bench             # boot budget; fails above 150 ms median
npm start                 # needs a display
npm run smoke -- --no-sandbox   # opens, prints boot time, quits (CI uses xvfb)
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

## Where a menu lives

A `WebContentsView` cannot paint over another view from underneath, so a dropdown
that crosses the toolbar edge used to be cut off where the page began. Everything
that opens below the chrome (the account menu, the AI menu, bookmark menus) is one
small view, `src/renderer/popover.html`, placed by `src/main/popover.js`. Its
placement maths is a pure function, `placeRect`, so it is tested without Electron.

## Extensions: the engine is theirs, the list is ours

`src/main/extensions.js` wires two libraries: `electron-chrome-extensions`
(the `chrome.*` APIs, `chrome.tabs`, the action popups) and
`electron-chrome-web-store` (Add to Chrome becomes a download and an unpack
under `<userData>/extensions`). Neither is needed for the app to start: a shell
without the session APIs gets an empty list and a panel that says so.

Four things not to lose:

- The engine calls its tab callbacks for a page that is already being
  destroyed — a close and a quit both look like `removeTab`. Driving the tab
  code from there re-enters Chromium's teardown and the app never finishes
  quitting, so `removeTab` and `selectTab` ignore a destroyed `webContents`.
- An incognito tab runs on a session of its own and is never handed to the
  engine, or `chrome.tabs` would hand an extension a private page's address.
- A page of ours is not the extension: `chrome-extension://<id>/icon.png`
  never loads in the chrome or in the menu card, whatever the CSP says. The
  shell reads the icon the manifest names out of the extension's folder
  (`<extension.path>`, nothing above it) and sends it as a `data:` address.
  `crx://extension-icon/<id>/32/2` is the library's route and it only answers
  for extensions that have an action, so it is a fallback, not the answer.
- The menu card is a `WebContentsView` with focus rules of its own. A native
  `Menu.popup` opened from inside it takes the focus away and the card closes,
  which is why an extension row's menu is drawn in the card
  (`kind: 'extension-actions'`) instead. Bookmark menus are opened from the
  chrome and from pages, so those stay native.

An extension is on when the session holds it and off when it does not: Electron
has one switch, `session.extensions.loadExtension` / `removeExtension`, and the
folder stays on disk either way. `extensions.json` keeps `pinned`, `disabled`
(the ids that are off), `removed` (tombstones) and `times` (when each row last
moved). The list is every extension the session holds plus every folder under
`<userData>/extensions` the session does not, so a switched-off extension is
still a row, drawn greyed with `enabled: false`. Whether a folder is already
loaded is answered by `extension.path`, not by the folder's name — the two agree
for anything the store installed, and the path is right either way.

The list travels in the account's `extensions-sync.json` as rows of
`{ id, enabled, updatedAt }`, and a delete travels as a tombstone
(`{ id, deleted: true, deletedAt }`) rather than as a missing row, so the other
machine uninstalls instead of putting it back. The shell pushes the list from
`onState` (skipped while `applying`, or the list it just received would be sent
straight back) and applies the account's copy after every pull, once
`extensions.start()` has resolved.

`electron-chrome-extensions` asks for Electron 35 or newer, so `package.json`
pins the current Electron (45). The web store library is started with
`autoUpdate` on: it checks at start, on window focus and every five hours, and
swaps the newer copy into the same versioned folder it replaces. An Electron bump ships with the Chromium under
it, and Chromium is what owns the profile, so the bump was tested against a
profile an older version had written: cookies, localStorage and IndexedDB from
Chromium 130, plus `<userData>`'s own documents and its `extensions` folder,
all read back unchanged on Chromium 156. A token that cannot be unsealed any
more (a machine whose keyring changed) has to leave the app signed out in local
mode, never stop it starting.

The two ways to check a bump without a second machine:

```
# writes cookie, localStorage and IndexedDB into a throwaway profile
electron . --user-data-dir=/tmp/p --smoke   # on the old version
# then open the same profile on the new one and assert they are still there
```

## Signing in happens on the site

The browser has no sign-in form of its own. The account chip at the end of the
toolbar always opens the account menu; signed out, its first row is Sign in,
which calls `account.prompt`. That opens
`https://yoph-kill.github.io/yoph-tools/signin.html` in a tab, because that page
is the only place that can ask for a six-digit code or a passkey, and the
session it leaves in its cookie is what signs the browser in:
`src/shared/session.js` reads the jar, and `account.adopt()` proves the token
with `auth.session` before keeping it. A sign-out in the browser clears that
cookie, or the next start would adopt it and sign the person back in. Do not
grow a second form: with two-step accounts it would be a worse copy of the page.

## The sidebar is a chat

`src/main/chats.js` keeps Yoph AI conversations as real chats: a file in
`/data/chats` that the website's Chats app shows, with the messages in the
server's own table. A conversation started in the sidebar can be read on the
website and the other way round, so the sidebar is not a private transcript.
Ctrl+Shift+A opens it, Ctrl+Shift+N starts a new chat.

## The sidebar's chat list is a page, not a menu

The chats button in the sidebar header swaps the thread for the list of
conversations (`renderPicker`) and back. It is not a popover: a menu that hangs
over the panel is smaller than the thing it is choosing between. Opening the
sidebar puts the caret in the prompt box, because the box is why it was opened.

## Cover art comes from the system first, then a lookup

`src/main/systemmedia.js` reads the picture Windows and macOS hand over with the
track; a page's `mediaSession` often has none, and Linux never does.
`src/main/coverart.js` fills the gap: one search per track against the iTunes
catalogue, the answer kept (and the miss kept too, for a shorter time), handed to
the next poll. The new tab asks every four seconds, so a lookup never delays an
answer — a cover that has to be found appears on a later poll. A result by a
different artist, or from a different album when one was named, is refused: a
wrong cover is worse than an empty square.

## Two things a Windows checkout does differently

- Every line ends in `\r\n`. A test that reads a source file and matches a
  newline must normalise first (`readFileSync(...).replace(/\r\n/g, '\n')`), or
  it passes on Linux and fails on the Windows runner.
- The release workflow runs `npm test` on Windows and macOS before it builds, so
  a red Windows job means the tag has no installers. Fix, delete the release and
  the tag, and push the tag again.

## Reduce motion crosses the two repositories

The switch lives on the website (Settings, then Reduce motion). `assets/ui.js` in
yoph-tools leaves the answer in a `yoph.motion` cookie on the site's origin, and
`src/shared/motion.js` here reads it from the session's jar at boot and on every
site cookie change. Reduction is only added, never taken away, and the desktop's
own `nativeTheme.shouldUseReducedMotion` counts too. Do not add a second switch
in the browser.

## The logo

The logo is `Yophuim.png` at the repository root: 1000×1000, transparent, drawn
once and used everywhere. The new tab page shows it at 64px; if it is ever
missing the page shows the name in the accent colour instead, so no page invents
a mark. The window icon uses the same file, and `win.icon`/`mac.icon` in
`package.json` point at it, so installers carry it too. Keep it in `files` — the
renderer loads it from `../../../Yophuim.png`.

## Style

- One accent (`#dd7e6b`), white surfaces, sentence case, no shouting. Same rules
  as `yoph-tools/STYLE.md`.
- Comments say why, not what. If a line needs a paragraph, the paragraph belongs
  in `docs/`.
- Preload scripts are CommonJS (`.cjs`): sandboxed preloads cannot be ES modules.
