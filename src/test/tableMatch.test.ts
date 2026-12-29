import assert from "node:assert/strict";
import { test } from "node:test";
import { matchTables, TableText } from "../shared/tableMatch";

const table = (header: string, ...body: string[]): TableText => {
  const cells = (row: string): string[] => row.split("|").map(cell => cell.trim());
  return { header: cells(header), body: body.map(cells) };
};

test("an edited cell keeps its row and its column", () => {
  assert.deepEqual(matchTables(table("Name|Note", "Pears|old orchard", "Plums|dark"), table("Name|Note", "Pears|new orchard", "Plums|dark")),
    { columns: [[0, 0], [1, 1]], rows: [[0, 0], [1, 1]] });
});

test("a cell edited beside an added row is an edit and an added row", () => {
  assert.deepEqual(matchTables(table("Key|Value", "one|first value", "two|second value"),
    table("Key|Value", "one|first value", "two|second, edited value", "three|third value")).rows, [[0, 0], [1, 1], [null, 2]]);
  assert.deepEqual(matchTables(table("Key|Value", "one|first value", "two|second value"),
    table("Key|Value", "one|first value", "three|third value", "two|second, edited value")).rows, [[0, 0], [null, 1], [1, 2]]);
});

test("a row added in one place and one removed in another stay two changes", () => {
  assert.deepEqual(matchTables(table("Name|Quantity", "Alpha|1", "Beta|2", "Gamma|3", "Delta|4"),
    table("Name|Quantity", "Alpha|1", "Beta|2", "Between|2.5", "Gamma|3")).rows, [[0, 0], [1, 1], [null, 2], [2, 3], [3, null]]);
});

test("a new column leaves every row in place", () => {
  assert.deepEqual(matchTables(table("Name|Quantity", "North|5", "South|6"), table("Name|Unit|Quantity", "North|kg|5", "South|kg|6")),
    { columns: [[0, 0], [null, 1], [1, 2]], rows: [[0, 0], [1, 1]] });
});

test("a renamed column is found by its content, a rewritten one by its name", () => {
  assert.deepEqual(matchTables(table("Name|Qty", "North|5", "South|6"), table("Name|Quantity", "North|5", "South|6")).columns, [[0, 0], [1, 1]]);
  assert.deepEqual(matchTables(table("Name|Qty", "North|5", "South|6"), table("Name|Qty", "North|50", "South|60")).columns, [[0, 0], [1, 1]]);
});

test("a column that moved is gone in one place and new in the other", () => {
  assert.deepEqual(matchTables(table("A|B|C", "1|2|3", "4|5|6"), table("B|C|A", "2|3|1", "5|6|4")).columns, [[0, null], [1, 0], [2, 1], [null, 2]]);
});

test("a table with one column pairs an edited row by its text", () => {
  assert.deepEqual(matchTables(table("Step", "Open the window", "Close it"), table("Step", "Open the windows", "Close it")).rows, [[0, 0], [1, 1]]);
  assert.deepEqual(matchTables(table("Step", "Open", "Close"), table("Step", "Wait", "Close")).rows, [[0, null], [null, 0], [1, 1]]);
});

test("equal rows, empty tables and tables without a common column", () => {
  assert.deepEqual(matchTables(table("A|B", "x|x", "x|x", "x|x"), table("A|B", "x|x", "x|x")).rows, [[0, 0], [1, 1], [2, null]]);
  assert.deepEqual(matchTables(table("A|B"), table("A|B", "1|2")).rows, [[null, 0]]);
  assert.deepEqual(matchTables(table("A", "1"), table("Z", "9")), { columns: [[0, null], [null, 0]], rows: [[0, null], [null, 0]] });
});

