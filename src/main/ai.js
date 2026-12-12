/* The assistant itself: one question in, an answer out, with one tool the
   model may call in between - read_tab, which asks the browser for the text of
   a page. The request shape is Gemini's, unchanged. */

import {
  MODEL, buildRequest, readAnswer, readCalls, readError, resolveTab, toolTurns,
} from '../shared/aicontext.js';

const MAX_STEPS = 4;

export function createAI({ account, tabs, userName = () => '', steps = MAX_STEPS }) {
  let busy = false;

  async function runTool(call) {
    if (call.name !== 'read_tab') {
      return { ok: false, text: `Unknown tool: ${call.name}. The only tool is read_tab.` };
    }
    const list = tabs.describe();
    const tab = resolveTab(list, call.args.tab);
    if (!tab) {
      return { ok: false, text: `No open tab matches ${JSON.stringify(String(call.args.tab || ''))}.` };
    }
    const read = await tabs.readText(tab.id);
    if (!read.ok) return { ok: false, text: read.message };
    return { ok: true, text: `Page: ${read.title || tab.title}\nAddress: ${read.url}\n\n${read.text}` };
  }

  /**
   * @param {string} question
   * @param {{contents?: object[], onTool?: (event: object) => void}} options
   */
  async function ask(question, { contents = [], onTool = null } = {}) {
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
        contents,
        userName: userName(),
        model: MODEL,
      });
      let body = request.body;
      for (let step = 0; step < steps; step += 1) {
        const result = await account.call('ai.generate', { model: request.model, body });
        if (!result.ok) {
          return { ok: false, message: readError(result.json) || 'The assistant did not answer.' };
        }
        const calls = readCalls(result.json);
        if (calls.length === 0) {
          const answer = readAnswer(result.json);
          if (!answer) return { ok: false, message: 'The assistant gave an empty answer.' };
          return { ok: true, text: answer };
        }
        const results = [];
        for (const call of calls) {
          const outcome = await runTool(call);
          results.push({ name: call.name, result: outcome.text });
          if (onTool) {
            onTool({ name: call.name, args: call.args, result: outcome.text, ok: outcome.ok });
          }
        }
        body = { ...body, contents: [...body.contents, ...toolTurns(result.json, results)] };
      }
      return { ok: false, message: 'The assistant kept asking for pages. Ask about one tab at a time.' };
    } finally {
      busy = false;
    }
  }

  return {
    ask,
    reset() { /* the conversation lives in the chat file now */ },
    get busy() {
      return busy;
    },
  };
}
