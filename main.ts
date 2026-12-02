// make.fun tiny spreadsheet — SPEC v1 evaluator (entry submission).
// Reads /input/<id>/workbook.txt, writes /output/<id>/values.txt.
// Layout: MAKEFUN_INPUT_DIR/<id>/workbook.txt -> MAKEFUN_OUTPUT_DIR/<id>/values.txt
// (falls back to /input and /output when the variables are unset).

import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- values
// A value: number | string | boolean | {e: string} (error) | null (blank).

const ERROR_CODES = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!', '#CIRC!'] as const;
type ErrCode = (typeof ERROR_CODES)[number];
const E: Record<string, { e: string }> = {};
for (const c of ERROR_CODES) E[c] = Object.freeze({ e: c });
const errorOf = (code: string) => E[code];
const isError = (v: unknown): v is { e: string } =>
  v !== null && typeof v === 'object' && typeof (v as { e?: unknown }).e === 'string';

const SERIAL_MIN = 61;
const SERIAL_MAX = 2958465;

// ---------------------------------------------------------------- cells

const COLS = 26;
const ROWS = 999;
const keyOf = (c: number, r: number) => r * 32 + c;

type Cell = { ref: string; c: number; r: number; content: string };

function constantOf(content: string): value {
  if (content.startsWith("'")) return content.slice(1);
  if (content === 'TRUE') return true;
  if (content === 'FALSE') return false;
  if (/^-?\d+(\.\d+)?$/.test(content)) return Number(content);
  return content;
}

function parseWorkbook(text: string): Cell[] {
  const cells: Cell[] = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const tab = line.indexOf('\t');
    const m = /^([A-Z])([1-9]\d{0,2})$/.exec(line.slice(0, tab));
    if (tab < 0 || m === null)
      throw new Error('workbook.txt: a line that is no <ref>\\t<content>: ' + JSON.stringify(line.slice(0, 40)));
    cells.push({ ref: m[0], c: m[1].charCodeAt(0) - 64, r: Number(m[2]), content: line.slice(tab + 1) });
  }
  return cells;
}

// ---------------------------------------------------------------- the grammar

type Token =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'ref'; v: string }
  | { t: 'word'; v: string }
  | { t: 'op'; v: string };

const TOKEN_RE =
  /\s*(?:(\d+(?:\.\d+)?)|("(?:[^"]|"")*")|(\$?[A-Z]\$?[1-9]\d{0,2}(?::\$?[A-Z]\$?[1-9]\d{0,2})?)(?![A-Za-z0-9_.(])|([A-Za-z_][A-Za-z0-9_.]*)|(<>|<=|>=|[-+*/^&=<>%(),]))/y;

function tokens(src: string): Token[] {
  const out: Token[] = [];
  TOKEN_RE.lastIndex = 0;
  let at = 0;
  while (at < src.length) {
    if (/^\s*$/.test(src.slice(at))) break;
    TOKEN_RE.lastIndex = at;
    const m = TOKEN_RE.exec(src);
    if (m === null) throw new SyntaxError('no token at ' + at + ' of ' + JSON.stringify(src));
    at = TOKEN_RE.lastIndex;
    if (m[1] !== undefined) out.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ t: 'str', v: m[2].slice(1, -1).replaceAll('""', '"') });
    else if (m[3] !== undefined) out.push({ t: 'ref', v: m[3].replaceAll('$', '') });
    else if (m[4] !== undefined) out.push({ t: 'word', v: m[4].toUpperCase() });
    else if (m[5] !== undefined) out.push({ t: 'op', v: m[5] });
  }
  return out;
}

const cellOf = (s: string) => ({ c: s.charCodeAt(0) - 64, r: Number(s.slice(1)) });

type Node =
  | { k: 'lit'; v: value }
  | { k: 'ref'; c: number; r: number }
  | { k: 'range'; c1: number; r1: number; c2: number; r2: number }
  | { k: 'name'; v: string }
  | { k: 'neg'; op: string; a: Node }
  | { k: 'pct'; a: Node }
  | { k: 'fn'; name: string; args: Node[] }
  | { k: 'bin'; op: string; a: Node; b: Node };

