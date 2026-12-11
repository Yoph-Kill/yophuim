# Releasing

1. Bump `version` in `package.json`.
2. Update `desktop/latest.json`: `version`, `notes`, and the three download
   URLs (they must match the asset names electron-builder produces).
3. Commit, then tag and push:

   ```
   git tag v0.2.0
   git push origin v0.2.0
   ```

4. The `Release` workflow builds on `windows-latest` and `macos-latest`, runs the
   tests first, and attaches `dist/*.exe` and `dist/*.dmg` to the release.
5. Check the status page: the release row should turn into the new version
   within half an hour, and the manifest should answer with it.
6. On a machine with the previous version installed, open the account menu: it
   should offer the new version.

## Asset names

electron-builder is configured in `package.json`:

- Windows: `Yophuim-Setup-<version>.exe` (NSIS, x64 and arm64)
- macOS: `Yophuim-<version>-<arch>.dmg` (x64 and arm64)

If you change those patterns, change `desktop/latest.json` in the same commit.

## Without certificates

`CSC_IDENTITY_AUTO_DISCOVERY: false` keeps the build from failing when no signing
identity is present. The result is an unsigned installer: Windows shows
SmartScreen, macOS needs right-click → Open, and the README says so.
