import test from 'node:test';
import assert from 'node:assert/strict';
import * as math from '../math.js';

// 1. test_addition – verify math.add(2,3) === 5.
test('test_addition', async t => {
  assert.strictEqual(math.add(2, 3), 5);
});

// 2. test_subtraction – verify math.subtract(10,4) === 6.
test('test_subtraction', async t => {
  assert.strictEqual(math.subtract(10, 4), 6);
});

// 3. test_multiplication – verify math.multiply(7,6) === 42.
test('test_multiplication', async t => {
  assert.strictEqual(math.multiply(7, 6), 42);
});

// 4. test_division – verify math.divide(20,5) === 4.
test('test_division', async t => {
  assert.strictEqual(math.divide(20, 5), 4);
});

// 5. test_power – verify math.pow(3,4) === 81.
test('test_power', async t => {
  assert.strictEqual(math.pow(3, 4), 81);
});
