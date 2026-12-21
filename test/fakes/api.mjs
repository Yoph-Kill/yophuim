/* A small in-memory Yoph API: the actions Yophuim uses, with the same
   shapes, revisions and error objects as the real one. */

export function createFakeApi({ user = { id: 'u1', username: 'ada', displayName: 'Ada' }, manifest = null } = {}) {
  const files = [];
  const calls = [];
  const chats = new Map();
  let seq = 0;
  let messageSeq = 0;
  /* Timestamps march forward so a listing has a stable order to sort by. */
  let clock = Date.UTC(2026, 0, 1);
  const stamp = () => new Date((clock += 60000)).toISOString();

  const nextId = prefix => prefix + (++seq);
  const pathOf = file => file.path;
  const parentPath = path => path.slice(0, path.lastIndexOf('/')) || '/';
  const join = (dir, name) => (dir === '/' ? '/' + name : dir + '/' + name);

  const reply = (json, status = 200) => ({
    ok: status < 400,
    status,
    json: async () => json,
  });

  const fail = (code, message) => reply({ error: { code, message } }, code);

  function chatMeta(file) {
    let parsed = {};
    try { parsed = JSON.parse(String(file.content || '{}')); } catch { parsed = {}; }
    return {
      id: String(parsed.id || file.id),
      fileId: String(file.id),
      path: String(file.path || ''),
      name: String(parsed.name || file.name || 'Chat').slice(0, 80),
      icon: parsed.icon || { color: '#dd7e6b', emoji: 'G', image: '' },
      adminId: String(parsed.adminId || ''),
      adminName: String(parsed.adminName || 'Admin'),
      createdAt: Number(parsed.createdAt) || Date.now(),
      updatedAt: Number(parsed.updatedAt) || Date.now(),
      access: 'owner',
    };
  }

  function meta(file) {
    return {
      id: file.id, name: file.name, path: file.path, type: file.type,
      rev: file.rev, size: file.content.length, app: file.app || '',
      updatedAt: file.updatedAt || '', createdAt: file.createdAt || '',
    };
  }

  /* Tokens the server will honour. A session made on the site is one of
     these; a test mints its own to stand in for one. */
  const state = { down: false, validTokens: new Set(['token-1']) };
  let vault = null;
  let passwordRows = [];
  let passwordSeq = 0;

  async function handle(action, body, token = '') {
    if (state.down) return fail(500, 'The server is busy.');
    switch (action) {
      case 'auth.login':
        if (body.password !== 'password') return fail(403, 'That username and password do not match.');
        return reply({ token: 'token-1', user, admin: false });
      case 'auth.session':
        if (!state.validTokens.has(token)) return fail(401, 'That session has ended.');
        return reply({ user, admin: false, serverTime: new Date().toISOString() });
      case 'auth.logout':
        return reply({ ok: true });
      case 'files.list':
        return reply({ files: files.map(meta), serverTime: new Date().toISOString() });
      case 'files.mkdir': {
        const parent = body.parentId ? files.find(file => file.id === body.parentId) : null;
        const path = join(parent ? parent.path : '/', body.name);
        const twin = files.find(file => file.path === path);
        if (twin) return reply({ file: meta(twin) });
        const file = {
          id: nextId('f'), parentId: parent ? parent.id : null, name: body.name,
          path, type: 'folder', content: '', rev: 1, app: '',
          createdAt: stamp(), updatedAt: stamp(),
        };
        files.push(file);
        return reply({ file: meta(file) });
      }
      case 'files.get':
        return reply({
          files: (body.ids || []).map(id => {
            const file = files.find(item => item.id === id);
            return file ? { id: file.id, content: file.content } : { id, error: 'gone' };
          }),
        });
      case 'files.put': {
        const out = [];
        for (const item of body.files || []) {
          if (item.id) {
            const file = files.find(entry => entry.id === item.id);
            if (!file) {
              out.push({ id: item.id, error: 'That file is gone.' });
              continue;
            }
            if (item.baseRev != null && Number(item.baseRev) !== Number(file.rev)) {
              out.push({ id: file.id, conflict: { rev: file.rev } });
              continue;
            }
            file.content = item.content;
            file.rev += 1;
            file.updatedAt = stamp();
            out.push({ id: file.id, rev: file.rev, path: file.path });
            continue;
          }
          const parent = item.parentId ? files.find(file => file.id === item.parentId) : null;
          const path = join(parent ? parent.path : '/', item.name);
          const twin = files.find(file => file.path === path);
          if (twin) {
            twin.content = item.content;
            twin.rev += 1;
            out.push({ id: twin.id, rev: twin.rev, path: twin.path });
            continue;
          }
          const file = {
            id: nextId('f'), parentId: parent ? parent.id : null, name: item.name,
            path, type: 'file', content: item.content, rev: 1, app: item.app || '',
            createdAt: stamp(), updatedAt: stamp(),
          };
          files.push(file);
          out.push({ id: file.id, rev: file.rev, path: file.path });
        }
        return reply({ files: out });
      }
      case 'chats.list': {
        const rows = files
          .filter(file => file.type === 'file' && file.path.startsWith('/data/chats/'))
          .map(file => {
            const stored = chats.get(file.id) || [];
            const last = stored[stored.length - 1] || null;
            const meta = chatMeta(file);
            return { ...meta, lastMessage: last ? { ...last } : null };
          })
          .sort((a, b) => b.updatedAt - a.updatedAt);
        return reply({ chats: rows });
      }
      case 'chats.messages': {
        const file = files.find(entry => entry.id === body.fileId);
        if (!file) return fail(404, 'That chat is gone.');
        return reply({
          chat: chatMeta(file),
          messages: (chats.get(file.id) || []).slice(),
          removed: [],
          seq: (chats.get(file.id) || []).length,
          hasMore: false,
        });
      }
      case 'chats.send':
      case 'chats.ai': {
        const file = files.find(entry => entry.id === body.fileId);
        if (!file) return fail(404, 'That chat is gone.');
        const kind = action === 'chats.ai' ? 'ai' : 'text';
        const row = {
          id: 'm' + (++messageSeq),
          clientId: String(body.clientId || ''),
          seq: messageSeq,
          at: Date.now(),
          authorId: kind === 'ai' ? 'ai' : user.id,
          authorName: kind === 'ai' ? 'Yoph AI' : (user.displayName || user.username),
          kind,
          text: String(body.text || ''),
          file: null,
        };
        const list = chats.get(file.id) || [];
        list.push(row);
        chats.set(file.id, list);
        return reply({ message: { ...row } });
      }
      case 'passwords.get':
        return reply({ vault });
      case 'passwords.saveVault':
        if (vault && body.replace !== true) return fail(409, 'A password vault already exists for this account.');
        vault = {
          salt: body.salt, iterations: body.iterations, iv: body.iv,
          wrappedKey: body.wrappedKey, updatedAt: stamp(),
        };
        return reply({ ok: true });
      case 'passwords.list':
        return reply({ entries: passwordRows.map(row => ({ ...row })) });
      case 'passwords.save': {
        if (!vault) return fail(409, 'Unlock your password vault first.');
        const found = passwordRows.find(row => row.origin === body.origin);
        if (found) {
          found.iv = body.iv;
          found.cipher = body.cipher;
          found.updatedAt = stamp();
          return reply({ entry: { id: found.id, origin: found.origin } });
        }
        const row = {
          id: 'pw_' + (++passwordSeq), origin: body.origin, iv: body.iv,
          cipher: body.cipher, updatedAt: stamp(),
        };
        passwordRows.push(row);
        return reply({ entry: { id: row.id, origin: row.origin } });
      }
      case 'passwords.remove': {
        const before = passwordRows.length;
        passwordRows = passwordRows.filter(row => row.id !== body.id);
        if (passwordRows.length === before) return fail(404, 'That saved password is gone.');
        return reply({ ok: true });
      }
      case 'passwords.reset':
        vault = null;
        passwordRows = [];
        return reply({ ok: true });
      case 'ai.generate': {
        const sent = body.body || {};
        const contents = sent.contents || [];
        const asked = contents.filter(turn => turn.role === 'user')
          .map(turn => turn.parts.map(part => part.text || '').join(' ')).join(' ');
        const toolResult = contents
          .flatMap(turn => turn.parts || [])
          .find(part => part.functionResponse);
        if (toolResult) {
          const said = String(toolResult.functionResponse.response.result || '');
          return reply({
            candidates: [{
              content: {
                role: 'model',
                parts: [{ text: 'That page says: ' + said.split('\n').pop() }],
              },
            }],
          });
        }
        if (/what does .* (say|contain)|read the page|summar/i.test(asked)) {
          return reply({
            candidates: [{
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'read_tab', args: { tab: '1' } } }],
              },
            }],
          });
        }
        return reply({
          candidates: [{
            content: {
              parts: [{ text: 'You have ' + (sent.systemInstruction.parts[0].text.match(/^\d+\./gm) || []).length + ' tabs.' }],
            },
          }],
        });
      }
      default:
        return fail(404, 'Unknown action: ' + action);
    }
  }

  const urls = [];

  return {
    files,
    chats,
    calls,
    urls,
    get down() { return state.down; },
    set down(value) { state.down = Boolean(value); },
    fetch: async (url, init) => {
      urls.push(String(url));
      if (manifest && String(url).includes('latest.json')) {
        return { ok: true, status: 200, json: async () => manifest };
      }
      const body = JSON.parse(init.body || '{}');
      /* The token each call carried, so a test can say which session was
         used rather than only which action was asked for. */
      const auth = String((init.headers && (init.headers.Authorization || init.headers.authorization)) || '');
      const token = auth.replace(/^Bearer\s+/i, '');
      calls.push({ ...body, token });
      return handle(body.action, body, token);
    },
    /** A second device writing straight into the account. */
    writeRemote(name, content) {
      const folder = files.find(file => file.path === '/data/yophuim');
      const path = '/data/yophuim/' + name;
      const existing = files.find(file => file.path === path);
      if (existing) {
        existing.content = content;
        existing.rev += 1;
        return existing;
      }
      const file = {
        id: nextId('f'), parentId: folder ? folder.id : null, name,
        path, type: 'file', content, rev: 1, app: 'yophuim',
      };
      files.push(file);
      return file;
    },
    readRemote(name) {
      const file = files.find(item => item.path === '/data/yophuim/' + name);
      return file ? file.content : null;
    },
    actions: () => calls.map(call => call.action),
    /** A token the server accepts, as a sign-in elsewhere would have made. */
    mint: token => state.validTokens.add(String(token)),
    pathOf,
    parentPath,
  };
}
