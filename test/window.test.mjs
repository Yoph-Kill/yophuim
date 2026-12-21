import test from 'node:test';
import assert from 'node:assert/strict';
import { placeWindow, DEFAULT_SIZE, MIN_SIZE } from '../src/shared/window.js';

const laptop = { workArea: { x: 0, y: 0, width: 1440, height: 860 } };
const second = { workArea: { x: 1440, y: 0, width: 1920, height: 1040 } };

test('a window opens where it was left, at the size it was left', () => {
  const place = placeWindow({ x: 120, y: 90, width: 1000, height: 700 }, [laptop]);
  assert.deepEqual(place, { x: 120, y: 90, width: 1000, height: 700, maximised: false });
});

test('a window closed on the second screen comes back to it', () => {
  const place = placeWindow({ x: 2000, y: 200, width: 1200, height: 800 }, [laptop, second]);
  assert.equal(place.x, 2000, 'not dragged to the main screen for no reason');
  assert.equal(place.width, 1200);
});

test('a monitor that is gone does not hide the window', () => {
  const place = placeWindow({ x: 2600, y: 200, width: 1200, height: 800 }, [laptop]);
  assert.ok(place.x >= 0 && place.x + place.width <= 1440, `x ${place.x} is on the laptop's screen`);
  assert.ok(place.y >= 0 && place.y + place.height <= 860, `y ${place.y} is on the laptop's screen`);
  assert.equal(place.width, 1200, 'the size is the person’s choice, not ours');
});

test('a window that only just hangs on is pulled fully back', () => {
  const place = placeWindow({ x: -900, y: -600, width: 1000, height: 700 }, [laptop]);
  assert.equal(place.x, 0, 'the title bar is reachable');
  assert.equal(place.y, 0);
});

test('a size too big for the screen is cut down to it', () => {
  const place = placeWindow({ x: 0, y: 0, width: 3000, height: 2000 }, [laptop]);
  assert.equal(place.width, 1440);
  assert.equal(place.height, 860);
  assert.equal(place.x, 0);
});

test('a window saved smaller than the minimum opens at the minimum', () => {
  const place = placeWindow({ x: 10, y: 10, width: 120, height: 80 }, [laptop]);
  assert.equal(place.width, MIN_SIZE.width);
  assert.equal(place.height, MIN_SIZE.height);
});

test('nothing saved opens in the middle of the main screen', () => {
  const place = placeWindow(null, [laptop]);
  assert.equal(place.width, DEFAULT_SIZE.width > 1440 ? 1440 : DEFAULT_SIZE.width);
  assert.equal(place.x, Math.round((1440 - place.width) / 2));
  assert.equal(place.y, Math.round((860 - place.height) / 2));
  assert.equal(place.maximised, false);
});

test('a saved file full of rubbish is treated as no saved file', () => {
  for (const saved of [{}, { width: 'wide', height: null }, { x: 'a', y: {} }, 42, 'nonsense']) {
    const place = placeWindow(saved, [laptop]);
    assert.ok(place.width >= MIN_SIZE.width && place.height >= MIN_SIZE.height, JSON.stringify(saved));
    assert.ok(Number.isFinite(place.x) && Number.isFinite(place.y), JSON.stringify(saved));
  }
});

test('a window closed maximised remembers that, and the size underneath', () => {
  const place = placeWindow({ x: 100, y: 100, width: 900, height: 600, maximised: true }, [laptop]);
  assert.equal(place.maximised, true);
  assert.deepEqual({ width: place.width, height: place.height }, { width: 900, height: 600 });
});

test('a screen too small to be real is not trusted', () => {
  const place = placeWindow({ x: 200, y: 120, width: 1024, height: 700 }, [{ workArea: { x: 0, y: 0, width: 1, height: 1 } }]);
  assert.equal(place.width, 1024, 'the window is not cut down to a headless pixel');
  assert.equal(place.height, 700);
  assert.deepEqual({ x: place.x, y: place.y }, { x: 200, y: 120 });
});

test('a shell that cannot report its screens still gets a rectangle', () => {
  const place = placeWindow({ x: 100, y: 100, width: 900, height: 600 }, []);
  assert.deepEqual({ x: place.x, y: place.y, width: place.width, height: place.height }, { x: 100, y: 100, width: 900, height: 600 });
});
