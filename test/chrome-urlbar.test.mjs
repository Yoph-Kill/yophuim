import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = name => fs.readFileSync(new URL(`../src/renderer/${name}`, import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');
const chrome = source('chrome.js');
const chromeCss = source('chrome.css');

test('a page that cannot be bookmarked has no star to press', () => {
  assert.match(
    chrome,
    /\$\('star'\)\.hidden = !\(tab && \/\^https\?:\\\/\\\/\/i\.test\(String\(tab\.url \|\| ''\)\)\);/,
    'the button is hidden unless the page has an address the account can keep',
  );
});

test('plain http is shown as a warning, https as a lock', () => {
  assert.match(chrome, /const secure = url\.startsWith\('https:\/\/'\);/, 'https is the lock');
  assert.match(chrome, /const insecure = url\.startsWith\('http:\/\/'\);/, 'http is the warning');
  assert.match(chrome, /icon\.innerHTML = secure \? iconSvg\('lock', 14\)\s*: insecure \? iconSvg\('warning', 14\)/, 'the warning takes the lock’s place');
  assert.match(chrome, /icon\.classList\.toggle\('warn', insecure\)/, 'and is coloured as one');
  assert.match(chrome, /icon\.title = insecure \? 'Not secure · Site permissions' : 'Site permissions'/, 'the tooltip says which it is');
  assert.match(chromeCss, /\.omni-icon\.warn \{ color: #b4690e; \}/);
});
