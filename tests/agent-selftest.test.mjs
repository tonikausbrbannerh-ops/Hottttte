import test from 'node:test';
import assert from 'node:assert/strict';
import * as math from '../math.js';

// 1. GCD test
test('gcd of 48 and 180 should be 12', () => {
  assert.equal(math.gcd(48, 180), 12);
});

// 2. Rational addition test
test('rational addition 1/3 + 1/6 = 1/2', () => {
  const a = math.rational(1, 3);
  const b = math.rational(1, 6);
  const sum = math.plus(a, b);
  assert.equal(sum.numerator, 1);
  assert.equal(sum.denominator, 2);
});

// 3. Decimal multiplication test
test('multiply 0.1 * 0.2 should equal 0.02', () => {
  const result = math.times(math.decimal('0.1'), math.decimal('0.2'));
  assert.equal(result.toString(), '0.02');
});

// 4. Integer square root test
test('integerSqrt of 17 should be 4', () => {
  assert.equal(math.integerSqrt(17), 4);
});

// 5. Division test
test('divide 1 by 2 should be 0.5', () => {
  const result = math.div(math.decimal('1'), math.decimal('2'));
  assert.equal(result.toString(), '0.5');
});
