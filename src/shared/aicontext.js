/* What the sidebar sends to the assistant and how it reads the answer back.
   The assistant sees the tab list, and can ask for the text of one tab with a
   tool call: the browser reads it from the page itself and hands it over. */

export const MODEL = 'gemini-3.5-flash-lite';

export const READ_LIMIT = 16000;

export const SYSTEM = [
  'You are Yoph AI, the assistant built into Yophuim, a browser for Windows and macOS.',
  'The person is reading a web page and has a sidebar open next to it.',
  'You are given the list of their open tabs, in strip order, numbered from 1.',
  'You cannot see a page until you ask for it: call read_tab with the tab number (or part of its',
  "title or address) and you are given that page's visible text, with the markup and scripts removed.",
  'Use read_tab when the question is about what a page says. Do not guess at a page you have not read.',
  'For the wider web use web_search (Yoph Search powers it), web_read for one address, wiki for',
  'a Wikipedia summary, and weather for a place or for the current location when no place is named.',
  'Use the tool names verbatim.',
  'Answer in the language the person writes in. Be brief: two or three short paragraphs at most,',
  'and use a short Markdown list when you are naming several things.',
  'Never invent a page, a link, a price or a fact you were not given.',
].join(' ');

export const TAB_TOOL = {
  name: 'read_tab',
  description: 'Read the visible text of one open tab. Returns the page text with HTML and scripts removed.',
  parameters: {
    type: 'object',
    properties: {
      tab: {
        type: 'string',
        description: 'The tab number from the list (1 is the first tab), or part of its title or address.',
      },
    },
    required: ['tab'],
  },
};

export const WEB_SEARCH_TOOL = {
  name: 'web_search',
  description: 'Search the web with Yoph Search and return the top results with their addresses. Use it for anything current or outside the open tabs.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to find out, in a few words.' },
    },
    required: ['query'],
  },
};

export const WEB_READ_TOOL = {
  name: 'web_read',
  description: 'Read one web page and return its visible text. Use it when the person gives a link, or when a search result needs more than the summary.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The full address, starting with https://' },
    },
    required: ['url'],
  },
};

export const WIKI_TOOL = {
  name: 'wiki',
  description: 'The first paragraphs of the Wikipedia article about something. Good for people, places, things and history.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'The subject, as a name.' },
    },
    required: ['query'],
  },
};

export const WEATHER_TOOL = {
  name: 'weather',
  description: 'The weather now and for the next three days in a place, or where the person is when no place is given. Use it for planning questions such as whether it will rain.',
  parameters: {
    type: 'object',
    properties: {
      place: { type: 'string', description: 'A town or city, such as "Bristol" or "Lisbon, Portugal". Leave it out for the current location.' },
    },
    required: [],
  },
};

export const TOOLS = [TAB_TOOL, WEB_SEARCH_TOOL, WEB_READ_TOOL, WIKI_TOOL, WEATHER_TOOL];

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
 * @param {{question?: string, tabs: object[], history?: object[], contents?: object[], userName?: string, model?: string, now?: string}} input
 * @returns {{model: string, body: object}}
 */
export function buildRequest(input) {
  const question = String(input.question || '').trim();
  const history = Array.isArray(input.contents) ? input.contents.slice(-12)
    : Array.isArray(input.history)
      ? input.history.slice(-8)
        .filter(turn => turn && turn.text)
        .map(turn => ({
          role: turn.role === 'model' ? 'model' : 'user',
          parts: [{ text: String(turn.text).slice(0, 4000) }],
        }))
      : [];
  const contents = history.slice();
  if (question) contents.push({ role: 'user', parts: [{ text: question.slice(0, 4000) }] });
  if (contents.length === 0) throw new Error('Ask something first.');
  return {
    model: input.model || MODEL,
    body: {
      systemInstruction: { parts: [{ text: systemPrompt(input.tabs, input) }] },
      contents,
      tools: [{ functionDeclarations: TOOLS }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 1024,
        topP: 0.95,
      },
    },
  };
}

/** Gemini answers with candidates[].content.parts[]; text and calls can mix. */
export function readParts(json) {
  const parts = json && json.candidates && json.candidates[0]
    && json.candidates[0].content && json.candidates[0].content.parts;
  return Array.isArray(parts) ? parts : [];
}

export function readAnswer(json) {
  return readParts(json)
    .map(part => String((part && part.text) || ''))
    .join('')
    .trim();
}

/** The function calls in one answer, in the order the model asked for them. */
export function readCalls(json) {
  return readParts(json)
    .filter(part => part && part.functionCall && part.functionCall.name)
    .map(part => ({
      name: String(part.functionCall.name),
      args: part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {},
    }));
}

/**
 * The turns to add before asking again: the model's own call, then one
 * functionResponse per result. Gemini wants the call echoed back verbatim.
 */
export function toolTurns(json, results) {
  const parts = readParts(json).filter(part => part && (part.text || part.functionCall));
  const turns = [];
  if (parts.length) turns.push({ role: 'model', parts });
  turns.push({
    role: 'user',
    parts: (results || []).map(result => ({
      functionResponse: {
        name: String(result.name || ''),
        response: { result: String(result.result == null ? '' : result.result) },
      },
    })),
  });
  return turns;
}

/** "2", "docs", "example.com/docs" -> the tab the person means, or null. */
export function resolveTab(tabs, key) {
  const list = tabs || [];
  const wanted = String(key == null ? '' : key).trim();
  if (!wanted || list.length === 0) return null;
  if (/^\d+$/.test(wanted)) {
    const index = Number(wanted) - 1;
    return list[index] || null;
  }
  const lower = wanted.toLowerCase();
  return list.find(tab => String(tab.title || '').toLowerCase().includes(lower))
    || list.find(tab => String(tab.url || '').toLowerCase().includes(lower))
    || null;
}

/** Page text as a person would read it: no runs of blank lines, no runaway size. */
export function cleanText(raw, limit = READ_LIMIT) {
  const value = String(raw == null ? '' : raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (value.length <= limit) return value;
  return value.slice(0, limit).replace(/\s+\S*$/, '') + '…';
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