function parseFormula(src: string): Node {
  const ts = tokens(src);
  let i = 0;
  const peek = () => ts[i];
  const isOp = (v: string) => ts[i] !== undefined && ts[i].t === 'op' && ts[i].v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new SyntaxError('expected ' + v + ' in ' + JSON.stringify(src));
    i++;
  };
  const binary = (next: () => Node, ops: string[]) => () => {
    let a = next();
    while (ts[i] !== undefined && ts[i].t === 'op' && ops.includes(ts[i].v)) {
      const op = ts[i++].v;
      a = { k: 'bin', op, a, b: next() };
    }
    return a;
  };
  const primary = (): Node => {
    const t = ts[i++];
    if (t === undefined) throw new SyntaxError('unexpected end of ' + JSON.stringify(src));
    if (t.t === 'num') return { k: 'lit', v: t.v };
    if (t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'ref') {
      const [p, q] = t.v.split(':');
      if (q === undefined) return { k: 'ref', ...cellOf(p) };
      const a = cellOf(p);
      const b = cellOf(q);
      return {
        k: 'range',
        c1: Math.min(a.c, b.c),
        r1: Math.min(a.r, b.r),
        c2: Math.max(a.c, b.c),
        r2: Math.max(a.r, b.r),
      };
    }
    if (t.t === 'word') {
      if (isOp('(')) {
        i++;
        const args: Node[] = [];
        if (!isOp(')')) {
          args.push(comparison());
          while (isOp(',')) {
            i++;
            args.push(comparison());
          }
        }
        expect(')');
        return { k: 'fn', name: t.v, args };
      }
      if (t.v === 'TRUE' || t.v === 'FALSE') return { k: 'lit', v: t.v === 'TRUE' };
      return { k: 'name', v: t.v };
    }
    if (t.t === 'op' && t.v === '(') {
      const e = comparison();
      expect(')');
      return e;
    }
    throw new SyntaxError('unexpected ' + t.v + ' in ' + JSON.stringify(src));
  };
  const unary = (): Node => {
    if (isOp('-') || isOp('+')) {
      const op = ts[i++].v;
      return { k: 'neg', op, a: unary() };
    }
    return primary();
  };
  const percent = (): Node => {
    let a = unary();
    while (isOp('%')) {
      i++;
      a = { k: 'pct', a };
    }
    return a;
  };
  const power = binary(percent, ['^']);
  const product = binary(power, ['*', '/']);
  const sum = binary(product, ['+', '-']);
  const concat = binary(sum, ['&']);
  const comparison = binary(concat, ['=', '<>', '<', '>', '<=', '>=']);
  const tree = comparison();
  if (peek() !== undefined) throw new SyntaxError('trailing ' + peek()!.v + ' in ' + JSON.stringify(src));
  return tree;
}

/** Every cell a tree names (single references and every cell of every range). */
function namesOf(tree: Node, singles: { c: number; r: number }[], rects: Node[]): void {
  if (tree.k === 'ref') singles.push(tree);
  else if (tree.k === 'range') rects.push(tree);
  else if (tree.k === 'bin') {
    namesOf(tree.a, singles, rects);
    namesOf(tree.b, singles, rects);
  } else if (tree.k === 'neg' || tree.k === 'pct') namesOf(tree.a, singles, rects);
  else if (tree.k === 'fn') for (const a of tree.args) namesOf(a, singles, rects);
}

// ---------------------------------------------------------------- dates (proleptic Gregorian day numbers, 1970 = 0)

