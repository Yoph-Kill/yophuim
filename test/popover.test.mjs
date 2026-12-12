import test from 'node:test';
import assert from 'node:assert/strict';
import { placeRect } from '../src/main/popover.js';

const WINDOW = [1280, 800];

test('a menu opens where it was asked for, inside the window', () => {
  assert.deepEqual(placeRect({ x: 40, y: 120, width: 268, height: 200 }, WINDOW), {
    x: 40, y: 120, width: 268, height: 200,
  });
});

test('a menu near the right edge is pulled in, not cut off', () => {
  const placed = placeRect({ x: 1200, y: 120, width: 268, height: 200 }, WINDOW);
  assert.equal(placed.x, 1280 - 268 - 8);
  assert.ok(placed.x + placed.width <= WINDOW[0]);
});

test('a menu that would hang off the bottom moves up', () => {
  const placed = placeRect({ x: 100, y: 700, width: 268, height: 300 }, WINDOW);
  assert.equal(placed.y, 800 - 300 - 8);
  assert.ok(placed.y + placed.height <= WINDOW[1]);
});

test('a menu never lands outside the window, however it is asked', () => {
  const placed = placeRect({ x: -50, y: -80, width: 268, height: 200 }, WINDOW);
  assert.deepEqual({ x: placed.x, y: placed.y }, { x: 8, y: 8 });
});

test('a menu taller than the window stays at the top', () => {
  const placed = placeRect({ x: 100, y: 300, width: 268, height: 2000 }, WINDOW);
  assert.equal(placed.y, 8);
});
