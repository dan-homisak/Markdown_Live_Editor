import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { Text } from "@codemirror/state";
import { buildSync } from "esbuild";
import type { computeDocumentDiff as Compute } from "../host/diffComputer";
import { wovenTables } from "../editor/diff/wovenTables";

// The engine is an ES module, which the compiled tests cannot require.
const bundle = buildSync({ entryPoints: [path.resolve("src/host/diffComputer.ts")], bundle: true, platform: "node", format: "cjs", write: false });
const loaded = { exports: {} as { computeDocumentDiff: typeof Compute } };
new Function("module", "exports", "require", bundle.outputFiles[0].text)(loaded, loaded.exports, require);

const text = (...lines: string[]): Text => Text.of(lines);
/** Old rows as `line above "row they stand above": cells`, with changed characters in brackets, and the numbers beside rows that stayed. */
function woven(original: Text, modified: Text): string[] {
  const diff = loaded.exports.computeDocumentDiff(original.toString(), modified.toString(), { ignoreTrimWhitespace: true, maxComputationTimeMs: 5000 });
  return wovenTables(original, modified, diff).map(table => [
    ...table.rows.map(({ at, line, head, whole, cells }) => {
      const shown = cells.map(({ value, changed, ranges }) => {
        let result = "", from = 0;
        for (const range of ranges) { result += `${value.slice(from, range.from)}[${value.slice(range.from, range.to)}]`; from = range.to; }
        return result + value.slice(from) + (changed ? "*" : "");
      }).join(" | ");
      return `${line}${head ? " head" : ""}${whole ? " gone" : ""} above ${at > table.to ? "nothing" : modified.lineAt(at).number}: ${shown}`;
    }),
    `numbers ${table.numbers.map(({ at, line }) => `${line}=${modified.lineAt(at).number}`).join(" ")}`,
  ].join("\n"));
}
const table = (...rows: string[]): string[] => ["| Key | Text |", "| --- | --- |", ...rows];

test("the old row stands above its replacement, and the others keep the original's number", () => {
  assert.deepEqual(woven(text("a", "", ...table("| one | old word |", "| two | same |")), text("a", "b", "", ...table("| one | new word |", "| two | same |"))),
    ["5 above 6: one | [old] word*\nnumbers 3=4 6=7"]);
});

test("each changed row has its old one right above it", () => {
  assert.deepEqual(woven(text(...table("| one | first old |", "| two | second old |", "| three | same |")), text(...table("| one | first new |", "| two | second new |", "| three | same |"))),
    ["3 above 3: one | first [old]*\n4 above 4: two | second [old]*\nnumbers 1=1 5=5"]);
});

test("a row that is gone stands above the next one that stayed, also at the end", () => {
  assert.deepEqual(woven(text(...table("| one | a |", "| two | b |", "| three | c |")), text(...table("| one | a |", "| three | c |"))),
    ["4 gone above 4: two | b\nnumbers 1=1 3=3 5=4"]);
  assert.deepEqual(woven(text(...table("| one | a |", "| two | b |"), "", "end"), text(...table("| one | a |"), "", "end")),
    ["4 gone above nothing: two | b\nnumbers 1=1 3=3"]);
});

test("an added row brings no old one", () => {
  assert.deepEqual(woven(text(...table("| one | a |")), text(...table("| one | a |", "| two | b |"))), ["numbers 1=1 3=3"]);
});

test("a changed header or alignment shows the old header", () => {
  const rows = ["| one | a |", "| two | b |"];
  assert.deepEqual(woven(text("| Key | Text |", "| --- | --- |", ...rows), text("| Key | Words |", "| --- | --- |", ...rows)).map(value => value.split("\n")[0]),
    ["1 head above 1: Key | [Text]*"]);
  assert.match(woven(text("| Key | Text |", "| --- | --- |", ...rows), text("| Key | Text |", "| --- | ---: |", ...rows))[0], /^1 head above 1: Key \| Text\*\nnumbers 3=3 4=4$/u);
});

test("cells keep their line breaks and pipes as the editor shows them", () => {
  assert.match(woven(text(...table("| one | a<br>old |")), text(...table("| one | a<br>new |")))[0], /^3 above 3: one \| a\n\[old\]\*/u);
  assert.match(woven(text(...table("| one | &#124; old |")), text(...table("| one | &#124; new |")))[0], /^3 above 3: one \| \| \[old\]\*/u);
});

test("a table with other columns is not woven", () => {
  assert.deepEqual(woven(text(...table("| one | a |", "| two | b |")), text("| Key | Unit | Text |", "| --- | --- | --- |", "| one | kg | a |", "| two | kg | b |")), []);
});