function daysFromCivil(y: number, m: number, d: number): number {
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(z: number): [number, number, number] {
  z += 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

/** Serial 0's day number: the thirtieth of December 1899, so serial 61 is the first of March 1900, as in Excel. */
const EPOCH = daysFromCivil(1899, 12, 30);

// ---------------------------------------------------------------- the sheet

type value = number | string | boolean | { e: string } | null;

/** parseFormula is pure, so its results are shared by every workbook of the run. */
const asts = new Map<string, Node>();

/** A sheet over parseWorkbook's cells. valueOf(ref) is a cell's value. */
function makeSheet(cells: Cell[]) {
  const at = new Map<number, { cell: Cell; formula: boolean; ast: Node | null; value?: value }>();
  for (const cell of cells) {
    if (cell.c < 1 || cell.c > COLS || cell.r < 1 || cell.r > ROWS)
      throw new Error('a cell off the grid: ' + cell.ref);
    const formula = cell.content.startsWith('=');
    let ast: Node | null = null;
    if (formula) {
      const src = cell.content.slice(1);
      const cached = asts.get(src);
      ast = cached !== undefined ? cached : parseFormula(src);
      asts.set(src, ast);
    }
    at.set(keyOf(cell.c, cell.r), {
      cell,
      formula,
      ast,
      value: formula ? undefined : constantOf(cell.content),
    });
  }

  // The static reference graph and its cycles (Tarjan): a formula cell on a cycle is #CIRC!.
  type FNode = { cell: Cell; formula: boolean; ast: Node | null; value?: value };
  const formulas = [...at.values()].filter((x) => x.formula);
  const deps = new Map<FNode, FNode[]>();
  for (const f of formulas) {
    const singles: { c: number; r: number }[] = [];
    const rects: Node[] = [];
    namesOf(f.ast!, singles, rects);
    const out = new Set<FNode>();
    for (const s of singles) {
      const g = at.get(keyOf(s.c, s.r));
      if (g !== undefined && g.formula) out.add(g);
    }
    for (const q of rects)
      for (const g of formulas)
        if (g.cell.c >= q.c1! && g.cell.c <= q.c2! && g.cell.r >= q.r1! && g.cell.r <= q.r2!) out.add(g);
    deps.set(f, [...out]);
  }
  const circular = new Set<FNode>();
  {
    let n = 0;
    const index = new Map<FNode, number>();
    const low = new Map<FNode, number>();
    const stack: FNode[] = [];
    const on = new Set<FNode>();
    const visit = (v: FNode) => {
      index.set(v, n);
      low.set(v, n);
      n++;
      stack.push(v);
      on.add(v);
      for (const w of deps.get(v)!) {
        if (!index.has(w)) {
          visit(w);
          low.set(v, Math.min(low.get(v)!, low.get(w)!));
        } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
      if (low.get(v) === index.get(v)) {
        const comp: FNode[] = [];
        let w: FNode;
        do {
          w = stack.pop()!;
          on.delete(w);
          comp.push(w);
        } while (w !== v);
        if (comp.length > 1 || deps.get(v)!.includes(v)) for (const x of comp) circular.add(x);
      }
    };
    for (const f of formulas) if (!index.has(f)) visit(f);
  }

  const fail = (code: ErrCode) => errorOf(code);
  const fin = (x: number) => (Number.isFinite(x) ? x : fail('#NUM!'));

  const cellValue = (c: number, r: number): value => {
    const x = at.get(keyOf(c, r));
    if (x === undefined) return null;
    if (!x.formula) return x.value ?? null;
    if (circular.has(x)) return fail('#CIRC!');
    if (x.value === undefined) x.value = result(ev(x.ast!));
    return x.value;
  };
  const result = (v: value): value => (v === null ? 0 : v === undefined ? fail('#VALUE!') : v);

  const NUM_TEXT_RE = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(%?)\s*$/;
  const toNum = (v: value): value => {
    if (typeof v === 'number') return v;
    if (v === null) return 0;
    if (isError(v)) return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    const m = NUM_TEXT_RE.exec(v as string);
    if (m === null) return fail('#VALUE!');
    return m[2] === '%' ? Number(m[1]) / 100 : Number(m[1]);
  };
  const numText = (n: number): string => {
    if (n === 0) return '0';
    return String(Number(n.toPrecision(15)));
  };
  const toText = (v: value): value => {
    if (typeof v === 'string') return v;
    if (v === null) return '';
    if (isError(v)) return v;
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return numText(v as number);
  };
  const toBool = (v: value): value => {
    if (typeof v === 'boolean') return v;
    if (isError(v)) return v;
    if (v === null) return false;
    if (typeof v === 'number') return v !== 0;
    const u = (v as string).toUpperCase();
    if (u === 'TRUE') return true;
    if (u === 'FALSE') return false;
    return fail('#VALUE!');
  };
  const rank = (v: value) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
  /** -1, 0 or 1: a before b in the comparison order (numbers, then text case-folded, then FALSE and TRUE). */
  const order = (a: value, b: value): number => {
    if (a === null || b === null) {
      if (a === null && b === null) return 0;
      if (a === null) a = typeof b === 'number' ? 0 : typeof b === 'string' ? '' : false;
      else b = typeof a === 'number' ? 0 : typeof a === 'string' ? '' : false;
    }
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    if (ra === 1) {
      const la = (a as string).toLowerCase();
      const lb = (b as string).toLowerCase();
      return la < lb ? -1 : la > lb ? 1 : 0;
    }
    const x = Number(a);
    const y = Number(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const sameType = (a: value, b: value) =>
    a !== null && b !== null && !isError(a) && !isError(b) && rank(a) === rank(b);

  const rectOf = (node: Node): { c1: number; r1: number; c2: number; r2: number } | null =>
    node.k === 'range'
      ? { c1: node.c1, r1: node.r1, c2: node.c2, r2: node.r2 }
      : node.k === 'ref'
        ? { c1: node.c, r1: node.r, c2: node.c, r2: node.r }
        : null;
  const cellsOf = (q: { c1: number; r1: number; c2: number; r2: number }): value[] => {
    const out: value[] = [];
    for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) out.push(cellValue(c, r));
    return out;
  };
  /** The numbers SUM, AVERAGE, MIN and MAX read: a reference's numbers (its first error stops them), a value coerced. */
  const numbers = (args: Node[]): value | number[] => {
    const out: number[] = [];
    for (const a of args) {
      const q = rectOf(a);
      if (q !== null) {
        for (const v of cellsOf(q)) {
          if (isError(v)) return v;
          if (typeof v === 'number') out.push(v);
        }
      } else {
        const v = toNum(ev(a));
        if (isError(v)) return v;
        out.push(v as number);
      }
    }
    return out;
  };
  /** The position (0-based) MATCH and VLOOKUP find for v in list by match type t (0, 1 or -1), -1 when none. */
  const lookup = (v: value, list: value[], t: number): number => {
    let found = -1;
    for (let k = 0; k < list.length; k++) {
      const x = list[k];
      if (!sameType(x, v)) continue;
      const o = order(x, v);
      if (t === 0) {
        if (o === 0) return k;
      } else if (t === 1 ? o <= 0 : o >= 0) found = k;
      else break;
    }
    return found;
  };
  const whole = (v: value): value => (isError(v) ? v : Math.trunc(v as number));
  const count = (args: Node[], lo: number, hi: number) => args.length >= lo && args.length <= hi;

  const FUNCTIONS: Record<string, (args: Node[]) => value> = {
    SUM: (args) => {
      const xs = numbers(args);
      if (isError(xs)) return xs;
      let s = 0;
      for (const x of xs as number[]) s += x;
      return fin(s);
    },
    AVERAGE: (args) => {
      const xs = numbers(args);
      if (isError(xs)) return xs;
      if ((xs as number[]).length === 0) return fail('#DIV/0!');
      let s = 0;
      for (const x of xs as number[]) s += x;
      return fin(s / (xs as number[]).length);
    },
    MIN: (args) => {
      const xs = numbers(args);
      if (isError(xs)) return xs;
      const arr = xs as number[];
      let m = arr.length === 0 ? 0 : arr[0];
      for (const x of arr) if (x < m) m = x;
      return m;
    },
    MAX: (args) => {
      const xs = numbers(args);
      if (isError(xs)) return xs;
      const arr = xs as number[];
      let m = arr.length === 0 ? 0 : arr[0];
      for (const x of arr) if (x > m) m = x;
      return m;
    },
    COUNT: (args) => {
      let n = 0;
      for (const a of args) {
        const q = rectOf(a);
        if (q !== null) {
          for (const v of cellsOf(q)) if (typeof v === 'number') n++;
          continue;
        }
        const v = ev(a);
        if (typeof v === 'number') n++;
        else if (typeof v === 'boolean' || (typeof v === 'string' && !isError(toNum(v)))) n++;
      }
      return n;
    },
    IF: (args) => {
      if (!count(args, 2, 3)) return fail('#VALUE!');
      const c = toBool(ev(args[0]));
      if (isError(c)) return c;
      if (c) return ev(args[1]);
      return args.length === 3 ? ev(args[2]) : false;
    },
    VLOOKUP: (args) => {
      if (!count(args, 3, 4)) return fail('#VALUE!');
      const v = ev(args[0]);
      if (isError(v)) return v;
      if (v === null) return fail('#N/A');
      const q = rectOf(args[1]);
      if (q === null) return fail('#VALUE!');
      const col = whole(toNum(ev(args[2])));
      if (isError(col)) return col;
      const approx = args.length === 4 ? toBool(ev(args[3])) : true;
      if (isError(approx)) return approx;
      if ((col as number) < 1) return fail('#VALUE!');
      if ((col as number) > q.c2 - q.c1 + 1) return fail('#REF!');
      const keys = cellsOf({ c1: q.c1, r1: q.r1, c2: q.c1, r2: q.r2 });
      const k = lookup(v, keys, approx ? 1 : 0);
      if (k < 0) return fail('#N/A');
      return cellValue(q.c1 + (col as number) - 1, q.r1 + k);
    },
    INDEX: (args) => {
      if (!count(args, 2, 3)) return fail('#VALUE!');
      const q = rectOf(args[0]);
      if (q === null) return fail('#VALUE!');
      let row = whole(toNum(ev(args[1])));
      if (isError(row)) return row;
      let col: value = 1;
      if (args.length === 3) {
        col = whole(toNum(ev(args[2])));
        if (isError(col)) return col;
      } else if (q.r1 === q.r2 && q.c2 > q.c1) {
        col = row;
        row = 1;
      }
      if ((row as number) < 1 || (col as number) < 1) return fail('#VALUE!');
      if ((row as number) > q.r2 - q.r1 + 1 || (col as number) > q.c2 - q.c1 + 1) return fail('#REF!');
      return cellValue(q.c1 + (col as number) - 1, q.r1 + (row as number) - 1);
    },
    MATCH: (args) => {
      if (!count(args, 2, 3)) return fail('#VALUE!');
      const v = ev(args[0]);
      if (isError(v)) return v;
      if (v === null) return fail('#N/A');
      const q = rectOf(args[1]);
      if (q === null) return fail('#VALUE!');
      let t = 1;
      if (args.length === 3) {
        const tt = whole(toNum(ev(args[2])));
        if (isError(tt)) return tt;
        t = Math.sign(tt as number);
      }
      if (q.r1 !== q.r2 && q.c1 !== q.c2) return fail('#N/A');
      const k = lookup(v, cellsOf(q), t);
      return k < 0 ? fail('#N/A') : k + 1;
    },
    CONCAT: (args) => {
      let s = '';
      for (const a of args) {
        const q = rectOf(a);
        for (const v of q !== null ? cellsOf(q) : [ev(a)]) {
          const t = toText(v);
          if (isError(t)) return t;
          s += t as string;
        }
      }
      return s;
    },
    LEFT: (args) => side(args, true),
    RIGHT: (args) => side(args, false),
    LEN: (args) => {
      if (!count(args, 1, 1)) return fail('#VALUE!');
      const t = toText(ev(args[0]));
      return isError(t) ? t : (t as string).length;
    },
    DATE: (args) => {
      if (!count(args, 3, 3)) return fail('#VALUE!');
      const p: number[] = [];
      for (const a of args) {
        const x = whole(toNum(ev(a)));
        if (isError(x)) return x;
        p.push(x as number);
      }
      const [y, m, d] = p;
      if (y < 1900 || y > 9999) return fail('#NUM!');
      const months = y * 12 + (m - 1);
      const yy = Math.floor(months / 12);
      const serial = daysFromCivil(yy, months - yy * 12 + 1, 1) + (d - 1) - EPOCH;
      if (serial < SERIAL_MIN || serial > SERIAL_MAX) return fail('#NUM!');
      return serial;
    },
    YEAR: (args) => part(args, 0),
    MONTH: (args) => part(args, 1),
    DAY: (args) => part(args, 2),
  };
  function side(args: Node[], left: boolean): value {
    if (!count(args, 1, 2)) return fail('#VALUE!');
    const t = toText(ev(args[0]));
    if (isError(t)) return t;
    const n = args.length === 2 ? whole(toNum(ev(args[1]))) : 1;
    if (isError(n)) return n;
    if ((n as number) < 0) return fail('#VALUE!');
    const s = t as string;
    return left ? s.slice(0, n as number) : n === 0 ? '' : s.slice(-(n as number));
  }
  function part(args: Node[], k: 0 | 1 | 2): value {
    if (!count(args, 1, 1)) return fail('#VALUE!');
    let n = toNum(ev(args[0]));
    if (isError(n)) return n;
    n = Math.floor(n as number);
    if (n < SERIAL_MIN || n > SERIAL_MAX) return fail('#NUM!');
    return civilFromDays(n + EPOCH)[k];
  }

  /** A tree's value in a value context (a range there is #VALUE!). */
  function ev(n: Node): value {
    switch (n.k) {
      case 'lit':
        return n.v;
      case 'ref':
        return cellValue(n.c, n.r);
      case 'range':
        return fail('#VALUE!');
      case 'name':
        return fail('#NAME?');
      case 'neg': {
        const v = ev(n.a);
        if (n.op === '+') return v;
        const x = toNum(v);
        return isError(x) ? x : x === 0 ? 0 : -(x as number);
      }
      case 'pct': {
        const x = toNum(ev(n.a));
        return isError(x) ? x : (x as number) / 100;
      }
      case 'fn': {
        const f = FUNCTIONS[n.name];
        return f === undefined ? fail('#NAME?') : f(n.args);
      }
      case 'bin':
        return binary(n.op, ev(n.a), ev(n.b));
    }
  }
  function binary(op: string, a: value, b: value): value {
    if (op === '&') {
      const s = toText(a);
      if (isError(s)) return s;
      const t = toText(b);
      return isError(t) ? t : (s as string) + (t as string);
    }
    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
      if (isError(a)) return a;
      if (isError(b)) return b;
      const o = order(a, b);
      return op === '=' ? o === 0 : op === '<>' ? o !== 0 : op === '<' ? o < 0 : op === '>' ? o > 0 : op === '<=' ? o <= 0 : o >= 0;
    }
    const x = toNum(a);
    if (isError(x)) return x;
    const y = toNum(b);
    if (isError(y)) return y;
    const xn = x as number;
    const yn = y as number;
    if (op === '+') return fin(xn + yn);
    if (op === '-') return fin(xn - yn);
    if (op === '*') return fin(xn * yn);
    if (op === '/') return yn === 0 ? fail('#DIV/0!') : fin(xn / yn);
    if (xn === 0 && yn === 0) return fail('#NUM!');
    if (xn === 0 && yn < 0) return fail('#DIV/0!');
    const p = Math.pow(xn, yn);
    return Number.isNaN(p) ? fail('#NUM!') : fin(p);
  }

  const sheet = {
    valueOf: (ref: string): value => {
      const { c, r } = cellOf(ref);
      return cellValue(c, r);
    },
    isCircular: (ref: string): boolean => {
      const { c, r } = cellOf(ref);
      const x = at.get(keyOf(c, r));
      return x !== undefined && circular.has(x);
    },
  };
  return sheet;
}

// ---------------------------------------------------------------- answers

/** A value as values.txt writes it: a number in JavaScript's shortest form, text as a JSON string, TRUE, FALSE or an error code. */
function formatValue(v: value): string {
  if (isError(v)) return (v as { e: string }).e;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === null) return '0';
  return String(v === 0 ? 0 : v);
}

/** Every formula cell of workbook.txt and its value, in file order: [[ref, values.txt's text]]. */
function evaluateWorkbook(text: string): [string, string][] {
  const cells = parseWorkbook(text);
  const sheet = makeSheet(cells);
  return cells
    .filter((x) => x.content.startsWith('='))
    .map((x) => [x.ref, formatValue(sheet.valueOf(x.ref))]);
}

// ---------------------------------------------------------------- entry

const IN = process.env.MAKEFUN_INPUT_DIR || '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR || '/output';

function main(): void {
  const ids = existsSync(IN) ? readdirSync(IN).filter((d) => existsSync(join(IN, d, 'workbook.txt'))) : [];
  for (const id of ids) {
    // One bad workbook must not abort the run: the other instances can still be graded.
    try {
      const text = readFileSync(join(IN, id, 'workbook.txt'), 'utf-8');
      const rows = evaluateWorkbook(text);
      mkdirSync(join(OUT, id), { recursive: true });
      writeFileSync(join(OUT, id, 'values.txt'), rows.map(([ref, v]) => ref + '\t' + v + '\n').join(''));
    } catch (e) {
      console.error(`tiny-spreadsheet: skipping ${id}: ${(e as Error).message}`);
    }
  }
}

main();
