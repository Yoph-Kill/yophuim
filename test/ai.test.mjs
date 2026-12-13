import test from 'node:test';
import assert from 'node:assert/strict';
import { createAI } from '../src/main/ai.js';

/* The assistant talks to the account, which talks to the API; here the account
   is a script, so the loop can be driven one answer at a time. */
function scripted(answers) {
  const calls = [];
  let index = 0;
  return {
    calls,
    account: {
      state: () => ({ signedIn: true, user: { id: 'u1', username: 'ada' } }),
      call: async (action, body) => {
        calls.push({ action, body });
        const next = answers[Math.min(index, answers.length - 1)];
        index += 1;
        return next;
      },
    },
  };
}

const call = (name, args) => ({
  ok: true,
  status: 200,
  json: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name, args } }] } }] },
});
const say = text => ({ ok: true, status: 200, json: { candidates: [{ content: { parts: [{ text }] } }] } });

const tabs = {
  describe: () => [{ id: 't1', title: 'Docs', url: 'https://example.com/docs', active: true }],
  readText: async id => (id === 't1'
    ? { ok: true, url: 'https://example.com/docs', title: 'Docs', text: 'The page body.' }
    : { ok: false, message: 'That tab is gone.' }),
};

test('a page the model asks for is read and handed back, then the answer comes', async () => {
  const { account, calls } = scripted([call('read_tab', { tab: '1' }), say('It says: the page body.')]);
  const ai = createAI({ account, tabs, userName: () => 'Ada' });
  const seen = [];
  const result = await ai.ask('What does it say?', { onTool: event => seen.push(event) });

  assert.equal(result.ok, true);
  assert.equal(result.text, 'It says: the page body.');
  assert.equal(calls.length, 2, 'one call for the tool, one for the answer');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].name, 'read_tab');
  assert.match(seen[0].result, /The page body\./);
  const second = calls[1].body.body.contents;
  assert.equal(second.at(-1).parts[0].functionResponse.name, 'read_tab');
  assert.match(second.at(-1).parts[0].functionResponse.response.result, /https:\/\/example\.com\/docs/);
});

test('a tab that is not there is reported to the model, not thrown', async () => {
  const { account, calls } = scripted([call('read_tab', { tab: '9' }), say('I could not read it.')]);
  const ai = createAI({ account, tabs, userName: () => 'Ada' });
  const result = await ai.ask('Read tab nine');
  assert.equal(result.ok, true);
  const sent = calls[1].body.body.contents.at(-1).parts[0].functionResponse.response.result;
  assert.match(sent, /No open tab matches/);
});

test('an unknown tool is refused with the name of the real one', async () => {
  const { account, calls } = scripted([call('delete_everything', {}), say('Fine.')]);
  const ai = createAI({ account, tabs, userName: () => 'Ada' });
  await ai.ask('Do something else');
  const sent = calls[1].body.body.contents.at(-1).parts[0].functionResponse.response.result;
  assert.match(sent, /Unknown tool: delete_everything/);
  assert.match(sent, /read_tab/);
});

test('a model that only ever asks for pages is stopped, and told why', async () => {
  const { account } = scripted([call('read_tab', { tab: '1' })]);
  const ai = createAI({ account, tabs, userName: () => 'Ada', steps: 2 });
  const result = await ai.ask('Loop forever');
  assert.equal(result.ok, false);
  assert.match(result.message, /kept asking for pages/i);
});

test('the default cap is four requests, the number the docs promise', async () => {
  const { account, calls } = scripted([call('read_tab', { tab: '1' })]);
  const ai = createAI({ account, tabs, userName: () => 'Ada' });
  const result = await ai.ask('Loop forever');
  assert.equal(result.ok, false);
  assert.equal(calls.length, 4, 'no fifth request once the cap is reached');
});

test('a failure from the API is one sentence, and an empty answer is refused', async () => {
  const { account } = scripted([{ ok: false, status: 500, json: { error: { code: 500, message: 'The server is busy.' } } }]);
  const ai = createAI({ account, tabs, userName: () => 'Ada' });
  assert.deepEqual(await ai.ask('Hello'), { ok: false, message: 'The server is busy.' });

  const empty = scripted([{ ok: true, status: 200, json: { candidates: [] } }]);
  const second = createAI({ account: empty.account, tabs, userName: () => 'Ada' });
  const refused = await second.ask('Hello');
  assert.equal(refused.ok, false);
  assert.match(refused.message, /empty answer/i);
});

test('signed out, the assistant does not call the API at all', async () => {
  const { account, calls } = scripted([say('Hi')]);
  account.state = () => ({ signedIn: false });
  const ai = createAI({ account, tabs, userName: () => '' });
  const result = await ai.ask('Hello');
  assert.equal(result.ok, false);
  assert.match(result.message, /sign in/i);
  assert.equal(calls.length, 0);
});

function weatherFetch({ currentPlace = false } = {}) {
  return async url => {
    const href = String(url);
    const json = value => ({ ok: true, status: 200, json: async () => value });
    if (href.startsWith('https://ipwho.is/')) {
      return json({ latitude: 51.45, longitude: -2.59, city: 'Bristol', country: 'United Kingdom' });
    }
    if (href.startsWith('https://geocoding-api.open-meteo.com/')) {
      return json({ results: [{ name: 'Lisbon', country: 'Portugal', latitude: 38.72, longitude: -9.14 }] });
    }
    if (href.startsWith('https://api.open-meteo.com/')) {
      return json({
        current: { temperature_2m: 12.4, apparent_temperature: 10.1, weather_code: 3, wind_speed_10m: 9.2 },
        daily: {
          time: ['2026-12-13', '2026-12-14', '2026-12-15'],
          weather_code: [3, 61, 0],
          temperature_2m_min: [8, 7, 5],
          temperature_2m_max: [13, 12, 11],
          precipitation_probability_max: [10, 80, 0],
        },
      });
    }
    throw new Error('unexpected fetch ' + href + (currentPlace ? '' : ''));
  };
}

test('the weather tool answers for a named place', async () => {
  const { account, calls } = scripted([call('weather', { place: 'Lisbon' }), say('It is mild.')]);
  const ai = createAI({ account, tabs, userName: () => 'Ada', fetchImpl: weatherFetch() });
  const result = await ai.ask('What is the weather in Lisbon?');
  assert.equal(result.ok, true);
  const sent = calls[1].body.body.contents.at(-1).parts[0].functionResponse.response.result;
  assert.match(sent, /Lisbon, Portugal/);
  assert.match(sent, /12°C/);
  assert.match(sent, /80% chance of rain/);
});

test('the weather tool falls back to the current location when no place is named', async () => {
  const { account, calls } = scripted([call('weather', {}), say('Take a coat.')]);
  const ai = createAI({ account, tabs, userName: () => 'Ada', fetchImpl: weatherFetch({ currentPlace: true }) });
  const result = await ai.ask('Will it rain today?');
  assert.equal(result.ok, true);
  const sent = calls[1].body.body.contents.at(-1).parts[0].functionResponse.response.result;
  assert.match(sent, /Bristol/);
  assert.match(sent, /12°C/);
});
