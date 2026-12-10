import test from 'node:test';
import assert from 'node:assert/strict';
import * as math from '../math.js'; // Pfad ggf. anpassen

// Addition
test('addition', () => {
  assert.strictEqual(math.add(2, 3), 5);
  assert.strictEqual(math.add(-1, 1), 0);
});

// Subtraction
test('subtraction', () => {
  assert.strictEqual(math.subtract(5, 2), 3);
  assert.strictEqual(math.subtract(0, 5), -5);
});

// Multiplication
test('multiplication', () => {
  assert.strictEqual(math.multiply(4, 3), 12);
  assert.strictEqual(math.multiply(-2, 3), -6);
});

// Division
test('division', () => {
  assert.strictEqual(math.divide(10, 2), 5);
  assert.strictEqual(math.divide(-9, 3), -3);
});

// Power
test('power', () => {
  assert.strictEqual(math.power(2, 3), 8);
  assert.strictEqual(math.power(5, 0), 1);
});
