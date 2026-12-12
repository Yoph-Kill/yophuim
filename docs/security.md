# Security

## What the app holds, and where

| Thing | Where | How it is protected |
|---|---|---|
| Session token | `<userData>/account.json` | `safeStorage` (OS keyring: DPAPI, Keychain, libsecret). With no keyring: AES-256-GCM with a per-install key in `account.json.key`, file mode `0600`. |
| Bookmarks, history, settings | `<userData>/cache/data/*.json` | File mode `0600`, in the user's profile. |
| The same three documents | The account, `/data/yophuim/` | The API's own auth: only the owner can read them. The website's Files app hides `/data`. |

The keyring case is real encryption. The fallback is not: a key sitting next to
the ciphertext is file permissions wearing a hat, the same as Chrome's "basic"
password store. `account.state().mode` reports which one is in use, and the
Settings page shows it. On a machine with a keyring, the token is never on disk
in the clear — the boot test asserts exactly that.

## The page sandbox

- Every tab: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`,
  `webviewTag: false`, no preload.
- The chrome and the internal pages are the only renderers with a preload,
  and that preload exposes one function that can send a fixed set of actions.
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
