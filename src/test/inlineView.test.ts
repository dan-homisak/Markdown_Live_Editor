import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { EditorSelection, EditorState, Text } from "@codemirror/state";
import { buildSync } from "esbuild";
import type { computeDocumentDiff as Compute } from "../host/diffComputer";
import { createComparisonField, setComparisonDiff } from "../editor/diff/comparisonField";
import { inlineView } from "../editor/diff/inlineView";
import type { TextRange } from "../shared/diffModel";

// The engine is an ES module that only the bundler can include, so what is tested is what ships.
const bundled = buildSync({ entryPoints: [path.join(process.cwd(), "src/host/diffComputer.ts")], bundle: true,
  format: "cjs", platform: "node", write: false, logLevel: "error" }).outputFiles[0].text;
const loaded = { exports: {} as { computeDocumentDiff: typeof Compute } };
new Function("module", "exports", "require", bundled)(loaded, loaded.exports, require);
const compare = (original: string, modified: string) =>
  loaded.exports.computeDocumentDiff(original, modified, { ignoreTrimWhitespace: true, maxComputationTimeMs: 5000 });
const view = (original: string, modified: string) => inlineView(Text.of(original.split("\n")), Text.of(modified.split("\n")), compare(original, modified));
const texts = (doc: string, ranges: readonly (TextRange | null)[]): (string | null)[] => ranges.map(range => range && doc.slice(range.from, range.to));
const table = (...rows: string[]): string => ["| Key | Text |", "| --- | --- |", ...rows].join("\n");

test("of the original only removed lines show", () => {
  const old = "same\nold one\nold two\nsame again\nend", shown = view(old, "same\nnew one\nsame again\nadded\nend");
  assert.deepEqual(texts(old, shown.original.shown), ["old one\nold two"]);
  assert.deepEqual(shown.original.taken, []);
  assert.deepEqual(shown.modified.shown, []);
  assert.deepEqual(texts(old, shown.above), ["old one\nold two", null], "an arrow reaches over the old lines too, where there are any");
});

test("a table with the same columns takes in its old rows, and the original's is not shown", () => {
  const rows = ["| one | same |", "| two | old |"], old = `before\n\n${table(...rows)}\n\nold text`;
  const shown = view(old, `before\n\n${table(rows[0], "| two | new |")}\n\nnew text`);
  assert.deepEqual(texts(old, shown.original.shown), ["old text"]);
  assert.deepEqual(texts(old, shown.original.taken), [table(...rows)]);
  assert.deepEqual(shown.modified.woven.map(({ rows }) => rows.map(({ line }) => line)), [[6]]);
  assert.deepEqual(texts(old, shown.above), [null, "old text"], "the arrow for a row is beside the modified table");
  assert.equal(shown.segments.filter(({ changed }) => changed).map(({ inline }) => inline).join(), "woven,stacked");
});

test("a table with other columns shows as a whole above the new one", () => {
  const old = `a\n\n${table("| one | x |", "| two | y |", "| three | z |")}\n\nb`;
  const shown = view(old, "a\n\n| Key | Unit | Text |\n| --- | --- | --- |\n| one | kg | x |\n| two | g | y |\n| three | m | z |\n\nb");
  assert.deepEqual(texts(old, shown.original.shown), [table("| one | x |", "| two | y |", "| three | z |")]);
  assert.deepEqual(shown.modified.woven, []);
});

test("where several changes share one piece, each arrow stays beside the new lines", () => {
  const body = ["| one | a |", "| two | b |", "| three | c |", "| four | d |", "| five | e |"];
  const old = table(...body), wide = body.map((row, index) => `${index === 0 ? "| one | A |" : index === 4 ? "| five | E |" : row}`);
  // The table on the original side only: the row of dashes is broken in the modified text.
  const now = ["| Key | Text |", "| --- | -- |", ...wide].join("\n");
  const shown = view(old, now);
  assert.deepEqual(texts(old, shown.original.shown), [old]);
  assert.ok(shown.above.length > 1);
  assert.ok(shown.above.every(range => range === null));
});

test("a table only one side has is one piece with all changes in it, and no line around it", () => {
  const broken = ["| Key | Text |", "| -- | -- |", "| a | 1 |", "| b | 2 |"], whole = ["| Key | Text |", "| --- | --- |", "| a | 1 |", "| b | 2 |", "| c | 3 |", "| d | 4 |"];
  for (const below of [[""], ["", "text", "more", "text", "end"]]) {
    const small = [...broken, ...below], large = [...whole, ...below];
    const grows = view(small.join("\n"), large.join("\n"));
    assert.deepEqual(grows.segments.filter(({ changed }) => changed).map(({ original, modified }) => [original, modified]), [[{ from: 1, to: 5 }, { from: 1, to: 7 }]]);
    const shrinks = view(large.join("\n"), small.join("\n"));
    assert.deepEqual(shrinks.segments.filter(({ changed }) => changed).map(({ original, modified }) => [original, modified]), [[{ from: 1, to: 7 }, { from: 1, to: 5 }]]);
  }
});

