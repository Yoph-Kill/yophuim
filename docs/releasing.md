# Releasing

1. Bump `version` in `package.json`.
2. Commit, then tag and push:

   ```
   git tag v0.2.0
   git push origin v0.2.0
   ```

3. The `Release` workflow builds on `windows-latest` and `macos-latest`, runs the
   tests first, and attaches `dist/*.exe` and `dist/*.dmg` to the release.

That is the whole release: the tag is the version, the attached installers are
the downloads, and the release body is the notes people read in the menu. No
manifest edit is needed.

4. Write the notes for people in the release body on GitHub (or pass them with
   `gh release edit`). Installs show them, so they are worth a sentence of
   English rather than a commit list.
5. On a machine with the previous version installed, open the account menu and
   press **Check for updates**: it should offer the new version once the
   installers have finished uploading (until then the release is not offered,
   because there is nothing to download yet).
6. `desktop/latest.json` is the fallback and the API lever. Bump it when you
   want the fallback to agree, and edit `api` there to move the backend; both
   are optional for a release.

## Asset names

electron-builder is configured in `package.json`:

- Windows: `Yophuim-Setup-<version>.exe` (NSIS, x64 and arm64)
- macOS: `Yophuim-<version>-<arch>.dmg` (x64 and arm64)

If you change those patterns, change `assetFor` in `src/shared/update.js` in the
same commit: it finds the installer by these names.

## Without certificates

`CSC_IDENTITY_AUTO_DISCOVERY: false` keeps the build from failing when no signing
identity is present. The result is an unsigned installer: Windows shows
SmartScreen, macOS needs right-click → Open, and the README says so.
