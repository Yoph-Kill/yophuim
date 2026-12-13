# Updates

A published release is the update. Tag a version, the `Release` workflow builds
the installers and attaches them, and every install learns about it from the
release list on its next check. Nothing has to be edited by hand for a version
to reach people.

## Where the answer comes from

Two sources, read together on every check:

| source | what it gives |
| --- | --- |
| `https://api.github.com/repos/Yoph-Kill/yophuim/releases` | the version (tag), the notes (release body), the installers (assets) |
| `desktop/latest.json` | the API address, and the answer when the release list cannot be read |

The release decides *which version and which download*; the manifest decides
*which backend*. That split keeps the cutover lever (below) working without a
new release, and keeps updates working when GitHub's API is rate-limited
(unauthenticated callers get 60 requests an hour; a 403 falls back to the
manifest rather than reporting a failure).

## The rules (`src/shared/update.js`)

- The newest **published** release wins, compared by version number; drafts and
  pre-releases are skipped. Anything unreadable is treated as equal, never as
  newer.
- The installer for this computer is picked by name, as the workflow writes it:
  `Yophuim-Setup-<version>.exe`, `Yophuim-<version>-x64.dmg`,
  `Yophuim-<version>-arm64.dmg`. `.blockmap` files are ignored, and a suffix
  match is the net if the version in a name drifts from its tag.
- A release whose installers are not attached yet (the build is still running)
  is not offered; the manifest answers until they land, so the menu never shows
  a button that cannot download anything.
- A download is used only when it is `https://`. A missing platform entry means
  "no download for this computer", not "use another one".
- `api` is adopted only when it is `https://`.

## The fallback manifest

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

It is a fallback now, so its `version` may lag behind `package.json` (it must
never claim a newer one). Keep `api` accurate: that is the field installs act on.

## What the app does

- On launch it checks, at most once every six hours
  (`<userData>/update.json` remembers the last answer, the last release and the
  last manifest, so a launch with no network still knows what it knew).
- The account menu shows **Update to X** when a newer version exists, and
  **Check for updates** otherwise. The avatar gets a dot. Settings → About has
  the same button and the notes.
- Choosing it starts the download for this platform in the browser's own
  download manager: the toolbar button shows its progress, and the downloads
  menu offers Install (Open on macOS) when the file lands. Nothing installs
  silently; that needs a signed updater and a decision about who may push code
  to people's machines.

## Changing the API address

Edit `api` in `desktop/latest.json` and push it to `main`. Installs pick it up
on their next check (within six hours, or immediately from **Check for
updates**). That is the cutover lever, the same one `desktop/latest.json` in
`yoph-tools` provides for the desktop app. It is deliberately not part of the
release, so the backend can move without asking anyone to install anything.
