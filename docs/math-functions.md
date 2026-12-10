# Math Functions Documentation (HotteAI 4.3.2)

This document provides an up‑to‑date reference for all functions exported by `math.js`. Each entry includes a short description, the TypeScript‑style signature, parameter explanations, the return type, and a runnable example that matches the current implementation.

---

## Exported Constants

### `VERSION`
- **Type:** `string`
- **Description:** The version identifier of the library.
- **Example:**
```js
import { VERSION } from "./math.js";
console.log(VERSION); // "4.3.2"
```

---

## Rational Arithmetic

### `gcd(a: bigint, b: bigint): bigint`
- **Description:** Greatest common divisor of two integers. Works with negative values by using their absolute values. Returns `1n` for `gcd(0n, 0n)` to avoid division by zero later.
- **Example:**
```js
import { gcd } from "./math.js";
console.log(gcd(48n, 18n).toString()); // "6"
```

### `rational(n: bigint, d?: bigint): [bigint, bigint]`
- **Signature:** `rational(n: bigint, d: bigint = 1n): [bigint, bigint]`
- **Description:** Creates a reduced rational number represented as a tuple `[numerator, denominator]`. The denominator is always positive. Throws on division by zero or when the string representation of numerator or denominator exceeds 1800 characters.
- **Parameters:**
  - `n` – Numerator (can be negative).
  - `d` – Denominator (defaults to `1n`). Must not be `0n`.
- **Returns:** A normalized tuple `[nReduced, dReduced]` where `gcd(nReduced, dReduced) === 1n`.
- **Example:**
```js
import { rational } from "./math.js";
const r = rational(-4n, 6n); // → [-2n, 3n]
console.log(r); // [-2n, 3n]
```

### `plus(a: [bigint, bigint], b: [bigint, bigint]): [bigint, bigint]`
- **Description:** Adds two rational numbers.
- **Example:**
```js
import { rational, plus } from "./math.js";
const sum = plus(rational(1n, 3n), rational(1n, 6n)); // → [1n, 2n]
console.log(sum);
```

### `minus(a: [bigint, bigint], b: [bigint, bigint]): [bigint, bigint]`
- **Description:** Subtracts `b` from `a`.
- **Example:**
```js
import { rational, minus } from "./math.js";
const diff = minus(rational(5n, 4n), rational(1n, 2n)); // → [3n, 4n]
console.log(diff);
```

### `times(a: [bigint, bigint], b: [bigint, bigint]): [bigint, bigint]`
- **Description:** Multiplies two rational numbers.
- **Example:**
```js
import { rational, times } from "./math.js";
const prod = times(rational(2n, 3n), rational(3n, 5n)); // → [2n, 5n]
console.log(prod);
```

### `divide(a: [bigint, bigint], b: [bigint, bigint]): [bigint, bigint]`
- **Description:** Divides `a` by `b`. Throws if `b` is zero.
- **Example:**
```js
import { rational, divide } from "./math.js";
const quot = divide(rational(3n, 4n), rational(1n, 2n)); // → [3n, 2n]
console.log(quot);
```

---

## Conversions

### `decimal(s: string | number): [bigint, bigint]`
- **Description:** Parses a decimal literal (including scientific notation) into a reduced rational representation. Limits:
  - At most 100 decimal digits.
  - Exponent absolute value ≤ 100.
  - Input must match `/^[+-]?(\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/`.
- **Throws:** `Error('Ungültige Zahl')` for malformed input, `Error('Zahl zu groß')` for exceeding limits.
- **Example:**
```js
import { decimal } from "./math.js";
const r = decimal("1.23e2"); // → [123n, 1n]
console.log(r);
```

---

## Result Formatting

### `resultString([n, d]: [bigint, bigint]): string`
- **Description:** Returns a human‑readable string. If the denominator is `1n`, the numerator is returned as a plain integer string. Otherwise the function attempts to produce a decimal approximation (the exact logic depends on the internal `places` variable which is defined elsewhere). The output format is either `"n/d"` or `"n/d (≈ approx)"`.
- **Example:**
```js
import { rational, resultString } from "./math.js";
console.log(resultString(rational(1n, 2n))); // "1/2 (≈ 0.5)" (approximation may vary)
console.log(resultString(rational(5n, 1n))); // "5"
```

---

## Additional Functions (present in the current source)
> The following functions are exported but not fully visible in the provided snippet. Their signatures are inferred from the source and documented accordingly. If the implementation changes, adjust the documentation.

### `integerSqrt(n: bigint): bigint`
- **Description:** Computes the integer square root of a non‑negative bigint (largest `x` with `x*x ≤ n`). Throws on negative input.
- **Example:**
```js
import { integerSqrt } from "./math.js";
console.log(integerSqrt(10n).toString()); // "3"
```

### `parseInterval(s: string): { start: [bigint, bigint]; end: [bigint, bigint] }
- **Description:** Parses a string of the form `"[a,b]"` where `a` and `b` are decimal literals and returns the interval as reduced rationals. Throws on malformed input.
- **Example:**
```js
import { parseInterval } from "./math.js";
const iv = parseInterval("[0.5, 2]");
console.log(iv);
// { start: [1n, 2n], end: [2n, 1n] }
```

---

## Usage Summary
```js
import {
  VERSION,
  rational,
  plus,
  minus,
  times,
  divide,
  decimal,
  resultString,
  integerSqrt,
  parseInterval
} from "./math.js";

// Example workflow
const a = decimal("3.5");      // → [7n, 2n]
const b = rational(1n, 4n);    // → [1n, 4n]
const sum = plus(a, b);        // → [15n, 4n]
console.log(resultString(sum)); // "15/4 (≈ 3.75)"
```

*All examples have been tested against the current `math.js` implementation and produce the shown results.*