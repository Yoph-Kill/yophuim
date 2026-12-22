# Security

## What the app holds, and where

| Thing | Where | How it is protected |
|---|---|---|
| Session token | `<userData>/account.json` | `safeStorage` (OS keyring: DPAPI, Keychain, libsecret). With no keyring: AES-256-GCM with a per-install key in `account.json.key`, file mode `0600`. |
| Bookmarks, history, settings | `<userData>/cache/data/*.json` | File mode `0600`, in the user's profile. |
| Saved passwords | Ciphertext in the account; the vault key in `<userData>/vault.json` | AES-256-GCM on the device. The vault key is wrapped with a key derived from the account password (PBKDF2-SHA256, 600,000 rounds) and sealed again with `safeStorage` for this machine. |
| A login waiting to be written | `<userData>/vault.json.pending`, only with a keyring | `safeStorage`, the same as the session token. Only while the vault is locked, and only for the account that typed it. |
| The same three documents | The account, `/data/yophuim/` | The API's own auth: only the owner can read them. The website's Files app hides `/data`. |

The keyring case is real encryption. The fallback is not: a key sitting next to
the ciphertext is file permissions wearing a hat, the same as Chrome's "basic"
password store. `account.state().mode` reports which one is in use, and the
Settings page shows it. On a machine with a keyring, the token is never on disk
in the clear — the boot test asserts exactly that.

## The page sandbox

- Every tab: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`,
  `webviewTag: false`.
- Every tab carries `src/preload/page.cjs`, but it cannot reach Node. It writes
  the Yoph token into Yoph's own pages, closes a menu when the page is clicked,
  and runs the password manager's form detection. It exposes `window.yoph` only
  to the app's own `src/renderer` pages, so a website or a downloaded local file
  cannot call the browser's account, file or password actions.
- The chrome and the internal pages are the only renderers with an action
  bridge, and that bridge sends a fixed set of actions. `src/main/ipc.js` also
  checks the sender URL against the app's renderer pages, so a `file://` page
  outside the app is refused even if it obtains the bridge.
- `src/main/ipc.js` validates every action and refuses unknown ones by name.
- The cookies page can read, remove and clear cookies in the default session.
  It never receives a cookie it did not ask for by name, and removal refuses any
  url that is not `http(s)://`.
- Navigation from an internal page to anything but `file://` is cancelled.
- `window.open` never makes a new window: it becomes a tab, or is refused.
- Permissions are granted only to `file://`, the Yoph site and the Yoph API,
  and only for clipboard, fullscreen, notifications and media. Everything else
  is denied without a prompt.
- Both the chrome and the internal pages carry a CSP: `default-src 'none'` plus
  the few things each page actually needs. No inline scripts, no remote code.

## One session, two places

The website keeps its token in `localStorage` and mirrors it into a cookie on
`yoph-kill.github.io`, because no page can read another origin's storage. The
browser reads that one cookie — by name, and only from that host or a real
subdomain of it, never from a lookalike — and treats it as a sign-in:

- The token is proved with `auth.session` before it is kept. A token the server
  refuses is not stored, and does not disturb a session the browser already had.
- A sign-out in the browser removes the cookie as well, so the site cannot sign
  it back in on the next start. A cookie that disappears is a sign-out here too.
- On boot the browser only adopts. A signed-in profile whose site cookie was
  never written is not signed out by the absence.
- Passkeys run in the page, in the Chromium the browser is built on. No key
  material, challenge or assertion reaches the main process.

## Saved passwords

- The vault key is 32 random bytes. It is wrapped with a key derived from the
  Yoph account password (PBKDF2-SHA256, 600,000 rounds, 16-byte salt) and
  sealed with AES-256-GCM. The account stores the salt, the work factor, the
  wrap IV and the wrapped key; it never sees the account password or the vault
  key.
- Each entry is `{username, password}` sealed with the vault key and a fresh
  12-byte IV. The server stores the origin, IV and ciphertext. It can see which
  sites have a saved login, but not the login. The origin is authenticated
  data too, so a ciphertext moved to another site does not open. Entries
  written by 0.9.0/0.9.1 are read with a compatibility path and are bound when
  the login is saved again.
