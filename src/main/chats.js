/* Yoph AI conversations, kept as real Yoph chats. A chat is a file in
   /data/chats that the website shows in its Chats app, and the messages live in
   the server's own table, so a conversation started here can be read on the
   website and the other way round. */

const DIR = '/data/chats';
const APP = 'yoph-chats';
const ACCENT = '#dd7e6b';

const text = value => String(value == null ? '' : value).trim();

/** The first question names the chat, the way a new conversation is named. */
export function chatName(question, limit = 60) {
  const clean = text(question).replace(/\s+/g, ' ');
  if (!clean) return 'New chat';
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return (space > limit * 0.6 ? cut.slice(0, space) : cut).trim();
}

export function messageView(row) {
  const kind = text(row && row.kind) || 'text';
  const author = text(row && row.authorName);
  return {
    id: text(row && row.id),
    at: Number(row && row.at) || 0,
    kind,
    author,
    who: kind === 'ai' ? 'ai' : kind === 'system' ? 'system' : 'me',
    text: text(row && row.text),
  };
}

export function createChats({ account, ai, userName = () => '', now = () => Date.now() }) {
  let folderId = '';
  let list = [];
  let current = '';
  let messages = [];
  let error = '';
  let busy = false;

  const call = (action, body) => account.call(action, body);
  const reason = (result, fallback) => {
    const json = result && result.json;
    const failure = json && json.error;
    return text(failure && (failure.message || failure)) || fallback;
  };

  /** /data/chats, made on the way if the account has never used chats. The
      website reads the same folder, so a conversation started here shows up
      there and the other way round. */
  async function folder() {
    if (folderId) return folderId;
    const listing = await call('files.list', {});
    const files = (listing.json && listing.json.files) || [];
    const at = path => files.find(file => file.type === 'folder' && file.path === path);
    const found = at(DIR);
    if (found) {
      folderId = found.id;
      return folderId;
    }
    let data = at('/data');
    if (!data) {
      const made = await call('files.mkdir', { name: 'data', parentId: null });
      data = made.json && made.json.file;
      if (!data || !data.id) throw new Error(reason(made, 'The data folder could not be made.'));
    }
    const made = await call('files.mkdir', { name: 'chats', parentId: data.id });
    const folderFile = made.json && made.json.file;
    if (!folderFile || !folderFile.id) throw new Error(reason(made, 'The chats folder could not be made.'));
    folderId = folderFile.id;
    return folderId;
  }

  async function refresh() {
    if (!account.state().signedIn) {
      list = [];
      return { ok: false, message: 'Sign in to see your chats.' };
    }
    const result = await call('chats.list', {});
    if (!result.ok) {
      error = reason(result, 'Chats could not be loaded.');
      return { ok: false, message: error };
    }
    error = '';
    list = ((result.json && result.json.chats) || []).map(chat => ({
      fileId: text(chat.fileId),
      name: text(chat.name) || 'Chat',
      at: Number((chat.lastMessage && chat.lastMessage.at) || chat.updatedAt) || 0,
      preview: text(chat.lastMessage && chat.lastMessage.text),
    }));
    return { ok: true };
  }

  async function open(fileId) {
    const id = text(fileId);
    if (!id) return { ok: false, message: 'That chat is gone.' };
    const result = await call('chats.messages', { fileId: id, after: 0, limit: 100 });
    if (!result.ok) return { ok: false, message: reason(result, 'That chat could not be opened.') };
    current = id;
    messages = ((result.json && result.json.messages) || []).map(messageView);
    ai.reset();
    return { ok: true };
  }

  async function create(name) {
    const person = account.state().user || {};
    const parent = await folder();
    const id = 'g_' + now().toString(36) + Math.random().toString(36).slice(2, 6);
    const label = chatName(name);
    const body = {
      app: APP,
      version: 2,
      id,
      name: label,
      icon: { color: ACCENT, emoji: '✦', image: '' },
      adminId: text(person.id),
      adminName: text(person.displayName || person.username) || 'Yoph AI',
      createdAt: now(),
      updatedAt: now(),
      messages: [],
    };
    const result = await call('files.put', {
      files: [{ name: id + '.json', parentId: parent, app: APP, content: JSON.stringify(body, null, 2) }],
    });
    const file = result.json && Array.isArray(result.json.files) ? result.json.files[0] : null;
    if (!file || !file.id || file.error) {
      return { ok: false, message: text(file && file.error) || reason(result, 'That chat could not be saved.') };
    }
    current = String(file.id);
    messages = [];
    ai.reset();
    await refresh();
    return { ok: true, fileId: current };
  }

  async function post(action, body) {
    const result = await call(action, body);
    if (!result.ok) return { ok: false, message: reason(result, 'That message did not send.') };
    const row = result.json && result.json.message;
    if (row) messages = messages.concat(messageView(row));
    return { ok: true, message: row ? messageView(row) : null };
  }

  const send = body => post('chats.send', body);
  const postAi = body => post('chats.ai', body);

  /** One turn: make sure there is a chat, keep the question, then the answer. */
  async function ask(question) {
    const asked = text(question);
    if (!asked) return { ok: false, message: 'Ask something first.' };
    if (busy) return { ok: false, message: 'One question at a time.' };
    if (!account.state().signedIn) return { ok: false, message: 'Sign in to ask Yoph AI.' };
    busy = true;
    try {
      if (!current) {
        const made = await create(asked);
        if (!made.ok) return made;
      }
      const sent = await send({
        fileId: current,
        text: asked,
        clientId: 'uim-' + now() + '-' + Math.random().toString(36).slice(2, 8),
      });
      if (!sent.ok) return sent;
      const answer = await ai.ask(asked);
      if (!answer.ok) return { ok: false, message: answer.message, asked: sent.message };
      const posted = await postAi({
        fileId: current,
        text: answer.text,
        clientId: 'uim-ai-' + now() + '-' + Math.random().toString(36).slice(2, 8),
      });
      refresh().catch(() => {});
      return {
        ok: true,
        asked: sent.message,
        message: posted.ok ? posted.message : null,
        text: answer.text,
      };
    } catch (failure) {
      return { ok: false, message: text(failure && failure.message) || 'That did not work.' };
    } finally {
      busy = false;
    }
  }

  return {
    refresh,
    open,
    create,
    ask,
    start() {
      current = '';
      messages = [];
      ai.reset();
      return { ok: true };
    },
    reset() {
      current = '';
      messages = [];
      list = [];
      ai.reset();
    },
    state: () => ({
      chats: list,
      current,
      messages: messages.slice(),
      error,
      busy,
      userName: userName(),
    }),
    get current() {
      return current;
    },
  };
}
