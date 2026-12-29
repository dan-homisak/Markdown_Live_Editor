import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { RegionOptions } from "../../shared/comparison";
import type { DiffBlock, LineRange } from "../../shared/diffModel";
import { getParsedTables } from "../../shared/tableModel";
import { markdownDocumentIndex } from "../markdown/markdownDocumentIndex";
import type { ComparisonSide, HiddenLines, SideRegions } from "./comparisonField";
import { carryOver, cutAtTables, hiddenHeadings, hiddenLines, Region, unchangedRegions } from "./regions";

/** How long the headings may wait for a document that is still being parsed. */
const PARSE_MS = 20;

type Views = Record<ComparisonSide, EditorView>;

const tableLines = (view: EditorView): LineRange[] => getParsedTables(view.state.doc).map(({ startLine, endLine }) => ({ start: startLine + 1, end: endLine + 2 }));

/** The regions for a new diff. `hidden` is what the modified side leaves out now, or null when nothing was to be hidden until now. */
export function findRegions(views: Views, blocks: readonly DiffBlock[], options: RegionOptions, hidden: readonly HiddenLines[] | null): Region[] {
  if (!options.enabled) return [];
  const { original, modified } = views, { doc } = modified.state;
  const found = unchangedRegions(blocks, [original.state.doc.lines + 1, doc.lines + 1], options);
  const kept = hidden ? carryOver(found, hidden.map(({ from, to }) => ({ start: doc.lineAt(from).number, end: doc.lineAt(to).number + 1 }))) : found;
  return cutRegions(views, kept, options);
}

/** Cuts regions of which so much shows now that they end in the middle of a table. */
export function cutRegions({ original, modified }: Views, regions: readonly Region[], { minimumLines }: RegionOptions): Region[] {
  return cutAtTables(regions, tableLines(original), tableLines(modified), minimumLines);
}

/** What each side draws for these regions. `complete` is false while the headings below what is parsed are missing. */
export function drawnRegions(views: Views, regions: readonly Region[]): Record<ComparisonSide, SideRegions> & { complete: boolean } {
  const { state } = views.modified, { doc } = state, any = regions.some(region => hiddenLines(region));
  const tree = any ? ensureSyntaxTree(state, doc.length, PARSE_MS) ?? syntaxTree(state) : null;
  const headings = tree ? markdownDocumentIndex(doc, tree, getParsedTables(doc)).headings.map(({ from, level, label }) => ({ line: doc.lineAt(from).number, level, text: label })) : [];
  const bars = regions.map((region, index) => {
    const lines = hiddenLines(region)?.modified;
    return lines ? { region: index, lines: lines.to - lines.from, above: region.above, below: region.below, headings: hiddenHeadings(headings, doc.lines, lines) } : null;
  });
  const side = (name: ComparisonSide): SideRegions => {
    const { doc: text } = views[name].state, range = (from: number, to: number) => ({ from: text.line(from).from, to: text.line(to - 1).to });
    return {
      regions: regions.map(region => range(region[name], region[name] + region.length)),
      hidden: regions.flatMap((region, index) => {
        const lines = hiddenLines(region)?.[name], bar = bars[index];
        return lines && bar ? [{ ...range(lines.from, lines.to), inTable: region.inTable, bar }] : [];
      }),
    };
  };
  return { original: side("original"), modified: side("modified"), complete: !tree || tree.length >= doc.length };
}
