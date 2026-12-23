# How Yophuim is put together

## One window, many views

`src/main/app.js` builds a `BaseWindow` and then layers views inside it:

```
┌──────────────────────────────────────────────┐
│ chrome view (our HTML, full window)          │
│  ┌────────────────────────────────────────┐  │
│  │ tab strip + toolbar (+ find) + bookmarks│  │ 80 + 30 px, +40 with find
│  ├──────────────────────────────────┬─────┤  │
│  │ page view (WebContentsView)      │ AI  │  │ sidebar 360 px
│  │                                  │     │  │
│  └──────────────────────────────────┴─────┘  │
└──────────────────────────────────────────────┘
```

The chrome view covers the whole window and sits *underneath*. Page views are
added after it and sized to the area below the toolbar and left of the sidebar,
so they cover the chrome where the page should be and leave the sidebar and the
top strip visible. `layout()` in `app.js` is the only place that does the
arithmetic; `sidebar.set`, `settings.set`, `find.open` and `find.close` all end
by calling it. The find bar gets a row of its own (40 px) rather than floating
over the page, because anything drawn below the chrome's height would be
covered by the page view.

## Full screen

Fill the screen and the chrome has no place on it: `setChromeHidden()` puts the
chrome view away, `chromeHeight()` returns 0 and `layout()` gives the page the
whole window, sidebar included. Three things bring it on — F11 (and Ctrl+Cmd+F
on a Mac, `src/shared/fullscreen.js`), the window's own full screen (the green
button, a window manager), and a page that asks for full screen itself, which
`tabs.js` reports through `onPageFullScreen`. The first two are the app's while
a page holds the screen, so F11 does nothing until the page gives it back with
Esc. Opening the find bar or the sidebar brings the chrome back rather than
opening a panel nothing is drawn for. A full screen window saves the size it
returns to, not the screen, so the next start is not screen-sized.

## Tabs

`src/main/tabs.js` keeps a `WebContentsView` per tab and the small state machine
around it. Order, selection and "which tab takes over when this one closes" live
in `src/shared/tabs.js` as pure functions, because those rules are easy to get
subtly wrong and cheap to test.

Internal pages are `yoph://newtab`, `yoph://settings`, `yoph://history`,
`yoph://bookmarks`, `yoph://cookies` and `yoph://passwords`. They are really
`file://` loads of `src/renderer/pages/*`, but a tab keeps showing the `yoph://`
address; `shown()` in `tabs.js` is what stops the file path leaking into the
address bar.

## Extensions

`src/main/extensions.js` holds the part Electron leaves out. Two libraries do
the work underneath: `electron-chrome-extensions` gives the session the
`chrome.*` APIs and the tab list extensions ask for, and
`electron-chrome-web-store` turns the store's **Add to Chrome** button into a
download and an unpack under `<userData>/extensions`. What is ours is the list
the toolbar draws: which extensions are pinned, in what order, and what the row
menu offers. Pins live in `extensions.json` next to the account's other
documents, so a cache clear does not lose them.

Tabs are handed to the engine from `tabs.js` (`onTabOpened`, `onTabSelected`,
`onTabRemoved`), and the engine asks for the same three things back through the
callbacks `app.js` passes in. A page on another session — an incognito tab —
is never handed over, because the engine would otherwise answer `chrome.tabs`
for it. Both directions cross the same tab code, so the engine's callbacks
ignore a page that is already destroyed: the engine drops a tab from its own
list the moment the page's `webContents` goes, which is the same moment a tab
closes and the same moment the app quits. Acting on that would drive the tab
code from inside Chromium's teardown, and the quit would never finish.

The panel is `src/renderer/popover.js` with `kind: 'extensions'`, one row per
extension: the pin, the press that opens the extension's own popup at the
button's coordinates, and the row menu (Options, store page, Remove).

## The window, and the place it was left

`src/shared/window.js` decides the rectangle to open at, with no Electron in it:
a saved place is trusted only while part of it still lands on a display, and it
is pulled inside that display's work area, because the monitor a window was
closed on may be unplugged by the time it opens. A display too small to be real
(a headless session reporting one pixel) is ignored rather than obeyed.

`app.js` writes `window.json` while the window is moved as well as when it
closes, so a crash keeps the place; a maximised window writes the size it would
go back to and the fact that it was maximised.

## Motion

`src/shared/motion.js` answers one question — should this move? — from the
website's Reduce motion switch (left in a `yoph.motion` cookie on the site's own
origin) and the desktop's own reduced-motion setting. Reduction is only added,
never taken away. The answer travels in `yoph:state`, in the menu payload and in
`page.data`, and each renderer sets `data-motion` on `<html>`; one rule in
`tokens.css` then turns every animation into an instant change, and the scripts
that slide things (`chrome.js`, `popover.js`) check the same attribute before
they start.

## Colour and theme

`src/renderer/tokens.css` is the only place a colour or a radius is written down.
It carries the Yoph Suite values, the dark set under `[data-theme="dark"]`, and
`color-scheme` so form controls follow. `chrome.css`, `pages.css` and
`assets/site.css` (the download and status pages) only read from it.

