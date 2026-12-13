/* The assistant itself: one question in, an answer out, with the tools the
   website's Yoph AI has - read_tab, web_search, web_read, wiki and weather.
   Web search goes through Yoph Search, so both assistants see the same web. */

import {
  MODEL, buildRequest, cleanText, readAnswer, readCalls, readError, resolveTab, toolTurns,
} from '../shared/aicontext.js';

const MAX_STEPS = 4;
const SEARCH_API = 'https://yoph-search.yoph-tools.workers.dev';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function plainHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function weatherWords(code) {
  const n = Number(code);
  if (n === 0) return 'clear';
  if (n <= 2) return 'mostly clear';
  if (n <= 3) return 'cloudy';
  if (n <= 48) return 'fog';
  if (n <= 57) return 'drizzle';
  if (n <= 67) return 'rain';
  if (n <= 77) return 'snow';
  if (n <= 82) return 'showers';
  if (n <= 86) return 'snow showers';
  return 'thunderstorm';
}

export function createAI({ account, tabs, userName = () => '', steps = MAX_STEPS, fetchImpl = globalThis.fetch }) {
  let busy = false;

  async function search(query, tab = 'web') {
    const params = new URLSearchParams({ q: query, tab, page: '1' });
    const res = await fetchImpl(SEARCH_API + '/api/search?' + params.toString(), {
      headers: { Accept: 'application/json', 'User-Agent': UA },
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || 'Yoph Search answered ' + res.status + '.');
    return data || {};
  }

  async function currentPlace() {
    for (const url of ['https://ipwho.is/', 'https://ipapi.co/json/']) {
      try {
        const res = await fetchImpl(url, {
          headers: { 'User-Agent': UA, Accept: 'application/json' },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) continue;
        const place = await res.json().catch(() => null);
        const latitude = Number(place && place.latitude);
        const longitude = Number(place && place.longitude);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
        return {
          latitude,
          longitude,
          name: String(place.city || place.region || place.country_name || place.country || 'Current location'),
          country: '',
        };
      } catch { /* try the next lookup */ }
    }
    return null;
  }

  async function runTool(call) {
    const args = call.args || {};
    switch (call.name) {
      case 'read_tab': {
        const list = tabs.describe();
        const tab = resolveTab(list, args.tab);
        if (!tab) {
          return { ok: false, text: `Error: No open tab matches ${JSON.stringify(String(args.tab || ''))}.` };
        }
        const read = await tabs.readText(tab.id);
        if (!read.ok) return { ok: false, text: 'Error: ' + read.message };
        return { ok: true, text: `Page: ${read.title || tab.title}\nAddress: ${read.url}\n\n${read.text}` };
      }
      case 'web_search': {
        const query = String(args.query || '').trim();
        if (!query) return { ok: false, text: 'Error: missing query.' };
        try {
          const data = await search(query, 'web');
          const rows = Array.isArray(data.results) ? data.results.slice(0, 8) : [];
          if (!rows.length) return { ok: false, text: `Error: Yoph Search found nothing for "${query}".` };
          const list = rows.map((row, index) =>
            (index + 1) + '. ' + (row.title || row.url) + ' - ' + (row.snippet || '') + ' (' + row.url + ')').join('\n');
          const sources = rows.map((row, index) => (index + 1) + '. ' + (row.title || row.url) + ' - ' + row.url).join('\n');
          return { ok: true, text: `Yoph Search results for "${query}":\n${list}\n\nSources:\n${sources}` };
        } catch (error) {
          return { ok: false, text: 'Error: ' + (error && error.message ? error.message : 'Yoph Search did not answer.') };
        }
      }
      case 'web_read': {
        const url = String(args.url || '').trim();
        if (!/^https?:\/\//i.test(url)) return { ok: false, text: 'Error: the address must start with http:// or https://.' };
        try {
          const res = await fetchImpl(url, {
            headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
            signal: AbortSignal.timeout(15000),
          });
          if (!res.ok) return { ok: false, text: `Error: the page answered ${res.status}.` };
          const html = await res.text();
          const title = plainHtml((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || url);
          return { ok: true, text: `Title: ${title}\nURL: ${url}\n\n${cleanText(plainHtml(html))}` };
        } catch (error) {
          return { ok: false, text: 'Error: ' + (error && error.message ? error.message : 'the page could not be read.') };
        }
      }
      case 'wiki': {
        const query = String(args.query || '').trim();
        if (!query) return { ok: false, text: 'Error: missing query.' };
        try {
          const data = await search(query, 'wiki');
          const rows = Array.isArray(data.results) ? data.results.slice(0, 4) : [];
          const answer = data.answer && data.answer.text ? String(data.answer.text) : '';
          if (!answer && !rows.length) return { ok: false, text: `Error: no Wikipedia article for "${query}".` };
          const list = rows.map((row, index) =>
            (index + 1) + '. ' + (row.title || row.url) + ' - ' + (row.snippet || '') + ' (' + row.url + ')').join('\n');
          return { ok: true, text: (answer ? answer + '\n\n' : '') + list };
        } catch (error) {
          return { ok: false, text: 'Error: ' + (error && error.message ? error.message : 'Wikipedia did not answer.') };
        }
      }
      case 'weather': {
        const place = String(args.place || '').trim();
        try {
          const found = place
            ? await (async () => {
              const geoRes = await fetchImpl('https://geocoding-api.open-meteo.com/v1/search?name='
                + encodeURIComponent(place) + '&count=1&language=en&format=json',
              { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
              const geo = await geoRes.json().catch(() => null);
              return geo && Array.isArray(geo.results) ? geo.results[0] : null;
            })()
            : await currentPlace();
          if (!found) return { ok: false, text: place ? `Error: no place called "${place}".` : 'Error: could not find the current location.' };
          const forecastRes = await fetchImpl('https://api.open-meteo.com/v1/forecast?latitude=' + found.latitude
            + '&longitude=' + found.longitude
            + '&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m'
            + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
            + '&timezone=auto&forecast_days=4',
          { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
          const out = await forecastRes.json().catch(() => null);
          if (!out || !out.current) return { ok: false, text: 'Error: the weather service did not answer.' };
          const now = out.current;
          const daily = out.daily || {};
          const days = (daily.time || []).slice(0, 3).map((date, index) => {
            const rain = daily.precipitation_probability_max ? daily.precipitation_probability_max[index] : null;
            return date + ': ' + weatherWords(daily.weather_code && daily.weather_code[index])
              + ', ' + Math.round(daily.temperature_2m_min[index]) + '-' + Math.round(daily.temperature_2m_max[index]) + '°C'
              + (rain == null ? '' : ', ' + rain + '% chance of rain');
          }).join('\n');
          const label = [found.name, found.country].filter(Boolean).join(', ');
          return {
            ok: true,
            text: label + '\nNow: ' + Math.round(now.temperature_2m) + '°C, ' + weatherWords(now.weather_code)
              + ', feels like ' + Math.round(now.apparent_temperature) + '°C, wind '
              + Math.round(now.wind_speed_10m) + ' km/h\n' + days,
          };
        } catch (error) {
          return { ok: false, text: 'Error: ' + (error && error.message ? error.message : 'the weather service did not answer.') };
        }
      }
      default:
        return { ok: false, text: `Error: Unknown tool: ${call.name}. The tools are read_tab, web_search, web_read, wiki and weather.` };
    }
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
