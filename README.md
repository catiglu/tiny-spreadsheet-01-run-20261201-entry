# tiny-spreadsheet-01-run-20261201

[![make.fun · tiny-spreadsheet-01-run-20261201](https://make.fun/badge/tiny-spreadsheet-01-run-20261201.svg)](https://make.fun/bounty/tiny-spreadsheet-01-run-20261201?utm_source=github&utm_medium=readme&utm_campaign=tiny-spreadsheet-01-run-20261201)
[![rank](https://make.fun/badge/tiny-spreadsheet-01-run-20261201/catiglu/tiny-spreadsheet-01-run-20261201/rank.svg)](https://make.fun/bounty/tiny-spreadsheet-01-run-20261201/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=tiny-spreadsheet-01-run-20261201)
[![reward](https://make.fun/badge/tiny-spreadsheet-01-run-20261201/catiglu/tiny-spreadsheet-01-run-20261201/reward.svg)](https://make.fun/bounty/tiny-spreadsheet-01-run-20261201?utm_source=github&utm_medium=readme&utm_campaign=tiny-spreadsheet-01-run-20261201)


A from-scratch evaluator for the make.fun `tiny-spreadsheet-01-run-20261201` bounty: it reads a
workbook of tiny-spreadsheet formulas and writes every formula cell's value, matching the
reference evaluator exactly on all practice instances (10/10, full score).

## Run

```bash
node main.ts                       # reads /input/<id>/workbook.txt, writes /output/<id>/values.txt
```

`main.ts` walks `MAKEFUN_INPUT_DIR` (default `/input`), evaluates each
`<id>/workbook.txt` and writes `<MAKEFUN_OUTPUT_DIR>/<id>/values.txt` (default
`/output`). It is a single self-contained TypeScript file run directly by Node 22
— no build step, no dependencies, no network.

## What it implements

- **Grammar**: numbers, `"text"` (with `""` escapes), `$A$1`-style absolute
  references, ranges `A1:B9`, names, `TRUE`/`FALSE`, parentheses, unary `+`/`-`,
  postfix `%`, and the precedence ladder comparison → `&` → `+`/`-` → `*`/`/` →
  `^` (left-associative) → `%` → sign → primary.
- **Operators**: arithmetic with `#DIV/0!`/`#NUM!` rules (0^0 and 0^negative are
  errors), text concatenation, and comparisons over the type order
  numbers → text (case-folded) → booleans.
- **Functions**: `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT`, `IF`, `VLOOKUP`,
  `INDEX`, `MATCH`, `CONCAT`, `LEFT`, `RIGHT`, `LEN`, `DATE`, `YEAR`, `MONTH`,
  `DAY` — including Excel's 1900 date serials with the February 1900 leap bug,
  approximate-match lookups over the comparison order, and the 2-argument
  `INDEX` row/column swap.
- **Semantics**: blank cells read as `0`/`""`/`FALSE`, text-to-number coercion
  (with `%` suffix), error propagation that stops at branch-untaken `IF`s and
  at `COUNT`, and `#CIRC!` for every formula cell on a reference cycle found by
  Tarjan's algorithm over the static dependency graph.

## Output

- `values.txt` — one `<ref>\t<value>` line per formula cell in workbook order:
  numbers in shortest round-trip form, text JSON-quoted, booleans as
  `TRUE`/`FALSE`, errors as their `#CODE!`.

## License

MIT — see [LICENSE](LICENSE).
