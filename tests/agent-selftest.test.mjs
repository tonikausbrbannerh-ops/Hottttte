import test from 'node:test';
import assert from 'node:assert/strict';
import * as math from '../math.js';

await test('math.plus adds two numbers', () => {
  assert.strictEqual(math.plus(2, 3), 5);
  assert.strictEqual(math.plus(-1, 4), 3);
});

await test('math.minus subtracts second number from first', () => {
  assert.strictEqual(math.minus(10, 4), 6);
  assert.strictEqual(math.minus(0, 5), -5);
});

await test('math.times multiplies two numbers', () => {
  assert.strictEqual(math.times(3, 7), 21);
  assert.strictEqual(math.times(-2, 4), -8);
});

await test('math.divide divides first number by second', () => {
  assert.strictEqual(math.divide(20, 5), 4);
  assert.strictEqual(math.divide(7, 2), 3.5);
});

await test('math.integerSqrt computes integer square root', () => {
  assert.strictEqual(math.integerSqrt(0), 0);
  assert.strictEqual(math.integerSqrt(1), 1);
  assert.strictEqual(math.integerSqrt(10), 3);
  assert.strictEqual(math.integerSqrt(16), 4);
});
