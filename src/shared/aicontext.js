/* What the sidebar sends to the assistant and how it reads the answer back.
   The assistant cannot see a page: it sees the tab list. The prompt says so,
   in those words, so it does not pretend to have read a page. */

export const MODEL = 'gemini-3.5-flash-lite';

export const SYSTEM = [
  'You are Yoph AI, the assistant built into Yophuim, a browser for Windows and macOS.',
  'The person is reading a web page and has a sidebar open next to it.',
  'You are given the list of their open tabs. You cannot see what is inside those pages:',
  'you only know each title and address. Say so plainly if a question needs the page contents,',
  'and offer what you can do with the title and address, or suggest copying the text in.',
  'Answer in the language the person writes in. Be brief: two or three short paragraphs at most.',
  'Never invent a page, a link, a price or a fact you were not given.',
].join(' ');

export function tabDigest(tabs, { limit = 25, maxTitle = 90 } = {}) {
  const rows = (tabs || []).slice(0, limit);
  if (rows.length === 0) return 'No tabs are open.';
  return rows.map((tab, index) => {
    const title = String(tab.title || tab.url || 'Untitled').replace(/\s+/g, ' ').slice(0, maxTitle);
    const marker = tab.active ? ' [reading now]' : '';
    return `${index + 1}. ${title}${marker}\n   ${String(tab.url || '')}`;
  }).join('\n');
}

export function systemPrompt(tabs, { userName = '', now = new Date().toISOString() } = {}) {
  const who = userName ? `The person's name is ${userName}.` : '';
  return [
    SYSTEM,
    who,
    `The date is ${now.slice(0, 10)}.`,
    'Open tabs, in strip order:',
    tabDigest(tabs),
  ].filter(Boolean).join('\n\n');
}

/**
 * @param {{question: string, tabs: object[], history?: object[], userName?: string, model?: string, now?: string}} input
 * @returns {{model: string, body: object}}
 */
export function buildRequest(input) {
  const question = String(input.question || '').trim();
  if (!question) throw new Error('Ask something first.');
  const history = Array.isArray(input.history) ? input.history.slice(-8) : [];
  const contents = history
    .filter(turn => turn && turn.text)
    .map(turn => ({
      role: turn.role === 'model' ? 'model' : 'user',
      parts: [{ text: String(turn.text).slice(0, 4000) }],
    }));
  contents.push({ role: 'user', parts: [{ text: question.slice(0, 4000) }] });
  return {
    model: input.model || MODEL,
    body: {
      systemInstruction: { parts: [{ text: systemPrompt(input.tabs, input) }] },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 1024,
        topP: 0.95,
      },
    },
  };
}

/** Gemini answers with candidates[].content.parts[].text. */
export function readAnswer(json) {
  const parts = json && json.candidates && json.candidates[0]
    && json.candidates[0].content && json.candidates[0].content.parts;
  if (!Array.isArray(parts)) return '';
  return parts.map(part => String(part && part.text || '')).join('').trim();
}

/** The API wraps failures as {error:{code,message}}; Gemini's own shape is the same. */
export function readError(json) {
  if (!json || typeof json !== 'object') return '';
  const error = json.error;
  if (!error) return '';
  if (typeof error === 'string') return error;
  return String(error.message || 'The assistant did not answer.');
}

/** A short, plain label for the chip above a reply. */
export function label(tabs) {
  const count = (tabs || []).length;
  if (count === 0) return 'No tabs open';
  if (count === 1) return '1 tab open';
  return `${count} tabs open`;
}
