import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate } from '../math.js';

test('Addition', () => {
  assert.strictEqual(calculate('2+3'), '5');
  assert.strictEqual(calculate('0.1+0.2'), '0.3');
});

test('Subtraktion', () => {
  assert.strictEqual(calculate('10-4'), '6');
  assert.strictEqual(calculate('0-5'), '-5');
});

test('Multiplikation', () => {
  assert.strictEqual(calculate('3*7'), '21');
  assert.strictEqual(calculate('-2*4'), '-8');
});

test('Division', () => {
  assert.strictEqual(calculate('20/5'), '4');
  assert.strictEqual(calculate('7/2'), '3.5');
  assert.throws(() => calculate('5/0'), /Division durch null/);
});

test('Quadratwurzel', () => {
  assert.strictEqual(calculate('sqrt(0)'), '0');
  assert.strictEqual(calculate('sqrt(16)'), '4');
  assert.strictEqual(calculate('sqrt(144)'), '12');
});
