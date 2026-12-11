import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const code = fs.readFileSync(path.resolve(import.meta.dirname, '../assets/theme.js'), 'utf8');

function boot({ prefersDark }) {
  const listeners = [];
  const media = {
    matches: prefersDark,
    addEventListener: (_name, fn) => listeners.push(fn),
  };
  const document = { documentElement: { dataset: {} } };
  const window = { matchMedia: () => media };
  vm.runInNewContext(code, { window, document });
  return {
    window,
    document,
    flip: matches => {
      media.matches = matches;
      listeners.forEach(fn => fn({ matches }));
    },
  };
}

test('the desktop decides until the person says otherwise', () => {
  const dark = boot({ prefersDark: true });
  assert.equal(dark.document.documentElement.dataset.theme, 'dark');
  assert.equal(dark.window.yophTheme.apply('light'), 'light');
  assert.equal(dark.window.yophTheme.current(), 'light');

  const light = boot({ prefersDark: false });
  assert.equal(light.document.documentElement.dataset.theme, 'light');
  assert.equal(light.window.yophTheme.apply('dark'), 'dark');
});

test('a setting of system follows the desktop as it changes', () => {
  const page = boot({ prefersDark: false });
  page.window.yophTheme.apply('system');
  assert.equal(page.document.documentElement.dataset.theme, 'light');
  page.flip(true);
  assert.equal(page.document.documentElement.dataset.theme, 'dark');
});

test('a chosen theme ignores the desktop changing under it', () => {
  const page = boot({ prefersDark: false });
  page.window.yophTheme.apply('light');
  page.flip(true);
  assert.equal(page.document.documentElement.dataset.theme, 'light');
});

test('nonsense preferences fall back to the desktop', () => {
  const page = boot({ prefersDark: true });
  assert.equal(page.window.yophTheme.apply('chartreuse'), 'dark');
  assert.equal(page.window.yophTheme.apply(undefined), 'dark');
});
