/* Yoph AI conversations as the website stores them: a file in /chats whose
   body is {id, title, messages, contents}. The website's AI page reads the
   same file, so a conversation started in the sidebar opens there and the
   other way round. Nothing here touches the network. */

export const CHAT_DIR = '/chats';
export const CHAT_EXT = '.yophchat';

const text = value => String(value == null ? '' : value).trim();

/** How long ago a conversation was touched, in the words the lists use. */
export function timeAgo(at, now = Date.now()) {
  const then = Number(at) || 0;
  if (!then) return '';
  const seconds = Math.round((now - then) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 90) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + ' h ago';
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : days + ' days ago';
}

/** /chats/which-tab.yophchat - the AI page's own folder and extension. */
export function isAiChatPath(path) {
  const value = String(path || '');
  if (!value.startsWith(CHAT_DIR + '/')) return false;
  return /\.(yophchat|json)$/i.test(value);
}

export function isAiChatFile(file) {
  return Boolean(file) && file.type !== 'folder' && isAiChatPath(file.path);
}

/** A name the site would give the same chat: lower case, dashes, no edges. */
export function slug(title, limit = 48) {
  const base = text(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, limit)
    .replace(/-+$/g, '');
  return base || 'chat';
}

export function chatTitle(question, limit = 60) {
  const clean = text(question).replace(/\s+/g, ' ');
  if (!clean) return 'New chat';
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return (space > limit * 0.6 ? cut.slice(0, space) : cut).trim();
}

export function newChat({ id, title = 'New chat', at = Date.now() } = {}) {
  return {
    id: text(id) || 'chat-' + at.toString(36) + Math.random().toString(36).slice(2, 5),
    title,
    created: at,
    updated: at,
    messages: [],
    contents: [],
  };
}

/** Whatever is in the file, in the shape the sidebar draws. */
export function parseChat(content, fallbackId = '') {
  let body = content;
  if (typeof content === 'string') {
    try {
      body = JSON.parse(content || '{}');
    } catch {
      body = {};
    }
  }
  if (!body || typeof body !== 'object') body = {};
  const messages = Array.isArray(body.messages)
    ? body.messages
      .filter(row => row && typeof row === 'object')
      .map(row => ({ ...row, role: text(row.role) || 'user', text: String(row.text == null ? '' : row.text) }))
      .filter(row => row.role === 'tool' || row.text)
    : [];
  return {
    id: text(body.id) || text(fallbackId),
    title: text(body.title) || 'New chat',
    created: Number(body.created) || 0,
    updated: Number(body.updated) || 0,
    messages,
    contents: Array.isArray(body.contents) ? body.contents : [],
  };
}

/** One row per message, in the words the sidebar shows. */
export function chatRows(chat) {
  const rows = (chat && chat.messages) || [];
  return rows.map((row, index) => {
    const role = text(row.role);
    if (role === 'tool') {
      return {
        key: 'r' + index,
        who: 'tool',
        name: text(row.name),
        args: row.args && typeof row.args === 'object' ? row.args : {},
        ok: !String(row.result || '').startsWith('Error'),
        text: String(row.result == null ? '' : row.result),
      };
    }
    if (role === 'model') return { key: 'r' + index, who: 'ai', text: String(row.text || '') };
    if (role === 'error') return { key: 'r' + index, who: 'system', text: String(row.text || '') };
    return { key: 'r' + index, who: 'me', text: String(row.text || ''), sender: row.sender || null };
  });
}

export function appendUser(chat, question, sender = null) {
  const body = text(question);
  if (!body) return chat;
  chat.messages.push({ role: 'user', text: body, ...(sender ? { sender } : {}) });
  chat.contents.push({ role: 'user', parts: [{ text: body }] });
  if (!chat.title || chat.title === 'New chat') chat.title = chatTitle(body);
  chat.updated = Date.now();
  return chat;
}

export function appendModel(chat, answer) {
  const body = String(answer == null ? '' : answer);
  if (!body) return chat;
  chat.messages.push({ role: 'model', text: body });
  chat.contents.push({ role: 'model', parts: [{ text: body }] });
  chat.updated = Date.now();
  return chat;
}

export function appendTool(chat, name, args, result) {
  chat.messages.push({
    role: 'tool',
    name: text(name),
    args: args && typeof args === 'object' ? args : {},
    result: String(result == null ? '' : result),
  });
  chat.updated = Date.now();
  return chat;
}

export function appendError(chat, message) {
  chat.messages.push({ role: 'error', text: String(message || 'That did not work.') });
  chat.updated = Date.now();
  return chat;
}

/** The turns Gemini gets: what was said, not the tool chatter. */
export function contentsFrom(chat) {
  const contents = [];
  for (const row of (chat && chat.messages) || []) {
    if (row.role === 'user' && row.text) contents.push({ role: 'user', parts: [{ text: row.text }] });
    if (row.role === 'model' && row.text) contents.push({ role: 'model', parts: [{ text: row.text }] });
  }
  return contents.slice(-12);
}

/** What gets written to /chats: the site's own shape, keys in a stable order. */
export function chatFile(chat) {
  return {
    id: chat.id,
    title: chat.title || 'New chat',
    created: Number(chat.created) || Date.now(),
    updated: Number(chat.updated) || Date.now(),
    messages: chat.messages || [],
    contents: chat.contents || [],
  };
}
