# Math Module API (HotteAI 4.3.2)

The **math.js** module exports exactly four public members. All other helper functions are internal and are not documented here.

---
## `VERSION`

```js
export const VERSION = "4.3.2"; // actual value defined in the source
```

- **Type:** `string`
- **Description:** The current version of the HotteAI JavaScript bundle. It follows semantic‑versioning and can be used by applications to report or compare the library version.
- **Usage example:**
  ```js
  import { VERSION } from "./math.js";
  console.log("Running HotteAI version", VERSION);
  ```

---
## `calculate(expression: string): string`

Evaluates a mathematical expression and returns the result as a string.

- **Parameters:**
  - `expression` – a plain‑text arithmetic expression (e.g., `"2+3*4"`). The parser supports addition, subtraction, multiplication, division, exponentiation, parentheses, and a limited set of functions such as `sqrt`.
- **Return value:**
  - A string representation of the computed result. The function always returns a string to preserve exact rational formatting (e.g., `"0.3"` instead of `0.30000000000000004`).
- **Error handling:**
  - Throws an `Error` with a descriptive message for syntactic errors, division by zero, or numbers that exceed internal size limits.
- **Side effects:**
  - None – the function is pure.
- **Usage example:**
  ```js
  import { calculate } from "./math.js";
  console.log(calculate("2+3")); // "5"
  console.log(calculate("0.1+0.2")); // "0.3"
  ```

---
## `directAnswer(question: string): string`

Provides a short answer to a natural‑language math question by internally calling `calculate` after extracting the expression.

- **Parameters:**
  - `question` – a user‑supplied question such as `"What is 7*8?"` or `"Calculate sqrt(144)"`.
- **Return value:**
  - A string containing the computed answer (e.g., `"56"`). If the question cannot be parsed, the function returns an empty string.
- **Error handling:**
  - Propagates any errors thrown by `calculate` when a valid expression is found.
- **Side effects:**
  - None.
- **Usage example:**
  ```js
  import { directAnswer } from "./math.js";
  console.log(directAnswer("What is 12/5?")); // "2.4"
  ```

---
## `auditEquations(equations: string[]): { valid: string[]; invalid: { expr: string; error: string }[] }

Analyzes an array of equation strings, classifying each as valid or invalid.

- **Parameters:**
  - `equations` – an array where each element is a textual equation (e.g., `"3+4=7"`).
- **Return value:**
  - An object with two properties:
    - `valid` – an array of the original strings that were successfully parsed and evaluated.
    - `invalid` – an array of objects `{ expr, error }` describing each failing equation and the associated error message.
- **Error handling:**
  - Individual equation errors are captured and reported in the `invalid` list; the function itself does not throw.
- **Side effects:**
  - None.
- **Usage example:**
  ```js
  import { auditEquations } from "./math.js";
  const result = auditEquations(["2+2=4", "5/0=∞", "sqrt(9)=3"]);
  console.log(result.valid);   // ["2+2=4", "sqrt(9)=3"]
  console.log(result.invalid); // [{ expr: "5/0=∞", error: "Division durch null" }]
  ```
