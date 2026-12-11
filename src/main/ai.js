/* The sidebar. One short conversation, rebuilt with the tab list on every
   turn, so the answer always knows what is open right now. */

import { MODEL, buildRequest, readAnswer, readError } from '../shared/aicontext.js';

export function createAI({ account, tabs, userName = () => '' }) {
  const history = [];
  let busy = false;

  async function ask(question) {
    const text = String(question || '').trim();
    if (!text) return { ok: false, message: 'Ask something first.' };
    if (busy) return { ok: false, message: 'One question at a time.' };
    if (!account.state().signedIn) {
      return { ok: false, message: 'Sign in to ask Yoph AI.' };
    }
    busy = true;
    try {
      const request = buildRequest({
        question: text,
        tabs: tabs.describe(),
        history,
        userName: userName(),
        model: MODEL,
      });
      const result = await account.call('ai.generate', { model: request.model, body: request.body });
      if (!result.ok) {
        return { ok: false, message: readError(result.json) || 'The assistant did not answer.' };
      }
      const answer = readAnswer(result.json);
      if (!answer) return { ok: false, message: 'The assistant gave an empty answer.' };
      history.push({ role: 'user', text });
      history.push({ role: 'model', text: answer });
      while (history.length > 8) history.shift();
      return { ok: true, text: answer };
    } finally {
      busy = false;
    }
  }

  return {
    ask,
    reset() {
      history.length = 0;
    },
    get busy() {
      return busy;
    },
    history: () => history.slice(),
  };
}
