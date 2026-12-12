import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SOURCE = fs.readFileSync(new URL('../src/renderer/markdown.js', import.meta.url), 'utf8');

/* The same renderer the website's AI page uses, run as the chrome runs it. */
function load() {
  const window = {};
  const context = vm.createContext({ window, console });
  vm.runInContext(SOURCE, context);
  return window.Markdown;
}

test('paragraphs, emphasis, lists and code become the tags the bubbles style', () => {
  const md = load();
  assert.equal(md.render('Hello **world**'), '<p>Hello <strong>world</strong></p>');
  assert.match(md.render('- one\n- two'), /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(md.render('1. first\n2. second'), /<ol><li>first<\/li>/);
  assert.match(md.render('## Head'), /<h2>Head<\/h2>/);
  assert.match(md.render('`code`'), /<code>code<\/code>/);
  assert.match(md.render('```js\nlet a = 1;\n```'), /<pre><code class="language-js">let a = 1;<\/code><\/pre>/);
  assert.match(md.render('> quoted'), /<blockquote>/);
});

test('a page cannot smuggle markup into an answer', () => {
  const md = load();
  const html = md.render('<img src=x onerror=alert(1)> and <script>bad()</script>');
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /&lt;img/);
});

test('a link keeps its address and loses anything executable', () => {
  const md = load();
  const good = md.render('see [the docs](https://example.com/docs)');
  assert.match(good, /<a href="https:\/\/example\.com\/docs"[^>]*>the docs<\/a>/);
  const bad = md.render('[click](javascript:alert(1))');
  assert.doesNotMatch(bad, /javascript:/);
});
