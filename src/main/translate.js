/* Page translation. The text goes to the same free MyMemory service that
   Yoph Suite's Translate app uses; Google's public translate endpoint is a
   fallback when MyMemory's daily quota is exhausted. Only the page's visible
   words are sent, and only while the setting is on. */

const MYMEMORY = 'https://api.mymemory.translated.net/get';
const GOOGLE = 'https://translate.googleapis.com/translate_a/single';
const MAX_TEXTS = 300;
const MAX_CHARS = 24000;
const MAX_TEXT = 500;
const BATCH_CHARS = 450;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function createTranslator({ fetchImpl = globalThis.fetch, timeoutMs = 15000, delayMs = 120 } = {}) {
  const cache = new Map();

  async function request(url) {
    if (typeof fetchImpl !== 'function') throw new Error('Translation is not available.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!response || !response.ok) throw new Error('The translation service did not answer.');
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function mymemory(text, from, to) {
    const query = new URLSearchParams({ q: text, langpair: `${from || 'Autodetect'}|${to}` });
    const data = await request(`${MYMEMORY}?${query}`);
    const translated = data && data.responseData && data.responseData.translatedText;
    if (Number(data && data.responseStatus) === 429
      || !translated
      || /MYMEMORY WARNING/i.test(String(translated))
      || data.quotaFinished) {
      throw new Error('MyMemory is unavailable.');
    }
    return {
      text: String(translated),
      detected: String((data.responseData && data.responseData.detectedLanguage) || ''),
    };
  }

  async function google(text, from, to) {
    const query = new URLSearchParams({
      client: 'gtx',
      sl: from && from !== 'Autodetect' ? from : 'auto',
      tl: to,
      dt: 't',
      q: text,
    });
    const data = await request(`${GOOGLE}?${query}`);
    const parts = Array.isArray(data && data[0]) ? data[0] : [];
    const translated = parts.map(part => (Array.isArray(part) ? part[0] : '')).join('');
    if (!translated) throw new Error('The translation service did not answer.');
    return { text: translated, detected: String((data && data[2]) || '') };
  }

  async function chunk(text, from, to) {
    const key = `${from}|${to}|${text}`;
    if (cache.has(key)) return cache.get(key);
    let result;
    try {
      result = await mymemory(text, from, to);
    } catch {
      result = await google(text, from, to);
    }
    cache.set(key, result);
    if (cache.size > 800) cache.delete(cache.keys().next().value);
    return result;
  }

  function groups(texts) {
    const found = [];
    let group = [];
    let length = 0;
    for (const text of texts) {
      const next = length + text.length + (group.length ? 1 : 0);
      if (group.length && next > BATCH_CHARS) {
        found.push(group);
        group = [];
        length = 0;
      }
      group.push(text);
      length += text.length + (group.length > 1 ? 1 : 0);
    }
    if (group.length) found.push(group);
    return found;
  }

  async function translate(texts, { from = 'Autodetect', to = 'en' } = {}) {
    const source = /^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(String(from)) ? String(from) : 'Autodetect';
    const target = /^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(String(to)) ? String(to) : 'en';
    const input = Array.isArray(texts) ? texts.slice(0, MAX_TEXTS) : [];
    let budget = MAX_CHARS;
    const list = input.map(value => {
      const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
      if (!text) return '';
      if (text.length > budget) return '';
      budget -= text.length;
      return text;
    });
    const translations = new Array(list.length).fill('');
    let detected = '';
    let first = true;

    for (const group of groups(list.filter(Boolean))) {
      let result;
      try {
        result = await chunk(group.join('\n'), source, target);
      } catch {
        return { ok: false, message: 'The translation service did not answer.' };
      }
      if (first) {
        detected = result.detected;
        first = false;
        /* A page whose own language tag is English never reaches here. When
           the service says the sample is English too, leave the page alone. */
        if (source === 'Autodetect' && /^en\b/i.test(detected)) {
          return { ok: true, english: true, detected, translations: list.slice() };
        }
      }
      let lines = String(result.text || '').split(/\r?\n/);
      if (lines.length !== group.length) {
        /* The service sometimes joins or splits lines. Translate this small
           group one item at a time rather than putting the wrong words back. */
        lines = [];
        for (const text of group) {
          try {
            const one = await chunk(text, source, target);
            lines.push(one.text);
          } catch {
            lines.push(text);
          }
          if (delayMs) await sleep(delayMs);
        }
      }
      let offset = 0;
      for (let index = 0; index < list.length && offset < group.length; index += 1) {
        if (list[index] !== group[offset]) continue;
        translations[index] = String(lines[offset] || '');
        offset += 1;
      }
      if (delayMs) await sleep(delayMs);
    }

    return { ok: true, english: false, detected, translations };
  }

  return { translate };
}
