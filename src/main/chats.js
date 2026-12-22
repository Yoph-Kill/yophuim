/* Yoph AI conversations, kept where the website keeps them: a .yophchat file
   in /chats with {id, title, messages, contents}. The sidebar is the website's
   AI page in a column, so a conversation started here opens there, with its
   tool calls, and the other way round. Person-to-person chats in /data/chats
   are a different app and are not listed here. */

import {
  CHAT_DIR, CHAT_EXT, appendError, appendModel, appendTool, appendUser, chatFile,
  chatRows, contentsFrom, isAiChatFile, newChat, parseChat, slug, timeAgo,
} from '../shared/aichat.js';

const text = value => String(value == null ? '' : value).trim();

export function createChats({ account, ai, userName = () => '', now = () => Date.now(), onEvent = () => {} }) {
  let folderId = '';
  let list = [];
  let open = null;
  let error = '';
  let busy = false;
  let ephemeral = false;

  const call = (action, body) => account.call(action, body);
  const reason = (result, fallback) => {
    const json = result && result.json;
    const failure = json && json.error;
    return text(failure && (failure.message || failure)) || fallback;
  };

  const sender = () => {
    const user = account.state().user || {};
    if (!user.id) return null;
    /* The website draws this face from sender.avatar; without it every message
       in a chat started here showed a generic one there. */
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      avatar: { color: user.avatarColor || '', emoji: user.avatarEmoji || '', image: user.avatarImage || '' },
    };
  };

  /** /chats, made on the way if the account has never used the AI page. */
  async function folder() {
    if (folderId) return folderId;
    const listing = await call('files.list', {});
    const files = (listing.json && listing.json.files) || [];
    const found = files.find(file => file.type === 'folder' && file.path === CHAT_DIR);
    if (found) {
      folderId = found.id;
      return folderId;
    }
    const made = await call('files.mkdir', { name: 'chats', parentId: null });
    const madeFile = made.json && made.json.file;
    if (!madeFile || !madeFile.id) throw new Error(reason(made, 'The chats folder could not be made.'));
    folderId = madeFile.id;
    return folderId;
  }

  async function refresh() {
    if (ephemeral) {
      list = [];
      error = '';
      return { ok: true };
    }
    if (!account.state().signedIn) {
      list = [];
      return { ok: false, message: 'Sign in to see your chats.' };
    }
    const result = await call('files.list', {});
    if (!result.ok) {
      error = reason(result, 'Chats could not be loaded.');
      return { ok: false, message: error };
    }
    error = '';
    list = ((result.json && result.json.files) || [])
      .filter(isAiChatFile)
      .map(file => ({
        fileId: String(file.id),
        name: text(String(file.name || '').replace(/\.(yophchat|json)$/i, '')) || 'Chat',
        path: text(file.path),
        at: Date.parse(file.updatedAt) || 0,
        rev: Number(file.rev) || 0,
      }))
      .sort((a, b) => b.at - a.at);
    return { ok: true };
  }

  async function openChat(fileId) {
    const id = text(fileId);
    if (!id) return { ok: false, message: 'That chat is gone.' };
    const result = await call('files.get', { ids: [id] });
    const file = result.json && Array.isArray(result.json.files)
      ? result.json.files.find(item => String(item.id) === id && item.content != null)
      : null;
    if (!result.ok || !file) return { ok: false, message: reason(result, 'That chat could not be opened.') };
    open = { fileId: id, chat: parseChat(file.content, id) };
    return { ok: true, chat: state().current };
  }

  function start() {
    open = null;
    return { ok: true };
  }

  /** The website's own rule: a taken name gets -2, -3, so a new chat never
      writes over one that already has that title. */
  function freeName(base) {
    const taken = new Set(list.map(chat => chat.path));
    const wanted = CHAT_DIR + '/' + base;
    if (!taken.has(wanted)) return base;
    const stem = base.replace(/\.yophchat$/i, '');
    let n = 2;
    while (taken.has(`${CHAT_DIR}/${stem}-${n}${CHAT_EXT}`)) n += 1;
    return `${stem}-${n}${CHAT_EXT}`;
  }

  async function save() {
    if (!open) return { ok: false };
    if (ephemeral) return { ok: true };
    const content = JSON.stringify(chatFile(open.chat), null, 2);
    let result;
    if (open.fileId) {
      result = await call('files.put', { files: [{ id: open.fileId, content }] });
    } else {
      /* The list says which names are taken; ask for it if this chat is the
         first thing the sidebar has done. */
      if (!list.length) await refresh();
      const parent = await folder();
      const name = freeName(slug(open.chat.title) + CHAT_EXT);
      result = await call('files.put', {
        files: [{ name, parentId: parent, app: 'yoph-ai', content }],
      });
    }
    const row = result.json && Array.isArray(result.json.files) ? result.json.files[0] : null;
    if (!row || !row.id || row.error) {
      return { ok: false, message: text(row && row.error) || reason(result, 'That chat could not be saved.') };
    }
    open.fileId = String(row.id);
    open.chat.id = open.chat.id || String(row.id);
    return { ok: true };
  }

  /** One turn: keep the question, run the assistant (with its tool calls),
      keep the answer, then write the whole file back. */
  async function ask(question) {
    const asked = text(question);
    if (!asked) return { ok: false, message: 'Ask something first.' };
    if (busy) return { ok: false, message: 'One question at a time.' };
    if (!account.state().signedIn) return { ok: false, message: 'Sign in to ask Yoph AI.' };
    busy = true;
    try {
      if (!open) open = { fileId: '', chat: newChat({ at: now() }) };
      const chat = open.chat;
      appendUser(chat, asked, sender());
      onEvent();

      const answer = await ai.ask(asked, {
        contents: contentsFrom(chat).slice(0, -1),
        onTool: event => {
          appendTool(chat, event.name, event.args, event.result);
          onEvent();
        },
      });
      if (!answer.ok) {
        appendError(chat, answer.message);
        await save();
        return { ok: false, message: answer.message };
      }
      appendModel(chat, answer.text);
      const saved = await save();
      refresh().catch(() => {});
      return { ok: true, text: answer.text, ...(saved.ok ? {} : { message: saved.message }) };
    } catch (failure) {
      const message = text(failure && failure.message) || 'That did not work.';
      if (open) appendError(open.chat, message);
      return { ok: false, message };
    } finally {
      busy = false;
      onEvent();
    }
  }

  function state() {
    return {
      chats: list.map(chat => ({ ...chat, sub: timeAgo(chat.at, now()) })),
      current: open ? open.fileId : '',
      title: open ? open.chat.title : '',
      messages: open ? chatRows(open.chat) : [],
      error,
      busy,
      userName: userName(),
    };
  }

  return {
    refresh,
    open: openChat,
    setEphemeral(value) {
      ephemeral = Boolean(value);
      open = null;
      list = [];
      error = '';
    },
    start,
    ask,
    state,
    reset() {
      open = null;
      list = [];
    },
    get current() {
      return open ? open.fileId : '';
    },
  };
}
