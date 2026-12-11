import test from 'node:test';
import assert from 'node:assert/strict';
import { stateOf, summarise, ago, slowest } from '../src/shared/status.js';

test('state of a set of checks', () => {
  assert.equal(stateOf([{ ok: true }, { ok: true }]), 'up');
  assert.equal(stateOf([{ ok: true }, { ok: false }]), 'partial');
  assert.equal(stateOf([{ ok: false }]), 'down');
  assert.equal(stateOf([]), 'unknown');
});

test('words match the state', () => {
  assert.equal(summarise([{ ok: true }]), 'All systems up');
  assert.equal(summarise([{ ok: true }, { ok: false }]), 'Partly up');
  assert.equal(summarise([]), 'No checks yet');
});

test('times read like a person wrote them', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  assert.equal(ago('2026-12-10T11:59:40Z', now), 'just now');
  assert.equal(ago('2026-12-10T11:30:00Z', now), '30 min ago');
  assert.equal(ago('2026-12-10T09:00:00Z', now), '3 h ago');
  assert.equal(ago('2026-12-09T12:00:00Z', now), 'yesterday');
  assert.equal(ago('', now), '');
});

test('the slowest good check is the number the page shows', () => {
  assert.equal(slowest([{ ok: true, ms: 120 }, { ok: true, ms: 340 }, { ok: false, ms: 9000 }]), 340);
  assert.equal(slowest([]), 0);
});

test('an informational row never makes the page say something is down', () => {
  const checks = [
    { label: 'Yoph API', ok: true },
    { label: 'Latest release', ok: false, informational: true },
  ];
  assert.equal(stateOf(checks), 'up');
  assert.equal(summarise(checks), 'All systems up');
  assert.equal(stateOf([{ label: 'Yoph API', ok: false }]), 'down');
});
