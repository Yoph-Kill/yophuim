# How Yophuim is put together

## One window, many views

`src/main/app.js` builds a `BaseWindow` and then layers views inside it:

```
┌──────────────────────────────────────────────┐
│ chrome view (our HTML, full window)          │
│  ┌────────────────────────────────────────┐  │
│  │ tab strip + toolbar + bookmarks bar    │  │ 80 + 30 px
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
arithmetic; `sidebar.set` and `settings.set` both end by calling it.

## Tabs

`src/main/tabs.js` keeps a `WebContentsView` per tab and the small state machine
around it. Order, selection and "which tab takes over when this one closes" live
in `src/shared/tabs.js` as pure functions, because those rules are easy to get
subtly wrong and cheap to test.

Internal pages are `yoph://newtab`, `yoph://settings`, `yoph://history` and
`yoph://bookmarks`. They are really `file://` loads of `src/renderer/pages/*`,
but a tab keeps showing the `yoph://` address; `shown()` in `tabs.js` is what
stops the file path leaking into the address bar.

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

## The sidebar

`src/main/ai.js` keeps the last eight turns and rebuilds the request each time
with the current tab list (`src/shared/aicontext.js`). The request is a Gemini
`generateContent` body posted as the `ai.generate` action; the Worker holds the
key. The prompt says, in as many words, that the assistant cannot see inside
the pages, and the sidebar's empty state says the same thing to the person.

## Updates

`src/main/update.js` reads `desktop/latest.json`, at most every six hours, and
caches the answer in `<userData>/update.json`. The manifest also carries `api`,
so the API can move without shipping a build. `docs/updates.md` has the details.
