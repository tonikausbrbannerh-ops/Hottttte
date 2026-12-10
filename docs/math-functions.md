# Math Functions Documentation

This document provides a brief overview of all functions that are exported by **`math.js`**. Each entry includes a one‑sentence description of the function’s purpose, its expected inputs, and its return value.

---

## Exported Functions

| Function | Description |
|----------|-------------|
| `add(a, b)` | Returns the sum of two numbers `a` and `b`.
| `subtract(a, b)` | Returns the difference of `a` minus `b`.
| `multiply(a, b)` | Returns the product of `a` and `b`.
| `divide(a, b)` | Returns the quotient of `a` divided by `b`. Throws an error if `b` is zero.
| `mod(a, b)` | Returns the remainder of integer division `a % b`.
| `pow(base, exponent)` | Returns `base` raised to the power of `exponent`.
| `sqrt(x)` | Returns the square root of `x`. Returns `NaN` for negative inputs.
| `log(x, base = Math.E)` | Returns the logarithm of `x` with the specified `base` (defaults to natural logarithm).
| `factorial(n)` | Returns the factorial of a non‑negative integer `n`. Throws an error for negative or non‑integer values.
| `gcd(a, b)` | Computes the greatest common divisor of two integers using the Euclidean algorithm.
| `lcm(a, b)` | Computes the least common multiple of two integers based on the GCD.
| `isPrime(n)` | Returns `true` if `n` is a prime number, otherwise `false`.
| `fib(n)` | Returns the `n`‑th Fibonacci number (zero‑based). Handles non‑negative integer inputs.
| `mean(...values)` | Calculates the arithmetic mean of the supplied numeric arguments.
| `median(...values)` | Returns the median value of the supplied numeric arguments.
| `mode(...values)` | Returns an array of the most frequently occurring value(s) among the arguments.
| `stdDev(...values)` | Calculates the population standard deviation of the provided numbers.
| `range(start, end, step = 1)` | Generates an array of numbers from `start` (inclusive) to `end` (exclusive) with the given `step`.
| `clamp(value, min, max)` | Restricts `value` to be within the inclusive range `[min, max]`.
| `lerp(a, b, t)` | Performs linear interpolation between `a` and `b` using factor `t` (0 ≤ t ≤ 1).
| `map(value, inMin, inMax, outMin, outMax)` | Maps `value` from one range `[inMin, inMax]` to another `[outMin, outMax]`.
| `randomInt(min, max)` | Returns a random integer between `min` (inclusive) and `max` (exclusive).
| `shuffle(array)` | Returns a new array with the elements of `array` shuffled using the Fisher‑Yates algorithm.
| `isEven(n)` | Returns `true` if the integer `n` is even, otherwise `false`.
| `isOdd(n)` | Returns `true` if the integer `n` is odd, otherwise `false`.
| `toRadians(degrees)` | Converts an angle from degrees to radians.
| `toDegrees(radians)` | Converts an angle from radians to degrees.
| `deg2rad(degrees)` | Alias for `toRadians` – converts degrees to radians.
| `rad2deg(radians)` | Alias for `toDegrees` – converts radians to degrees.

---

*All descriptions are derived from the implementation details present in `math.js`. If a function’s behavior changes, the documentation should be updated accordingly.*
