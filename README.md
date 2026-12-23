# Yophuim

A browser for Windows and macOS. Chromium under the glass, Chrome's shape on
top, and your Yoph account behind it: bookmarks, history and settings live in
the account rather than in one machine's profile folder.

```
npm install
npm start          # open the window
npm test           # the shared rules, the sync engine, the assistant, a full boot
npm run bench      # boot budget
npm run dist       # installers (needs Windows or macOS)
```

Status page: <https://yoph-kill.github.io/yoph-tools/status.html>
Downloads: <https://yoph-kill.github.io/yoph-tools/downloads.html>

## What it does

- One Chromium window, one `WebContentsView` per tab, a chrome drawn in our own
  HTML: tab strip, address bar, bookmarks bar, sidebar.
- Sign in with a Yoph account, once: the account chip at the end of the
  toolbar opens the account menu, and its **Sign in** opens the website's own
  sign-in page, so a two-step code or a passkey is asked where it already
  works, and the session that page leaves behind signs the browser in too.
  Bookmarks, history and settings are written to `/data/yophuim/*.json` in the
  account — the folder the website already hides from the Files app — and
  merged with a copy on disk, so it works signed out.
- A sidebar that asks Yoph AI about the tabs you have open. The assistant is
  given each tab's title and address, and tools to read a tab, search the web
  through Yoph Search, read one page, fetch a Wikipedia summary and check the
  weather, so "summarise this" and "what is the forecast" both work. Chats are
  saved as `.yophchat` files in `/chats`, the folder the website's AI page uses,
  so a conversation started in one opens in the other.
- A new tab page with a question box and two cards under it: system audio with
  cover art, play/pause and previous/next, and the current weather with wind
  speed. Both can be turned off in Settings. AI mode turns the question box into
  a prompt for Yoph AI, which opens the full AI page in the current tab; every
  new page starts with AI mode off.
- Tabs drag with the pointer the way Chrome's do: the tab keeps the spot the
  pointer picked it up and stays on the strip while the others move aside. A
  link dragged onto the strip or toolbar opens in a new tab. The new tab page
  leaves the address bar empty instead of showing `yoph://newtab`.
- Translate pages to English from Settings. The page bridge translates the
  visible words and labels, then keeps watching for text that is added or
  rewritten later, so single-page sites stay translated. Turning the setting
  off restores the page's own text.
- Websites can ask for notification permission; the first request from a site
  shows a native Allow/Block prompt and the answer is remembered for the
  session.
- Downloads the way Chrome keeps them: every file a page fetches goes to the
  system Downloads folder and lands in one list behind the toolbar's download
  button. The button carries the progress ring, turns the Yoph accent when a
  finished file has not been looked at, and the menu opens, shows, pauses,
  resumes, retries, cancels and clears. The update installer is fetched by the
  browser too, so it shows its progress there and offers Install when it lands.
- Find in page, the way a browser does it: `Ctrl/Cmd+F` opens a bar under the
  toolbar with a live match count, previous and next, and Escape closes it. The
  query follows the active tab, so switching tabs or following a link searches
  the page now on screen.
- An updater that treats a published release as the update: the tag is the
  version, the attached installers are the downloads, the release body is the
  notes. `desktop/latest.json` still supplies the API address and answers when
  the release list cannot be read.
- A cookies page that lists what the session holds by site, can show the values,
  remove one, or clear them all — reachable from the account menu and from
  Settings.
- A password manager that fills a login form on the site it belongs to and
  offers to save or update it once the page has moved on. The vault opens at
  once when this browser signed in with the password; a session adopted from
  the website arrives without one, so a locked vault asks for the account
  password on the first save or when the Passwords page is opened. Two-step
  logins are recognized, including a username page followed by a password
  page. Passwords are encrypted on the device with a key derived from the Yoph
  account password; the account stores only ciphertext, so the same saved
  logins open on another device with the account password. Each ciphertext is
  bound to the site it was saved for. The account menu has a Manage passwords
  button that opens the page; the page lists every saved site, reveals, copies
  and removes them, and locks with one press. Autofill and saving refuse a
  plain HTTP page, except loopback addresses used for development.
