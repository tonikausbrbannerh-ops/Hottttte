# Math Functions Documentation

This document provides an overview of all functions exported by **`math.js`**. Each entry includes the function name, signature, a short description, the return value, and any special notes about behavior, edge‑case handling, or type requirements.

---

## Exported Constants

| Name | Type | Description |
|------|------|-------------|
| `VERSION` | `string` | The current version of the math library (e.g., `"4.3.2"`). |

---

## Exported Functions

| Name | Signature | Description | Return Value | Notes |
|------|-----------|-------------|--------------|-------|
| `gcd` | `gcd(a: bigint, b: bigint): bigint` | Computes the greatest common divisor of two integers using the Euclidean algorithm. Negative inputs are treated as their absolute values. | The greatest common divisor (always positive, at least `1n`). | Internal helper; not exported publicly but used by other exported functions. |
| `rational` | `rational(n: bigint, d?: bigint = 1n): [bigint, bigint]` | Creates a normalized rational number represented as a two‑element array `[numerator, denominator]`. The denominator is always positive and the fraction is reduced to lowest terms. | Tuple `[n', d']` where `n'` and `d'` are reduced `bigint`s. | Throws `Error('Division durch null')` if `d` is `0n`. Throws if the string length of either operand exceeds 1800 characters (to prevent oversized numbers). |
| `plus` | `plus(a: [bigint, bigint], b: [bigint, bigint]): [bigint, bigint]` | Adds two rational numbers. | Normalized rational sum. | Uses `rational` for reduction; works with any size that satisfies the internal limits. |
| `minus` | `minus(a: [bigint, bigint], b: [bigint, bigint]): [bigint, bigint]` | Subtracts `b` from `a`. | Normalized rational difference. | Internally calls `plus` with the negated second operand. |
| `times` | `times(a: [bigint, bigint], b: [bigint, bigint]): [bigint, bigint]` | Multiplies two rational numbers. | Normalized rational product. | Uses `rational` for reduction. |
| `divide` | `divide(a: [bigint, bigint], b: [bigint, bigint]): [bigint, bigint]` | Divides `a` by `b`. | Normalized rational quotient. | Throws if `b`'s numerator is `0n` (division by zero). |
| `decimal` | `decimal(s: string | number): [bigint, bigint]` | Parses a decimal literal (including optional exponent) and returns it as a reduced rational number. | Normalized rational representation of the input value. | Throws `Error('Ungültige Zahl')` for malformed input. Throws if exponent magnitude > 100 or the mantissa length > 100 characters. Handles sign and exponent correctly. |
| `resultString` | `resultString([n: bigint, d: bigint]): string` | Formats a rational number for display. If the denominator is `1n` the integer is returned as a string. Otherwise, it attempts to produce a decimal approximation when possible, otherwise returns the fraction with an approximate decimal in parentheses. | Human‑readable string, e.g., `"5"`, `"3/4 (≈ 0.75)"`. | Relies on a `places` variable (defined elsewhere) to decide when an exact decimal representation is possible. |
| `auditEquations` | `auditEquations(equations: any[]): any[]` | Validates and normalises a list of equation objects used by the calculator. (Implementation details are in the source file.) | An array of processed equation objects. | Throws on malformed entries; ensures each equation conforms to the expected internal format. |
| `calculate` | `calculate(equation: string, variables?: Record<string, number | string>): number | string` | Main entry point for evaluating a mathematical expression. It parses the expression, resolves variables, performs rational arithmetic, and returns either a numeric result or a formatted string. | Numeric result (`number`) or formatted rational string. | May throw on syntax errors, undefined variables, or overflow conditions. |
| `directAnswer` | `directAnswer(question: string): Promise<string>` | Sends a question to the AI model and returns a concise answer. (Used by the worker.) | Promise that resolves to a string answer. | Asynchronous; relies on external model APIs. |
| `auditEquations` (re‑export) | — | See above. |
| `calculate` (re‑export) | — | See above. |
| `directAnswer` (re‑export) | — | See above. |

---

### Usage Example
```javascript
import { decimal, plus, resultString, calculate } from './math.js';

const a = decimal('1.25'); // → [125n, 100n]
const b = decimal('2/3'); // throws because string not in decimal format; use rational directly
const sum = plus(a, decimal('0.75'));
console.log(resultString(sum)); // "2 (≈ 2)"

console.log(calculate('3/4 + 1/2')); // → "1.25" (or a rational string depending on implementation)
```

---

**Note:** The module uses `BigInt` for exact arithmetic and imposes size limits to avoid excessive computation. All exported functions are pure and do not have side effects.
