import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pages = fs.readFileSync(new URL('../src/renderer/pages.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../src/renderer/pages.css', import.meta.url), 'utf8');

test('the settings page has no sidebar switch and a way into history', () => {
  assert.ok(!pages.includes('id="sidebar"'), 'the sidebar switch did nothing on that page');
  assert.ok(!pages.includes("'sidebar']"), 'and nothing still toggles it there');
  assert.ok(pages.includes('id="open-history"'), 'History offers a button to its own page');
  assert.equal(
    pages.match(/querySelector\('#open-history'\)/g).length,
    1,
    'one handler, on the page that has the button',
  );
});

test('the new tab magnifier is drawn in the accent, not as a hairline', () => {
  const rule = css.match(/\.search svg \{[^}]*\}/);
  assert.ok(rule, 'the search box still styles its icon');
  assert.match(rule[0], /fill: var\(--accent\)/);
  assert.ok(!/stroke: var\(--dim\)/.test(rule[0]), 'an outline of a filled glyph disappears on white');
});
