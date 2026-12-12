/* Being the default browser. Electron can register the app for http and
   https, but Windows and macOS both keep the final say in their own settings,
   so this asks the system and then shows the person where to confirm. */

export function createDefaultBrowser({ app, shell, platform = process.platform }) {
  function isDefault() {
    try {
      return Boolean(app.isDefaultProtocolClient && app.isDefaultProtocolClient('https'));
    } catch {
      return false;
    }
  }

  /** The page a person confirms on, when the system has one. */
  function settingsUrl() {
    if (platform === 'darwin') return 'x-apple.systempreferences:com.apple.Desktop-Settings.extension';
    if (platform === 'win32') return 'ms-settings:defaultapps';
    return '';
  }

  async function request() {
    let registered = false;
    try {
      if (app.setAsDefaultProtocolClient) {
        registered = Boolean(app.setAsDefaultProtocolClient('https'));
        app.setAsDefaultProtocolClient('http');
      }
    } catch {
      registered = false;
    }
    let openedSettings = false;
    const url = settingsUrl();
    if (url && !isDefault()) {
      try {
        await shell.openExternal(url);
        openedSettings = true;
      } catch { /* no settings page on this machine */ }
    }
    return { ok: true, registered, openedSettings, isDefault: isDefault() };
  }

  return { request, isDefault };
}
