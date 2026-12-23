/* Every message from the chrome or an internal page arrives on one channel,
   as {type, ...payload}. This file is the whole surface: if an action is not
   in the switch, the renderer cannot do it. */

export const CHANNEL = 'yoph:action';
export const STATE = 'yoph:state';
export const EVENT = 'yoph:event';

/* Only the app's own pages may use the action bridge. The preload already
   hides it from websites, but a downloaded local file is also file://; this
   check keeps that file away from the account, file and password actions. */
function internalSender(event) {
  try {
    const url = String(event.sender.getURL() || '');
    if (!url.startsWith('file://')) return false;
    const path = decodeURIComponent(new URL(url).pathname);
    return /\/src\/renderer\/(?:pages\/)?[a-z0-9-]+\.html$/i.test(path);
  } catch {
    return false;
  }
}

export function registerActions({ electron, ipcMain, context }) {
  const { tabs, account, sync, ai, chats, popover, window: win, shell, actions, passwords } = context;

  ipcMain.handle(CHANNEL, async (_event, message) => {
    if (!internalSender(_event)) return { ok: false, message: 'That page cannot use Yophuim actions.' };
    const type = String((message && message.type) || '');
    const payload = message || {};
    try {
      switch (type) {
        case 'app.info':
          return { ok: true, ...actions.info() };

        case 'tab.new': {
          const target = payload.url || 'yoph://newtab';
          const id = tabs.open(target, { background: Boolean(payload.background) });
          return { ok: true, id };
        }
        case 'tab.close':
          return { ok: true, nextActiveId: tabs.close(payload.id) };
        case 'tab.activate':
          tabs.activate(payload.id);
          return { ok: true };
        case 'tab.move':
          tabs.move(payload.id, payload.index);
          return { ok: true };
        case 'tab.duplicate': {
          const tab = tabs.list().find(item => item.id === payload.id);
          if (!tab) return { ok: false, message: 'That tab is gone.' };
          return { ok: true, id: tabs.open(tab.url) };
        }

        case 'nav.go': {
          const decision = actions.resolve(payload.text);
          if (!decision.url) return { ok: false, message: 'Nothing to open.' };
          const active = tabs.state().activeId;
          if (!active) {
            const id = tabs.open(decision.url);
            return { ok: true, id, kind: decision.kind };
          }
          tabs.navigate(active, decision.url);
          return { ok: true, kind: decision.kind, url: decision.url };
        }
        case 'ai.open':
          return actions.openAi(payload.text);

        case 'nav.back':
        case 'nav.forward':
        case 'nav.reload':
        case 'nav.hard':
        case 'nav.stop':
          tabs.act(payload.id, type.slice(4));
          return { ok: true };
        case 'nav.home':
          tabs.navigate(tabs.state().activeId, 'yoph://newtab');
          return { ok: true };

        case 'cookie.list':
          return actions.listCookies();
        case 'cookie.remove':
          return actions.removeCookie(payload);
        case 'cookie.clear':
          return actions.clearCookies();

        case 'omnibox.suggest':
          return { ok: true, items: actions.suggest(payload.text) };

        case 'sidebar.set':
          actions.setSidebar(Boolean(payload.open));
          return { ok: true, open: Boolean(payload.open) };

        case 'ai.ask':
          return ai.ask(payload.text);
        case 'ai.reset':
          ai.reset();
          return { ok: true };

        case 'chats.list':
          await chats.refresh();
          return { ok: true, ...chats.state() };
        case 'chats.open': {
          const opened = await chats.open(payload.fileId);
          actions.notify();
          return opened;
        }
        case 'chats.new':
          chats.start();
          actions.notify();
          return { ok: true };
        case 'chats.ask': {
          const asked = await chats.ask(payload.text);
          actions.notify();
          return asked;
        }

        case 'popover.open':
          return actions.openPopover(payload);
        case 'popover.update':
          return actions.updatePopover(payload.patch || payload || {});
        case 'popover.close':
          return actions.closePopover();
        case 'popover.size':
          return actions.popoverSize(payload.height);
        case 'popover.state':
          return actions.popoverState();

        case 'zoom':
          return actions.zoom(payload.direction || 'reset');

        case 'find.open':
          return actions.openFind();
        case 'find.query':
          return actions.findText(payload.text);
        case 'find.next':
          return actions.findStep(true);
        case 'find.prev':
          return actions.findStep(false);
        case 'find.close':
          return actions.closeFind();
        case 'bookmark.toggle':
          return actions.toggleBookmark(payload.url, payload.title, payload.favicon);
        case 'bookmark.move':
          return actions.moveBookmark(payload.id, payload.index);
        case 'bookmark.add':
          return actions.addBookmark(payload);
        case 'bookmark.update':
          return actions.updateBookmark(payload);
        case 'bookmark.remove':
          return actions.removeBookmark(payload.id);
        case 'bookmark.menu':
          return actions.bookmarkMenu(payload, payload.from === 'page' ? 'page' : 'chrome', _event);
        case 'bookmark.list':
          return { ok: true, bookmarks: actions.bookmarkList() };

        case 'history.list':
          return { ok: true, history: actions.history(payload.query) };
        case 'history.remove':
          return actions.removeHistory(payload.url);
        case 'history.clear':
          return actions.clearHistory();

        case 'account.signout':
          return actions.signOut();
        case 'incognito.toggle':
          return actions.toggleIncognito(payload.on);
        case 'media.control':
          return actions.mediaControl(payload.action);
        case 'account.state':
          return { ok: true, account: account.state() };
        case 'account.prompt':
          return actions.openSignIn();

        case 'password.state':
          return { ok: true, ...passwords.status() };
        case 'password.restore':
          return passwords.restore();
        case 'password.list':
          return { ok: true, entries: passwords.list() };
        case 'password.reveal':
          return passwords.reveal(payload.id);
        case 'password.save':
          return passwords.save(payload);
        case 'password.remove':
          return passwords.remove(payload.id);
        case 'password.unlock':
          return passwords.unlock(payload.password);
        case 'password.lock':
          return passwords.lock();
        case 'password.reset':
          return passwords.resetVault(payload.password);
        case 'password.confirm':
          return passwords.confirm(payload.choice, payload);

        case 'permission.list':
          return actions.permissionList();
        case 'permission.site':
          return actions.permissionSite(payload.origin);
        case 'permission.set':
          return actions.permissionSet(payload);
        case 'permission.answer':
          return actions.permissionAnswer(payload.choice);

        case 'sync.now':
          return sync.sync();

        case 'extension.list':
          return actions.extensionList();
        case 'extension.pin':
          return actions.extensionPin(payload);
        case 'extension.enable':
          return actions.extensionEnable(payload);
        case 'extension.remove':
          return actions.extensionRemove(payload.id);
        case 'extension.install':
          return actions.extensionInstall(payload.id || payload.url || payload.text);
        case 'extension.options':
          return actions.extensionOptions(payload.id);
        case 'extension.store':
          return actions.extensionStore(payload && payload.id);
        case 'extension.menu':
          return actions.extensionMenu(payload);
        case 'extension.panel':
          return actions.extensionPanel();

        case 'settings.get':
          return { ok: true, settings: sync.snapshot().settings };
        case 'settings.set':
          return actions.setSettings(payload.patch || {});

        case 'page.data':
          return { ok: true, ...(await actions.pageData()) };

        case 'window.minimise':
          win.minimize();
          return { ok: true };
        case 'window.maximise':
          if (win.isMaximized()) win.unmaximize();
          else win.maximize();
          return { ok: true, maximised: win.isMaximized() };
        case 'window.close':
          win.close();
          return { ok: true };

        case 'shell.openExternal': {
          const url = String(payload.url || '');
          if (!/^https?:/i.test(url)) return { ok: false, message: 'That link cannot be opened.' };
          await shell.openExternal(url);
          return { ok: true };
        }
        case 'update.check':
          return actions.checkForUpdate(Boolean(payload.force));
        case 'update.open':
          return actions.openUpdate();

        case 'default.state':
          return actions.defaultBrowser();
        case 'default.set':
          return actions.setDefaultBrowser();

        case 'download.list':
          return { ok: true, ...actions.downloadList() };
        case 'download.open':
          return actions.downloadOpen(payload.id);
        case 'download.show':
          return actions.downloadShow(payload.id);
        case 'download.pause':
          return actions.downloadPause(payload.id);
        case 'download.resume':
          return actions.downloadResume(payload.id);
        case 'download.cancel':
          return actions.downloadCancel(payload.id);
        case 'download.retry':
          return actions.downloadRetry(payload.id);
        case 'download.remove':
          return actions.downloadRemove(payload.id);
        case 'download.clear':
          return actions.downloadClear();
        case 'download.seen':
          return actions.downloadSeen();
        case 'download.folder':
          return actions.downloadFolder();
        case 'download.update':
          return actions.downloadStartUpdate();

        case 'app.quit':
          electron.app.quit();
          return { ok: true };

        default:
          return { ok: false, message: `Unknown action: ${type}` };
      }
    } catch (error) {
      return { ok: false, message: String(error && error.message || 'That did not work.') };
    }
  });
}