test("each row and column of both sides occurs once and in order, whatever the tables hold", () => {
  let seed = 7;
  const random = (limit: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
  for (let round = 0; round < 400; round++) {
    const width = 1 + random(4);
    const make = (columns: number): TableText => ({ header: Array.from({ length: columns }, () => "abc"[random(3)]),
      body: Array.from({ length: random(8) }, () => Array.from({ length: random(columns + 1) }, () => ["", "x", "yy", "xyx"][random(4)])) });
    const original = make(width), modified = make(1 + random(4)), match = matchTables(original, modified);
    for (const [pairs, counts] of [[match.columns, [original.header.length, modified.header.length]], [match.rows, [original.body.length, modified.body.length]]] as const) {
      for (const side of [0, 1] as const) {
        assert.deepEqual(pairs.map(pair => pair[side]).filter(place => place !== null), Array.from({ length: counts[side] }, (_, index) => index));
      }
    }
  }
});

test("a long table with changes far apart is matched quickly", () => {
  const body = Array.from({ length: 10_000 }, (_, index) => [`row ${index}`, `${index % 7}`, "same"]);
  const changed = body.map(row => [...row]);
  changed.splice(9_000, 1);
  changed[5_000][1] = "edited";
  changed.splice(100, 0, ["new", "row", "here"]);
  const started = performance.now();
  const { rows } = matchTables({ header: ["A", "B", "C"], body }, { header: ["A", "B", "C"], body: changed });
  assert.ok(performance.now() - started < 500, `${performance.now() - started} ms`);
  assert.deepEqual(rows.filter(([old, now]) => old === null || now === null), [[null, 100], [9_000, null]]);
  assert.ok(rows.some(([old, now]) => old === 5_000 && now === 5_001), "the edited row is one row");
});

test("a long table with an edit in every row is matched by the value that names a row", () => {
  const body = (edit: number): string[][] => Array.from({ length: 3000 }, (_, row) => ["same", String(row), `note ${row % 7}`, String(row * 3 + edit)]);
  const old = body(0), now = body(1);
  now.splice(1500, 0, ["same", "new", "note", "0"]);
  const { rows } = matchTables({ header: ["a", "id", "note", "n"], body: old }, { header: ["a", "id", "note", "n"], body: now });
  assert.deepEqual(rows.filter(([a, b]) => a === null || b === null), [[null, 1500]]);
  assert.ok(rows.every(([a, b]) => a === null || b === a + (a >= 1500 ? 1 : 0)));
});

test("very wide and very long tables are matched without running out of memory", () => {
  const wide = (name: string): TableText => ({ header: Array.from({ length: 20_000 }, (_, column) => column === 10_000 ? "renamed" + name : `${column}`), body: [] });
  const { columns } = matchTables(wide("a"), wide("b"));
  assert.equal(columns.filter(([old, now]) => old === now).length, 19_999);
  const long = (name: string): TableText => ({ header: ["a"], body: Array.from({ length: 200_000 }, (_, row) => [`${name} ${row}`]) });
  assert.equal(matchTables(long("old"), long("new")).rows.length, 400_000);
});

test("rows that all changed meet within a second or two", () => {
  let seed = 5;
  const number = (): string => String((seed = seed * 48271 % 2147483647) % 100_000 / 100);
  const table = (long: number): TableText => ({ header: Array.from({ length: 10 }, (_, column) => `h${column}`),
    body: Array.from({ length: 500 }, () => Array.from({ length: 10 }, () => Array.from({ length: long }, number).join(" "))) });
  for (const long of [1, 25]) {
    const started = performance.now();
    matchTables(table(long), table(long));
    assert.ok(performance.now() - started < 4000, `${Math.round(performance.now() - started)} ms for cells of ${long} numbers`);
  }
});

test("matching stops when its time is over", () => {
  const table = (name: string): TableText => ({ header: ["a", "b"], body: Array.from({ length: 200 }, (_, row) => [`${name}${row}`, `${row}`]) });
  let asked = 0;
  assert.equal(matchTables(table("x"), table("y"), () => ++asked > 20), null);
});
