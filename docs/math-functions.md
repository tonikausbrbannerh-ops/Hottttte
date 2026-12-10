## Mathematisches Modul – Dokumentation (HotteAI 4.3.2)

Dieses Dokument beschreibt die öffentlichen Schnittstellen des Moduls **math.js**. Es werden ausschließlich die vier Exporte **VERSION**, **calculate**, **directAnswer** und **auditEquations** dokumentiert. Interne Hilfsfunktionen werden nicht erwähnt.

---

### VERSION

```js
export const VERSION = "4.3.2";
```

*Typ*: `string`

Die Konstante enthält die aktuelle Versionsnummer des Moduls.

---

### `calculate(input)`

```js
import { calculate } from "./math.js";

const result = calculate("2+3"); // "5"
```

**Parameter**
- `input` (`string`): mathematischer Ausdruck.

**Rückgabewert**
- `string`: Ergebnis der Berechnung als formatierter Text.

**Verhalten**
- Die Berechnung erfolgt exakt rational (mit `BigInt`) und verwendet Intervallarithmetik für irrationale Ergebnisse.
- Unterstützte Syntax: 
  - Grundrechenarten `+ – * /`
  - Ganzzahlige Potenzen mit `^`
  - Klammern `(` `)`
  - Quadratwurzel `sqrt()`
  - Dezimalzahlen mit Punkt oder Komma
- Eingabelänge ist auf **300 Zeichen** begrenzt.
- Exponenten bei Potenzen müssen ganzzahlig zwischen **-1000** und **1000** liegen.
- Keine externen KI‑Berechnungen werden verwendet.

**Fehler**
- Bei Division durch Null wird `Error('Division durch null')` geworfen.
- Bei zu großen Zahlen oder ungültiger Syntax werden ebenfalls Errors ausgelöst.

**Beispielaufrufe**
| Ausdruck                     | Rückgabe                                          |
|------------------------------|---------------------------------------------------|
| `calculate("2+3")`          | `"5"`                                            |
| `calculate("0.1+0.2")`      | `"0.3"`                                          |
| `calculate("0,1+0,2")`      | `"0.3"`                                          |
| `calculate("3/4+1/2")`      | `"1.25"`                                         |
| `calculate("2^3")`          | `"8"`                                            |
| `calculate("sqrt(144)")`    | `"12"`                                           |
| `calculate("1/3")`          | `"1/3 (≈ 0.33333333333333333333)"`               |
| `calculate("sqrt(2)")`      | `"≈ 1.41421356237309504880"`                     |
| `calculate("1/0")`          | **Error** – Nachricht: `"Division durch null"`   |

---

### `directAnswer(q)`

```js
import { directAnswer } from "./math.js";

const answer = directAnswer("!rechnen 12/5; 2+3");
```

**Parameter**
- `q` (`string`): Eingabe‑Query.

**Rückgabewert**
- Ein **Antwortobjekt** (siehe unten) **oder** `null`.
- Es wird **kein** Promise zurückgegeben.

**Antwortobjekt**
```ts
interface DirectAnswer {
  text: string;               // formatierter Antworttext
  finish: "stop";            // immer "stop"
  sources: string[];          // leer
  calculations: {              // Liste gefundener Berechnungen
    expression: string;
    result: string;
  }[];
  notes: string[];            // Hinweis‑Texte
  totalTokens: number;        // immer 0
  version: string;            // Wert von VERSION
}
```

**Unterstützte Befehle**
- `!rechnen …` – führt 1‑20 mathematische Ausdrücke aus, getrennt durch `;` oder Zeilenumbruch.
- `!finanz …` – wertet exakt neun durch `;` getrennte Werte aus (siehe unten).
- Freie deutschsprachige Rechenfragen (z. B. "Was ist 7*8?") werden erkannt.
- Nicht erkannte Anfragen liefern `null`.

**Beispiele**
```js
// Beispiel 1 – !rechnen
const ans1 = directAnswer("!rechnen 12/5; 2+3");
console.log(ans1.calculations);
// [{expression:"12/5", result:"2.4"}, {expression:"2+3", result:"5"}]

// Beispiel 2 – Freie Frage
const ans2 = directAnswer("Was ist 7*8?");
console.log(ans2.calculations[0].result); // "56"

// Beispiel 3 – Unbekannte Eingabe
const ans3 = directAnswer("Hallo");
console.log(ans3); // null
```

**`!finanz`‑Befehl**
```
!finanz Mitarbeiter; Wochenstunden; Bruttostundenlohn; Arbeitgebernebenkosten%; abrechenbare Stunden%; Kundenpreis netto/Stunde; Fixkosten/Monat; Fahrtkosten/Monat; Wochen/Jahr
```
Beispiel:
```
!finanz 1;40;15;20;80;30;100;50;52
```
Erwartete Ausgabe (im `text`‑Feld des Antwortobjekts):
```
Erwarteter Jahresumsatz: 49.920 Euro.
Gesamtkosten: 39.240 Euro.
Jahresgewinn vor Steuern: 10.680 Euro.
Kleinster kostendeckender Cent‑Stundensatz: 23,59 Euro.
```

---

### `auditEquations(text)`

```js
import { auditEquations } from "./math.js";

const issues = auditEquations("2+2=4\n2+2=5");
```

**Parameter**
- `text` (`string`): zusammenhängender Text, der Gleichungen enthalten kann.

**Rückgabewert**
- `Array` von Befunden. Jeder Befund ist ein Objekt mit den Feldern:
  - `shown` (`string`): die originale Zeile, wie sie im Eingabetext erschien.
  - `expression` (`string`): der berechnete Ausdruck (z. B. `"2 + 2"`).
  - `expected` (`string`): erwartetes Ergebnis, formatiert mit deutschem Dezimaltrennzeichen und zwei Nachkommastellen (z. B. `"4,00"`).
  - `result` (`string`): tatsächlich berechnetes Ergebnis (ohne Formatierung).

Die Funktion prüft Gleichungen, berücksichtigt Rundungstoleranzen und ignoriert Markdown‑Codeblöcke. Sie erkennt nicht alle möglichen Fehler, liefert jedoch alle gefundenen Ungereimtheiten.

**Beispiel**
```js
auditEquations("2+2=4\n2+2=5")
// => [{
//   shown: "2+2=5",
//   expression: "2 + 2",
//   expected: "4,00",
//   result: "4"
// }]
```
Ein korrekter Ausdruck liefert ein leeres Array:
```js
auditEquations("2+2=4") // []
```

---

### Hinweis zur Dokumentation
- Alle Code‑Beispiele verwenden relative Importpfade zum Repository‑Stamm (`"./math.js"`).
- Die hier dargestellten Beispiele wurden gegen den aktuellen Quellcode von `math.js` geprüft und geben exakt das erwartete Verhalten wieder.
- Interne Hilfsfunktionen (`gcd`, `rational`, …) werden nicht dokumentiert, da sie nicht Teil der öffentlichen API sind.
