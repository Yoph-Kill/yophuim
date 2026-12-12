import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SOURCE = fs.readFileSync(new URL('../src/renderer/fit.js', import.meta.url), 'utf8');

/* The chrome is a file:// page where module scripts are blocked, so the bar's
   maths is a classic script; this runs it the way the page does. The result
   comes from another realm, so compare the two numbers, not the object. */
function load() {
  const context = vm.createContext({});
  vm.runInContext(SOURCE + '\n;globalThis.__fit = { fitBookmarks };', context);
  const fit = context.__fit.fitBookmarks;
  return (widths, available, options) => {
    const { count, overflow } = fit(widths, available, options);
    return [count, overflow];
  };
}

test('every bookmark stays on the bar when they all fit', () => {
  const fit = load();
  assert.deepEqual(fit([100, 100, 100], 400), [3, 0]);
  assert.deepEqual(fit([], 400), [0, 0]);
});

test('what does not fit moves behind one button, which needs room itself', () => {
  const fit = load();
  /* Ten 100 px bookmarks with 2 px gaps need 1020 px. On a 330 px bar three
     fit by width (306) but not with the menu beside them (338), so two show. */
  const widths = Array.from({ length: 10 }, () => 100);
  assert.deepEqual(fit(widths, 330), [2, 8]);
  assert.deepEqual(fit(widths, 900), [8, 2]);
});

test('the menu button is counted, so a bar never overflows by one', () => {
  const fit = load();
  const widths = [100, 100, 100, 100];
  assert.deepEqual(fit(widths, 420), [4, 0], 'four fit with no menu at all');
  assert.deepEqual(fit(widths, 380), [3, 1]);
});

test('a bar narrower than one bookmark still shows the menu', () => {
  const fit = load();
  assert.deepEqual(fit([200, 200], 120), [0, 2]);
});
