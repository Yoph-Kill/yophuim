import test from 'node:test';
import assert from 'node:assert/strict';
import { motionOf, reduced } from '../src/shared/motion.js';

test('the site’s Reduce motion switch is obeyed', () => {
  assert.equal(motionOf({ site: 'reduced', os: false }), 'reduced');
});

test('a site set to full leaves the motion alone', () => {
  assert.equal(motionOf({ site: 'full', os: false }), 'full');
});

test('the desktop asking for less motion is never overruled by a web page', () => {
  assert.equal(motionOf({ site: 'full', os: true }), 'reduced', 'reduction is only ever added');
  assert.equal(motionOf({ site: '', os: true }), 'reduced');
});

test('nothing chosen anywhere means the animations run', () => {
  assert.equal(motionOf({}), 'full');
  assert.equal(motionOf(), 'full');
  assert.equal(motionOf({ site: 'nonsense', os: undefined }), 'full');
});

test('reduced() reads the answer', () => {
  assert.equal(reduced('reduced'), true);
  assert.equal(reduced('full'), false);
  assert.equal(reduced(undefined), false);
});
