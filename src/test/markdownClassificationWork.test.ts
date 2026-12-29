import assert from "node:assert/strict";
import { Text } from "@codemirror/state";
import { markdownDocumentIndex } from "../editor/markdown/markdownDocumentIndex";
import { classifyMarkdownLists } from "../editor/markdown/markdownListStructure";
import { classifyMarkdownMarkers, markdownRangeContained, markdownRangesOverlap, markdownRenderingParser } from "../editor/markdown/markdownSyntax";
import { findMarkdownLinkAt } from "../shared/markdownLinkValidation";
import { getParsedTables } from "../shared/tableModel";

// These functions run over the whole document on every edit. What they do for one node must
// not grow with the number of tables, or typing slows down with the square of the length.
// The work is counted, not timed: how often a table's position is read.
const block = (index: number): string[] => [`## Section ${index}`, "",
  `Paragraph ${index} with **strong** text, \`code\` and a [link](https://example.com/${index}).`, "",
  "- first item", "- second item", "", "| A | B |", "| --- | --- |", `| ${index} | cell |`, ""];

const reference = ["See [ref].", "", "[ref]: https://example.com/ref", ""];

function countedDocument(repeats: number) {
  const doc = Text.of([...reference, ...Array.from({ length: repeats }, (_, index) => block(index)).flat()]);
  const tree = markdownRenderingParser.parse(doc.toString()), tables = getParsedTables(doc);
  let nodes = 0, reads = 0;
  tree.iterate({ enter() { nodes++; } });
  // The parsed tables are cached per document, so the functions meet these same objects.
  for (const table of tables) for (const side of ["from", "to"] as const) {
    const position = table[side];
    Object.defineProperty(table, side, { get() { reads++; return position; } });
  }
  return { doc, tree, tables, nodes, reads: () => { const count = reads; reads = 0; return count; } };
}

for (const repeats of [50, 400]) {
  const { doc, tree, tables, nodes, reads } = countedDocument(repeats);
  assert.equal(tables.length, repeats);
  // Halving the tables until one is left, then comparing its two ends.
  const allowed = nodes * (Math.ceil(Math.log2(repeats + 1)) + 2);
  const index = markdownDocumentIndex(doc, tree, tables), indexReads = reads();
  assert.equal(index.headings.length, repeats);
  assert(indexReads > 0, "the count sees the index look at tables");
  assert(indexReads <= allowed, `the document index read table positions ${indexReads} times for ${nodes} nodes and ${repeats} tables; at most ${allowed} expected`);
  // The index is cached for this tree by now: what is counted here are the lists alone.
  const items = classifyMarkdownLists(doc, tree), listReads = reads();
  assert.equal(items.length, 2 * repeats);
  assert(listReads > 0, "the count sees the lists look at tables");
  assert(listReads <= allowed, `the lists read table positions ${listReads} times for ${nodes} nodes and ${repeats} tables; at most ${allowed} expected`);
  const markers = classifyMarkdownMarkers(doc, tree, tables), markerReads = reads();
  assert.equal(markers.length, 2 * repeats);
  assert(markerReads > 0, "the count sees the markers look at tables");
  assert(markerReads <= allowed, `the markers read table positions ${markerReads} times for ${nodes} nodes and ${repeats} tables; at most ${allowed} expected`);
  // A reference link looks for its definition through the whole tree, once for each tree.
  const link = findMarkdownLinkAt(doc, tree, reference[0].indexOf("ref"), tables), linkReads = reads();
  assert.equal(link?.destination, "https://example.com/ref");
  assert(linkReads > 0, "the count sees the link look at tables");
  assert(linkReads <= allowed, `a reference link read table positions ${linkReads} times for ${nodes} nodes and ${repeats} tables; at most ${allowed} expected`);
}

// The search gives the answer of looking at every range, for every range that can be asked for:
// touching ranges, empty ones, the gaps between them and both ends of the document.
const markerSource = "- a\n- b\n- c", markerTree = markdownRenderingParser.parse(markerSource);
const allMarkers = classifyMarkdownMarkers(markerSource, markerTree);
assert.deepEqual(allMarkers.map(marker => marker.from), [0, 4, 8]);
for (const ranges of [[], [[2, 5]], [[0, 3], [4, 4], [6, 9]], [[1, 3], [3, 5], [8, 12]], [[0, 1], [1, 4], [5, 8]], [[1, 4], [4, 5], [9, 11]], [[2, 3], [6, 7], [8, 9]]].map(list => list.map(([from, to]) => ({ from, to })))) {
  assert.deepEqual(classifyMarkdownMarkers(markerSource, markerTree, ranges),
    allMarkers.filter(marker => !ranges.some(range => markdownRangesOverlap(marker, range))), `markers beside ${JSON.stringify(ranges)}`);
  for (let from = 0; from <= 13; from++) for (let to = from; to <= 13; to++) {
    assert.equal(markdownRangeContained({ from, to }, ranges), ranges.some(range => from >= range.from && to <= range.to),
      `${from}-${to} in ${JSON.stringify(ranges)}`);
  }
}
// Rows that look like list items but are the headers of a first and a second table.
const headers = "- [ ] a | b\n--- | ---\n\n- [ ] c | d\n--- | ---", headerDoc = Text.of(headers.split("\n"));
assert.equal(getParsedTables(headerDoc).length, 2);
assert.deepEqual(classifyMarkdownMarkers(headerDoc, markdownRenderingParser.parse(headers), getParsedTables(headerDoc)), [],
  "no marker is drawn over a table, whichever table it is in");
console.log("Markdown classification work tests passed.");
