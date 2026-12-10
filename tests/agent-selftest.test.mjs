import test from 'node:test';
import assert from 'node:assert/strict';
import { decimal, plus, minus, times, divide, gcd } from '../math.js';

test('plus addiert zwei Zahlen korrekt', () => {
  const a = decimal('2');
  const b = decimal('3');
  const res = plus(a, b);
  assert.deepEqual(res, [5n, 1n]);
});

test('minus subtrahiert zwei Zahlen korrekt', () => {
  const a = decimal('10');
  const b = decimal('4');
  const res = minus(a, b);
  assert.deepEqual(res, [6n, 1n]);
});

test('times multipliziert zwei Zahlen korrekt', () => {
  const a = decimal('3');
  const b = decimal('7');
  const res = times(a, b);
  assert.deepEqual(res, [21n, 1n]);
});

test('divide dividiert zwei Zahlen korrekt', () => {
  const a = decimal('8');
  const b = decimal('2');
  const res = divide(a, b);
  assert.deepEqual(res, [4n, 1n]);
});

test('gcd berechnet den größten gemeinsamen Teiler korrekt', () => {
  const res = gcd(12n, 18n);
  assert.equal(res, 6n);
});
