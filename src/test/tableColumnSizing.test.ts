import assert from "node:assert/strict";
import test from "node:test";
import { measureTableColumnSizing } from "../shared/tableColumnSizing";
import { getParsedTables } from "../shared/tableModel";
import { Text } from "@codemirror/state";

const [table] = getParsedTables(Text.of(["| Key | Text |", "| --- | --- |", "| one | other |"]));
const widths = (...rows: { rowKind: "header" | "body"; values: string[] }[]) => measureTableColumnSizing(table, 80, undefined, rows).columns.map(({ widthCh }) => widthCh);

test("columns make room for rows that are drawn in the table without being its own", () => {
  const plain = widths();
  assert.deepEqual(measureTableColumnSizing(table, 80).columns.map(({ widthCh }) => widthCh), plain);
  const wider = widths({ rowKind: "body", values: ["one", "a good deal longer"] });
  assert.equal(wider[0], plain[0]);
  assert.ok(wider[1] >= "a good deal longer".length + 2, `${wider[1]}`);
  assert.deepEqual(widths({ rowKind: "body", values: ["one"] }), plain, "a row without a cell there asks for nothing");
});
