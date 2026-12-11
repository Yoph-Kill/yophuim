# Updates

Same shape as the Yoph desktop app: a manifest on the published site, read by
the app, with the version, the notes, one download per platform, and the API
address.

## The manifest

`desktop/latest.json` is served at
`https://yoph-kill.github.io/yophuim/desktop/latest.json`:

```json
{
  "version": "0.2.0",
  "api": "https://yoph.yoph-tools.workers.dev/",
  "notes": "One or two sentences a person would read.",
  "downloads": {
    "win32": "https://github.com/Yoph-Kill/yophuim/releases/download/v0.2.0/Yophuim-Setup-0.2.0.exe",
    "darwin-x64": "https://github.com/Yoph-Kill/yophuim/releases/download/v0.2.0/Yophuim-0.2.0-x64.dmg",
    "darwin-arm64": "https://github.com/Yoph-Kill/yophuim/releases/download/v0.2.0/Yophuim-0.2.0-arm64.dmg"
  }
}
```

Rules the app applies (`src/shared/update.js`):

- `version` is compared by number, and a release beats a pre-release of the
  same number. Anything unreadable is treated as equal, never as newer.
- A download is used only when it is `https://`. A missing platform entry means
  "no download for this computer", not "use another one".
- `api` is adopted only when it is `https://`.

## What the app does

- On launch it checks, at most once every six hours
  (`<userData>/update.json` remembers the last answer and the last manifest, so
  a launch with no network still knows what it knew).
- The account menu shows **Update to X** when a newer version exists, and
  **Check for updates** otherwise. The avatar gets a dot. Settings → About has
  the same button and the notes.
- Choosing it opens the download for this platform in the browser. It does not
  install anything silently; that needs a signed updater and a decision about
  who may push code to people's machines.

## Changing the API address

Edit `api` in `desktop/latest.json`. Installs pick it up on their next check
(within six hours, or immediately from **Check for updates**). That is the
cutover lever, the same one `desktop/latest.json` in `yoph-tools` provides for
the desktop app.