- Chrome extensions from the Web Store, behind the puzzle-piece button at the
  end of the toolbar. **Add to Chrome** on the store's own page installs — the
  download and the unpack are done in the browser, and the extension's
  `chrome.*` APIs and tabs come from the session it runs in. The panel lists
  what is installed with its icon and name: pin it and the icon moves to the
  toolbar, press it and the extension's own popup opens under the button, and
  the row's menu offers its Options page, its store page and Remove (which
  asks first, because the extension's storage goes with it). Pins are kept in
  the account's folder, so they survive a cache clear.
- A bookmarks bar that keeps what fits and puts the rest behind one button, and
  a Settings card that makes Yophuim the default browser for links from other
  apps.
- The window opens where it was left: the size, the place and whether it was
  maximised are written while it is being moved, not only when it closes, so a
  crash or a kill still leaves it where it was last seen. A place that no longer
  exists — the monitor it sat on is unplugged, the screen got smaller — is
  pulled back onto the screen that is here instead of opening somewhere nobody
  can reach. A double click on empty strip space maximises, and a second one
  puts the window back.
- Movement that says where a thing came from: a new tab fades in, tabs and
  bookmarks slide into the place they were dropped or closed from, menus unfold
  from the top edge of the button that opened them, and the sidebar and the
  toasts arrive from the edge they belong to. The website's **Reduce motion**
  switch (Settings, then Reduce motion) turns all of it into instant changes:
  the site leaves the answer in a cookie on its own origin, which the browser
  reads, and the desktop's own reduced-motion setting counts as well. Reduction
  is only ever added, never taken away.

## Shortcuts

| Keys | Does |
|---|---|
| `Ctrl/Cmd+T`, `Ctrl/Cmd+N` | New tab |
| `Ctrl/Cmd+W` | Close tab |
| `Ctrl/Cmd+L` | Focus the address bar |
| `Ctrl/Cmd+R`, `F5` | Reload; `Shift` for a hard reload |
| `Ctrl/Cmd+D` | Bookmark this page |
| `Ctrl/Cmd+F` | Find in page; `Enter` / `Shift+Enter` next and previous, `Esc` closes |
| `Ctrl/Cmd+H` | History |
| `Ctrl/Cmd+1…8`, `Ctrl/Cmd+9` | Tab by number, `9` is the last |
| `Ctrl+Tab`, `Ctrl+Shift+Tab` | Next and previous tab |
| `Ctrl/Cmd+Shift+A` | Yoph AI sidebar |
| `Ctrl/Cmd` + wheel | Zoom the page, in and out |
| `Ctrl/Cmd+=`, `Ctrl/Cmd+-`, `Ctrl/Cmd+0` | Zoom in, out, back to 100% |
| `Esc` | Close the sidebar |

## Where things are

```
src/main/       the Electron process: window, tabs, extensions, account, sync,
                AI, updates
src/preload/    the two bridges (chrome and internal pages), CommonJS
src/renderer/   the chrome (index.html), the internal pages, their CSS, icons.js
src/shared/     everything with no Electron in it: urls, tabs, bookmarks,
                history, merging, the AI prompt, versions
test/           node --test; fakes for Electron and for the Yoph API
tools/          boot-bench.mjs, build_icons.py (icons.js)
desktop/        latest.json, the fallback manifest and the API address
docs/           architecture, security, updates, releasing
```

## Data, and what leaves the machine

- Account data: `POST https://yoph.yoph-tools.workers.dev/` with the session
  token, the same contract the website uses.
- Local copy: `<userData>/cache/data/*.json`; session token sealed with the OS
  keyring, or a per-install key where there is none. `docs/security.md` is
  precise about the difference.
- Saved passwords: ciphertext and a password-wrapped vault key in the account
  (`passwords.*` actions), and the vault key sealed in `<userData>/vault.json`
  when the OS keyring is available. Without a keyring the key stays in memory
  only. The plaintext never leaves the device.
- Nothing else is sent anywhere. No analytics, no crash reporting, no accounts
  beyond your Yoph one.

## Limits, said plainly

- No profiles — the six internal pages (new tab, history, bookmarks, settings,
  cookies, passwords) are the whole surface.
- Extensions run in the normal session only. An incognito tab keeps a session
  of its own and is never handed to the extension engine, so a private page's
  address is not something an extension gets to read. Extensions that need a
  native messaging host, or that ship a background page rather than a service
  worker, are not guaranteed to work.
- History is capped at 5,000 rows per account; bookmarks keep tombstones for 90
  days so a delete can travel between machines.
- Installers are unsigned. Windows shows SmartScreen and macOS needs the
  right-click-Open dance until certificates exist.