test("everything of the original that is not in the modified text is shown somewhere", () => {
  const random = ((seed: number) => () => (seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0) >>> 0)(7);
  const word = (): string => ["alpha", "beta", "gamma", "delta", "eps"][random() % 5];
  const row = (): string => `| ${word()} | ${word()} |`;
  const piece = (): string => random() % 3 === 0 ? `\n${table(...Array.from({ length: 1 + random() % 5 }, row))}\n` : Array.from({ length: 1 + random() % 4 }, word).join("\n");
  for (let round = 0; round < 1200; round++) {
    const pieces = Array.from({ length: 5 }, piece), old = pieces.map(text => random() % 6 === 0 ? text.replace("| --- | --- |", "| -- | -- |") : text).join("\n");
    const lines = pieces.map(text => random() % 3 === 0 ? piece() : text).join("\n").split("\n").filter(() => random() % 12 !== 0)
      .map(line => line.startsWith("| ---") && random() % 4 === 0 ? "| -- | -- |" : line);
    const now = lines.join("\n"), diff = compare(old, now), before = Text.of(old.split("\n")), shown = inlineView(before, Text.of(lines), diff);
    const visible = new Set<number>(shown.modified.woven.flatMap(({ rows }) => rows.map(({ line }) => line)));
    for (const { from, to } of shown.original.shown) for (let line = before.lineAt(from).number; line <= before.lineAt(to).number; line++) visible.add(line);
    // The row of dashes is never drawn; the header stands for it.
    const heads = new Set(shown.modified.woven.flatMap(({ rows }) => rows.filter(({ head }) => head).map(({ line }) => line + 1)));
    for (const { original } of diff.blocks) for (let line = original.start; line < original.end; line++)
      assert.ok(visible.has(line) || heads.has(line), `round ${round}: line ${line} (${before.line(line).text}) of\n${old}\n--- against\n${now}`);
    let end = { original: 1, modified: 1 };
    for (const { original, modified, changed } of shown.segments) {
      const text = (doc: Text, { from, to }: { from: number; to: number }) => Array.from({ length: to - from }, (_, index) => doc.line(from + index).text.trim());
      if (!changed) assert.deepEqual(text(before, original), text(Text.of(lines), modified), `round ${round}: lines that are the same on both sides, of\n${old}\n--- against\n${now}`);
      assert.deepEqual([original.from, modified.from], [end.original, end.modified], `round ${round}`);
      end = { original: original.to, modified: modified.to };
    }
    assert.deepEqual(end, { original: before.lines + 1, modified: lines.length + 1 });
  }
});

test("many changes cost little", () => {
  const lines = Array.from({ length: 20000 }, (_, index) => `line ${index}`), old = lines.join("\n");
  const now = lines.map((line, index) => index % 2 ? line : `${line} changed`).join("\n"), diff = compare(old, now);
  const start = performance.now();
  assert.equal(inlineView(Text.of(old.split("\n")), Text.of(now.split("\n")), diff).above.length, diff.blocks.length);
  assert.ok(performance.now() - start < 300);
});

test("a selection in the original stays in the lines that show", () => {
  const old = "same\nold one\nold two\nsame again\nold three\nend", now = "same\nsame again\nend";
  const { field, extension } = createComparisonField("original"), diff = compare(old, now);
  const shown = inlineView(Text.of(old.split("\n")), Text.of(now.split("\n")), diff);
  const start = EditorState.create({ doc: old, extensions: extension }).update({ effects: setComparisonDiff.of({ diff, indicators: true, inline: shown.original }) }).state;
  const select = (state: EditorState, anchor: number, head: number) => state.update({ selection: EditorSelection.single(anchor, head) }).state;
  const text = (state: EditorState) => state.sliceDoc(state.selection.main.from, state.selection.main.to);
  assert.equal(start.field(field).inline, shown.original);
  const pressed = select(start, 9, 9);
  assert.equal(pressed.selection.main.head, 9);
  assert.equal(text(select(pressed, 9, 40)), "one\nold two", "a drag over lines that do not show ends where they start");
  assert.equal(text(select(pressed, 0, old.length)), "old one\nold two", "everything is everything that shows there");
  assert.equal(select(pressed, 30, 30).selection.main.head, 20, "the caret does not leave to where nobody sees it");
  assert.equal(text(select(pressed, 34, 45)), "d three", "another press starts in other lines");
  const plain = EditorState.create({ doc: old, extensions: extension });
  assert.equal(text(select(plain, 0, old.length)), old, "side by side nothing changes");
});
