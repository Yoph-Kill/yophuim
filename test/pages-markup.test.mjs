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

test('audio controls use Material icons rather than emoji', () => {
  const block = pages.match(/id="audio-prev"[\s\S]*?id="audio-next"[^>]*>[\s\S]*?<\/button>/)[0];
  assert.ok(!/&#919\d;/.test(block), 'the transport buttons are not emoji');
  assert.match(block, /mediaIcon\('skip_previous'\)/);
  assert.match(block, /mediaIcon\('skip_next'\)/);
  assert.match(css, /\.widget-controls button svg \{[^}]*width: 18px/);
});

test('incognito turns the new tab magnifier into the shield', () => {
  assert.match(pages, /iconSvg\(ai \? 'sparkle' : incognito \? 'shield' : 'search'/);
  assert.match(pages, /data\.incognito/);
});

test('a dragged tab has a solid background and is not clipped by the strip', () => {
  const chrome = fs.readFileSync(new URL('../src/renderer/chrome.css', import.meta.url), 'utf8');
  const dragged = chrome.match(/\.tab\.dragging \{[^}]*\}/);
  assert.ok(dragged, 'the dragged tab is styled');
  assert.match(dragged[0], /background: var\(--surface\)/);
  assert.match(chrome, /\.tabs\.dragging \{[^}]*overflow: visible/);
});

test('the toolbar puts downloads between the assistant and the account', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const order = ['id="ai-btn"', 'id="downloads"', 'id="avatar"'].map(token => html.indexOf(token));
  assert.ok(order.every(at => at > -1), 'all three buttons are in the bar');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in the order a browser puts them');

  const chrome = fs.readFileSync(new URL('../src/renderer/chrome.js', import.meta.url), 'utf8');
  assert.match(chrome, /renderDownloads\(state\.downloads\)/, 'the button reads the broadcast list');
  assert.match(chrome, /\$\('downloads'\)\.addEventListener\('click', openDownloads\)/);
  assert.match(chrome, /invoke\('download\.seen'\)/, 'looking at the list clears the accent');

  const css = fs.readFileSync(new URL('../src/renderer/chrome.css', import.meta.url), 'utf8');
  assert.match(css, /\.dl\.has-new::after \{[^}]*background: var\(--accent\)/, 'a finished file is the accent');
  assert.match(css, /\.dl\.active::before \{[^}]*conic-gradient\(var\(--accent\) calc\(var\(--dl/, 'the ring is the progress');
});

test('the passwords page is served and reaches the vault through the same bridge', () => {
  const html = fs.readFileSync(new URL('../src/renderer/pages/passwords.html', import.meta.url), 'utf8');
  assert.match(html, /data-page="passwords"/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(pages, /if \(page === 'passwords'\) passwords\(root\)/);
  assert.match(pages, /password\.reveal/);
  assert.match(pages, /password\.unlock/);
  assert.match(pages, /Unlock saved passwords/);
  assert.match(pages, /pageUnlocked/);
  assert.doesNotMatch(pages, /Set up saved passwords/, 'the vault is part of the account, not a setup step');
  assert.match(css, /\.pm-secret/);
});
