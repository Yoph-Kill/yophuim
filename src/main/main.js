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

if (!lock) {
  electron.app.quit();
} else {
  electron.app.on('second-instance', () => {
    const [win] = electron.BaseWindow.getAllWindows ? electron.BaseWindow.getAllWindows() : electron.BrowserWindow.getAllWindows();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  /* No top-level await here: Electron only emits ready once this module has
     finished evaluating, so awaiting it at the top level would wait forever. */
  electron.app.whenReady().then(async () => {
    if (smoke) console.log('smoke: app ready');
    await start(electron, { smoke });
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