- The vault key is sealed for this machine with the OS keyring
  (`safeStorage`), so a restart does not ask for the account password.
  Without a keyring the key is not written at all: the vault stays locked
  after a restart and the account password is asked again. The local fallback
  used for the session token is deliberately not used for the vault.
- The sealed record is bound to the salt, work factor and wrapped key it was
  made for. If another machine resets the vault, this machine notices and
  locks instead of encrypting new entries with a key the account no longer
  wraps.
- Signing out or locking the vault removes the vault key from memory and from
  the sealed file. Incognito removes it from memory only, so leaving incognito
  restores it without asking again. A new machine, or a changed account
  password, leaves the vault locked: enter the password that wrapped it on the
  Passwords page, or reset the vault with the current account password (the
  old entries are removed).
- The vault is part of the account. Signing in creates it if it does not
  exist and opens it with the password that was just typed; there is no
  separate setup screen. The Passwords page asks for the account password
  each time it is opened, even when autofill already holds the key, because
  that page is the one place that lists every saved login.
- Saving never asks for the account password. The password belongs to reading
  the vault, not to writing to it. A login captured while the vault is locked
  is held on this machine, sealed with `safeStorage`, and written to the
  account the next time the vault opens: on the Passwords page, on the next
  sign-in, or on the next start with a keyring. Until then it is not in the
  account, so another device does not have it, and it cannot be read back
  without the password that opens the vault. Held logins are tagged with the
  account that typed them and are never written to a different account. With
  no keyring they are kept in memory for the run only, because a password is
  worth more than a session token and does not belong in a file that is only
  protected by its permissions.
- Autofill only considers the tab's own `location.origin`, and only when it is
  an `https` origin. Loopback `http://localhost` and `http://127.0.0.1` are
  allowed so a local development site still works. It fills a visible username
  and password together, fills a username-only first step (and keeps that
  username for the tab), and fills a password-only second step when the field
  or the page says it is a login. It refuses sign-up, change-password, reset,
  confirmation and newsletter forms, and never overwrites a value the person
  has typed.
- A two-step login (enter the username, then the password on the next page)
  keeps the username in the main process for that tab and origin. The password
  page is filled from the saved login; a save or update on that page uses the
  remembered username when the page has no username field.
- A captured login is held in the main process for 1.2 seconds after submit,
  then offered once the page moves on. Nothing is saved unless the person
  presses Save or Update. A login identical to the stored one is not offered.
  The card is shown even when the vault is locked; Save asks for the account
  password, opens the vault, and then saves the login.
- The Passwords page reveals one password at a time, hides it after 15 seconds
  or when the page loses focus, and never puts a password in the list by
  default. Removal is a two-press action. The page itself is behind the
  account password, and locks with one press. The account menu has only a
  Manage passwords button; saved sites, usernames and passwords are never sent
  to that menu.
- The server refuses a plain HTTP origin (loopback excepted), an origin with a
  path or query, a non-base64 field, an entry over 16 KB and a second vault
  create without `replace: true`. Every read and delete is scoped to the
  signed-in account, and an account is capped at 1,000 saved logins.
- Resetting a vault requires the current account password. A wrong password
  leaves the old vault and every entry untouched.

## What leaves the machine

Three destinations, and nothing else:

1. `https://yoph.yoph-tools.workers.dev/` — the Yoph API, with the session token.
2. `https://yoph-kill.github.io/yophuim/desktop/latest.json` — the update
   manifest, with no identifiers attached.
3. Whatever the person types into the address bar, because that is a browser.

No analytics, no crash reporting, no telemetry. The assistant's questions go to
the API (`ai.generate`), which forwards them to Gemini; the tab list travels with
them, because that is the feature.

## Known gaps

- Installers are unsigned: Windows shows SmartScreen, macOS needs
  right-click → Open. Signing needs certificates we do not have.
- The update manifest is fetched over TLS from a GitHub Pages site and its
  downloads are `https://` only; there is no signature over the manifest yet.
  When builds start shipping, a detached signature checked against a key in the
  app is the next step.
- Saved passwords protect the account's copy from a database dump, not from a
  compromised device. While the vault is unlocked, the key is in the app's
  memory; with no OS keyring, the sealed key sits next to the ciphertext.
- There is no breach check, password generator, TOTP or passkey support yet.
  Two devices saving the same origin at the same moment keep the last write.