The theme is applied by setting `data-theme` on `<html>`; `assets/theme.js` does
that before the first paint on every page, and `window.yophTheme.apply()` moves
it when the setting changes. The setting itself is `system`, `light` or `dark`,
kept in `settings.json` with the rest.

## Talking to the app

One channel in, two out:

- `yoph:action` (renderer → main, `ipcMain.handle`): `{type, ...payload}`.
  `src/main/ipc.js` is the whole list; anything not in the switch is refused.
- `yoph:state` (main → chrome): the full picture after every change — tabs,
  layout, account, sync, settings, bookmarks, update.
- `yoph:event` (main → chrome): one-off nudges — focus the address bar, focus
  the sidebar, a download finished, an update is ready.

The chrome holds no state of its own beyond what is on screen: it renders the
last state it was given and sends intents. That is why the boot tests can drive
the whole app without a DOM.

External pages get no preload at all, `sandbox: true`, `contextIsolation: true`
and `nodeIntegration: false`.

## Account and sync

`src/main/account.js` is a thin client for the same API the website uses:
`POST {"action": …}` with `Authorization: Bearer <token>` and
`{"error":{"code":…,"message":…}}` on failure.

`src/main/sync.js` keeps three documents in `/data/yophuim/` in the account:

| file | holds |
|---|---|
| `bookmarks.json` | folders and bookmarks, with tombstones for deletes |
| `history.json` | one row per URL, `visits` and `at` |
| `settings.json` | search engine, theme, bars, restore-session |

Every write goes to disk first, then to the account (debounced 1.5 s). A pull
merges the account copy into the local one with the rules in
`src/shared/sync.js`: last-write-wins per row for bookmarks, `max(visits)` for
history, per-key for settings. Merging is idempotent — merging the same pair
twice changes nothing the second time — and a push whose documents already
match the account writes nothing at all.

## Saved passwords

`src/shared/passwords.js` is the rules and the cryptography: origin
normalisation, AES-256-GCM seal/open, PBKDF2, the wrapped vault key and the
entry payload. `src/main/passwords.js` holds the vault key while the account is
signed in, seals it to `<userData>/vault.json` through the same
`createSecretStore` as the session token, and exposes list, reveal, lookup, save
and remove.

`src/preload/page.cjs` does the DOM half. On load it finds one visible password
field and one text or email field in the same form, asks the main process for a
credential for its own origin, and fills only empty fields. On submit, Enter or
a button press it sends the values to the main process; the main process holds
them for 1.2 seconds, then shows the save card when the tab navigates, or after
the delay if it does not. A page cannot call these messages: the preload is the
only sender, and the main process checks that the sender is a real tab.

The account side is the `passwords.*` actions in the Worker: a vault row with
the salt, work factor, wrap IV and wrapped key, and one row per origin with the
entry IV and ciphertext. The account menu only receives the vault status and
offers a Manage passwords button; saved sites and passwords stay on the
Passwords page, the sixth internal page.

## The sidebar

`src/main/ai.js` keeps the last eight turns and rebuilds the request each time
with the current tab list (`src/shared/aicontext.js`). The request is a Gemini
`generateContent` body posted as the `ai.generate` action; the Worker holds the
key.

The model has one tool, `read_tab`. The prompt lists the tabs by number and says
that a page's text is read only when the assistant asks for it. When an answer
comes back as a `functionCall`, `src/main/tabs.js` reads that tab with
`executeJavaScript` (`document.body.innerText`, which leaves out markup and
scripts, capped at 16k characters), and the result is sent back as a
`functionResponse` for the model to answer from. The loop stops after four
steps, so a model that only ever asks for pages cannot run away. Pages the
browser draws itself are never read.

A chat is a `.yophchat` file in `/chats` (`src/main/chats.js`,
`src/shared/aichat.js`) with the shape the website's AI page writes: `title`,
`messages` (`user`, `model`, `tool`, `error`), and `contents` (the Gemini turns,
so the conversation can be sent back as it was). The website can open a chat
started here and the other way round.

## Downloads

`src/shared/downloads.js` is the list as data: rows, their state, the line under
a name, the buttons each row can offer and what survives a restart.
`src/main/downloads.js` owns the `DownloadItem`s from `session`'s
`will-download`, starts a download (a page's file, or the update installer),
and writes `<userData>/downloads.json` - throttled while bytes move, at once
when a file finishes. A file that was moving at quit comes back interrupted, so
Retry is there rather than a row that claims to be running.

The chrome draws the button (a ring at `--dl` percent, the accent while a
finished file is unseen) and opens the menu, which is one more kind in
`src/renderer/popover.js`; every press goes back through the same IPC channel.
`download.seen` is sent when the menu opens, which is what clears the accent.

## Updates

`src/main/update.js` reads `desktop/latest.json`, at most every six hours, and
caches the answer in `<userData>/update.json`. The manifest also carries `api`,
so the API can move without shipping a build. `docs/updates.md` has the details.
