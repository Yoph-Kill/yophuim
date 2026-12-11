import * as electron from 'electron';
import { start } from './app.js';

const smoke = process.argv.includes('--smoke');

/* A machine with no display (a CI runner, this container) can still boot the
   window for a smoke test. Nothing in the app depends on this switch. */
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

  if (smoke) {
    console.log('smoke: waiting for the window');
    setTimeout(() => {
      console.error('smoke: the window did not come up in 45 s');
      electron.app.exit(1);
    }, 45000);
  }

  await electron.app.whenReady();
  console.log('smoke: app ready');
  await start(electron, { smoke });
  console.log('smoke: window created');
}
