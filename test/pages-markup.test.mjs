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

test('the account chip stays in the toolbar, and the menu carries the sign-in', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const chrome = fs.readFileSync(new URL('../src/renderer/chrome.js', import.meta.url), 'utf8');
  const popover = fs.readFileSync(new URL('../src/renderer/popover.js', import.meta.url), 'utf8');

  assert.match(html, /id="avatar"[^>]*aria-label="Your account"/, 'the toolbar keeps the account chip');
  assert.ok(!/id="signin"/.test(html), 'and grows no pill beside it');
  assert.ok(!/\$\('avatar'\)\.hidden/.test(chrome), 'the chip is there to press signed out too');
  assert.match(chrome, /glyph = state\.incognito \? 'shield' : !account\.signedIn \? 'person' : ''/, 'a person outline while nobody is signed in');
  assert.match(popover, /id: 'signin', label: 'Sign in'/, 'the menu offers the sign-in');
  assert.match(popover, /id === 'signin'\) \{ await invoke\('account\.prompt'\)/, 'and it asks the shell for the site page');
  assert.match(popover, /signedIn \? \[\['sync'/, 'Sync now waits for an account');
  assert.match(popover, /signedIn \? \[\['signout'/, 'and so does Sign out');
  assert.ok(!/function signin\(/.test(popover), 'the browser does not grow a second sign-in form');
  assert.match(pages, /invoke\('account\.prompt'\)/, 'and Settings offers the same door');
});

test('a menu that fits draws no scrollbar', () => {
  const popoverCss = fs.readFileSync(new URL('../src/renderer/popover.css', import.meta.url), 'utf8');
  const popover = fs.readFileSync(new URL('../src/renderer/popover.js', import.meta.url), 'utf8');

  assert.match(popoverCss, /html, body \{[^}]*overflow: hidden/, 'the page itself never scrolls');
  const pop = popoverCss.match(/\.pop \{[^}]*\}/);
  assert.ok(pop, 'the card is still styled');
  assert.match(pop[0], /overflow: hidden/, 'and only scrolls when it is told to');
  assert.match(popoverCss, /\.pop\.scroll \{ overflow-y: auto; \}/, 'which is when the window cut it short');
  assert.match(popover, /classList\.toggle\('scroll', given < height\)/, 'the card is told from the height the view got');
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

test('the now-playing widget keeps a square for the cover', () => {
  assert.match(pages, /<span class="audio-art" id="audio-art">\s*<img id="audio-art-img" alt="" hidden>/, 'the picture has a place even when there is none');
  assert.match(pages, /audioArtGlyph\.innerHTML = mediaIcon\('music_note'\)/, 'and a note when there is no picture');
  assert.match(pages, /audioArt\.classList\.toggle\('has-art', Boolean\(art\)\)/, 'the box knows which it is showing');
  assert.match(css, /\.audio-art \{[^}]*width: 44px;[^}]*height: 44px;/, 'square');
  assert.match(css, /\.audio-art img \{ width: 100%; height: 100%; object-fit: cover;/, 'filled rather than squashed');
});

test('incognito turns the new tab magnifier into the shield', () => {
  assert.match(pages, /iconSvg\(ai \? 'sparkle' : incognito \? 'shield' : 'search'/);
  assert.match(pages, /data\.incognito/);
});

test('a dragged tab has a solid background and is not clipped by the strip', () => {
  const chrome = fs.readFileSync(new URL('../src/renderer/chrome.css', import.meta.url), 'utf8');
  const dragged = chrome.match(/\.tab\.dragging::before \{[^}]*\}/);
  assert.ok(dragged, 'the dragged tab paints a surface');
  assert.match(dragged[0], /background: var\(--surface\)/);
  assert.match(chrome, /\.tabs\.dragging \{[^}]*overflow: visible/);
  assert.match(chrome, /\.tabs\.sliding \{[^}]*overflow: visible/, 'a tab sliding to a new place is not clipped either');
});

test('a tab surface starts below the window edge but its hitbox does not', () => {
  const chrome = fs.readFileSync(new URL('../src/renderer/chrome.css', import.meta.url), 'utf8');
  assert.match(chrome, /--tab-gap: 3px/, 'a small gap');
  const tab = chrome.match(/\n\.tab \{[^}]*\}/)[0];
  assert.match(tab, /height: 100%/, 'the hitbox still reaches the top');
  assert.match(tab, /padding: var\(--tab-gap\) 8px 0 10px/, 'the content is centred in the painted surface');
  assert.match(chrome, /\.tab::before \{[^}]*inset: var\(--tab-gap\) 0 0/, 'the surface is the part that starts lower');
});

test('the new-tab button rides the last tab, animation and all', () => {
  const chrome = fs.readFileSync(new URL('../src/renderer/chrome.js', import.meta.url), 'utf8');
  assert.match(chrome, /function followPlus\(skip\)/, 'it is measured from the tab, not from the layout');
  assert.match(chrome, /const right = last \? last\.getBoundingClientRect\(\)\.right : box\.right/, 'the furthest tab’s right edge');
  assert.match(chrome, /const dx = Math\.max\(0, right - box\.right\);/, 'only out of the way, never into it');
  assert.match(chrome, /plus\.style\.transform = dx < 0\.5 \? '' : `translateX\(\$\{dx\}px\)`/, 'and moves with it');
  assert.match(chrome, /if \(moved\) followPlus\(\)/, 'a settle moves it');
  assert.match(chrome, /followPlus\(drag \? drag\.node : null\)/, 'a reorder under the pointer does too, ignoring the tab being dragged');
});

test('a tab on the move is not cut in half by the close button it passes', () => {
  const chrome = fs.readFileSync(new URL('../src/renderer/chrome.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/chrome.css', import.meta.url), 'utf8');
  assert.match(chrome, /function lift\(node, anim\) \{\s*node\.classList\.add\('moving'\);/, 'a moving tab is marked for the length of its slide');
  assert.match(chrome, /anim\.finished\.then\(done, done\)/, 'and unmarked when it stops, cancelled or not');
  assert.match(css, /\.tab\.moving \{ z-index: 12; \}/, 'above the rest of the row');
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
  assert.doesNotMatch(pages, /Unlock saved passwords/, 'the unlock card has no second heading');
  assert.doesNotMatch(pages, /Enter your Yoph account password to see/, 'and no explanatory paragraph');
  assert.match(pages, /id="reset"/, 'Reset is available once the vault is open');
  assert.match(pages, /reset\.hidden = !open/, 'and not while it is locked');
  assert.match(pages, /window\.yophModal/, 'resetting asks in a modal dialog');
  assert.match(pages, /pageUnlocked/);
  assert.doesNotMatch(pages, /Set up saved passwords/, 'the vault is part of the account, not a setup step');
  assert.match(css, /\.pm-secret/);
  assert.match(css, /\.auth-card/);
});

test('the permissions page is served and lists every site with three answers', () => {
  const html = fs.readFileSync(new URL('../src/renderer/pages/permissions.html', import.meta.url), 'utf8');
  assert.match(html, /data-page="permissions"/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(pages, /if \(page === 'permissions'\) permissionsPage\(root\)/);
  assert.match(pages, /permission\.list/);
  assert.match(pages, /permission\.set/);
  assert.match(pages, /permission\.site/);
  assert.match(pages, /id="perm-search"/);
  assert.match(pages, /id="perm-picker"/);
  assert.match(pages, /Block/);
  assert.match(pages, /Ask/);
  assert.match(pages, /Allow/);
  assert.match(css, /\.perm-row/);
  assert.match(css, /\.perm-head \.fav/);
});

test('settings links to the permissions page', () => {
  assert.match(pages, /id="permissions"/);
  assert.match(pages, /invoke\('tab\.new', \{ url: 'yoph:\/\/permissions' \}\)/);
});

test('the lock in the address bar opens the current site in a new tab', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<button class="omni-icon" id="omni-icon"/);
  const chrome = fs.readFileSync(new URL('../src/renderer/chrome.js', import.meta.url), 'utf8');
  assert.match(chrome, /yoph:\/\/permissions/);
  assert.match(chrome, /\?site=/);
  assert.match(chrome, /invoke\('tab\.new', \{ url: target \}\)/);
});

test('a page can show a modal dialog', () => {
  assert.match(pages, /function showModal/);
  assert.match(pages, /window\.yophModal = showModal/);
  assert.match(css, /\.modal-scrim/);
  assert.match(css, /\.modal-card/);
});

test('a link can be dropped anywhere on the top bar, including the Windows strip', () => {
  const chromeJs = fs.readFileSync(new URL('../src/renderer/chrome.js', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n');
  const chromeCss = fs.readFileSync(new URL('../src/renderer/chrome.css', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n');
  assert.match(chromeJs, /closest\('#strip, #toolbar, #bookmarks'\)/);
  assert.match(chromeJs, /document\.addEventListener\('drop'/);
  assert.doesNotMatch(chromeCss, /html\[data-platform="win32"\] \.tabspace[^}]*drag/,
    'a Windows drag region cannot receive a dropped link');
  assert.match(chromeCss, /\.tabspace \{[^}]*no-drag/);
});

test('a pointer drag is not rebuilt underneath the pointer', () => {
  const chromeJs = fs.readFileSync(new URL('../src/renderer/chrome.js', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n');
  assert.match(chromeJs, /if \(drag\) \{\n    tabsDirty = true;\n    return;/);
  assert.match(chromeJs, /if \(bookmarkDrag\) \{\n    bookmarksDirty = true;\n    return;/);
  assert.match(chromeJs, /if \(tabsDirty && !moved\) renderTabs\(\)/);
  assert.match(chromeJs, /if \(bookmarksDirty\) renderBookmarks\(state\.bookmarks\)/);
  assert.match(chromeJs, /dragstart', event => event\.preventDefault/);
  assert.ok((chromeJs.match(/draggable = false/g) || []).length >= 4,
    'tabs, favicons and bookmarks must not start a native drag ghost');
});
