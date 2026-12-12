import * as electron from 'electron';
import { start } from './app.js';

const smoke = process.argv.includes('--smoke');

/* A machine with no display can still boot the window for a smoke test.
   Nothing in the app depends on this switch. */
if (process.argv.includes('--headless')) {
  electron.app.commandLine.appendSwitch('ozone-platform', 'headless');
  electron.app.commandLine.appendSwitch('disable-gpu');
  electron.app.commandLine.appendSwitch('disable-dev-shm-usage');
}

const lock = electron.app.requestSingleInstanceLock ? electron.app.requestSingleInstanceLock() : true;

/* Links handed over by the system, because Yophuim is the default browser:
   macOS sends them as open-url, Windows and Linux as an argument to the
   second instance. They are queued until there is a tab strip to open them in. */
const isWeb = value => /^https?:\/\//i.test(String(value || ''));
const pending = [];
let openInTab = null;

function handOver(url) {
  if (!isWeb(url)) return;
  if (openInTab) openInTab(url);
  else pending.push(url);
}

if (!lock) {
  electron.app.quit();
} else {
  electron.app.on('open-url', (event, url) => {
    event.preventDefault();
    handOver(url);
  });

  electron.app.on('second-instance', (_event, argv) => {
    for (const arg of argv || []) handOver(arg);
    const [win] = electron.BaseWindow.getAllWindows ? electron.BaseWindow.getAllWindows() : electron.BrowserWindow.getAllWindows();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  /* No top-level await here: Electron only emits ready once this module has
     finished evaluating, so awaiting it at the top level would wait forever. */
  electron.app.whenReady().then(async () => {
    if (smoke) console.log('smoke: app ready');
    const started = await start(electron, { smoke });
    if (started && started.tabs) {
      openInTab = url => started.tabs.open(url);
      for (const url of pending.splice(0)) openInTab(url);
    }
    if (smoke) console.log('smoke: window created');
  }).catch(error => {
    console.error('Yophuim could not start:', error);
    electron.app.exit(1);
  });

  if (smoke) {
    setTimeout(() => {
      console.error('smoke: the window did not come up in 60 s');
      electron.app.exit(1);
    }, 60000);
  }
}
