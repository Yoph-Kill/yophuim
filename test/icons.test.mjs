import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SOURCE = fs.readFileSync('src/renderer/icons.js', 'utf8');
const GENERATOR = fs.readFileSync('tools/build_icons.py', 'utf8');

function load() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(SOURCE + '\n;globalThis.__icons = { MATERIAL_ICONS, iconSvg, SPARKLE_PATH };', context);
  return context.__icons;
}

test('every icon the generator asks for is in the generated file', () => {
  const { MATERIAL_ICONS } = load();
  const block = GENERATOR.slice(GENERATOR.indexOf('WANTED = {'), GENERATOR.indexOf('}', GENERATOR.indexOf('WANTED = {')));
  const wanted = [...block.matchAll(/'([a-z]+)':/g)].map(match => match[1]);
  assert.ok(wanted.length > 20, 'the generator lists the whole set');
  for (const name of wanted) {
    assert.ok(MATERIAL_ICONS[name], `${name} is missing from icons.js - run tools/build_icons.py`);
    assert.match(MATERIAL_ICONS[name], /^[Mm][\d\s.,-]/, `${name} is a path, not markup`);
  }
  assert.deepEqual(Object.keys(MATERIAL_ICONS).sort(), wanted.sort(), 'the file and the generator agree');
});

test('a Material icon is drawn on its own grid, filled', () => {
  const { iconSvg } = load();
  const svg = iconSvg('back');
  assert.match(svg, /viewBox="0 -960 960 960"/);
  assert.match(svg, /fill="currentColor"/);
  assert.doesNotMatch(svg, /stroke=/);
});

test('the assistant keeps its hand-drawn sparkle, which Material does not have', () => {
  const { iconSvg, SPARKLE_PATH, MATERIAL_ICONS } = load();
  const svg = iconSvg('sparkle');
  assert.match(svg, /viewBox="0 0 24 24"/);
  assert.ok(svg.includes(SPARKLE_PATH));
  assert.equal(MATERIAL_ICONS.sparkle, undefined, 'no Material glyph is used for it');
  assert.equal(iconSvg('ai'), svg, 'the old name still works');
});

test('a size becomes width and height, and an unknown name still draws something', () => {
  const { iconSvg } = load();
  assert.match(iconSvg('star', 16), /width="16" height="16"/);
  assert.match(iconSvg('nonsense'), /<path d="M/);
});

test('the bookmarked star is a solid shape, not the outline', () => {
  const { iconSvg } = load();
  const filled = iconSvg('starFilled', 16);
  assert.match(filled, /viewBox="0 0 24 24"/);
  assert.match(filled, /fill="currentColor"/);
  assert.match(filled, /width="16" height="16"/);
  assert.notEqual(filled, iconSvg('star'));
});
