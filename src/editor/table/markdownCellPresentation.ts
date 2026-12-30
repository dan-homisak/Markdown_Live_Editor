import { Text } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { MarkdownRange, markdownCellParser } from "../markdown/markdownSyntax";
import { classifyMarkdownPresentation } from "../markdown/markdownPresentation";
import { classifyMarkdownPreview } from "../markdown/markdownLivePreview";
import { sourceRevealed } from "../markdown/sourceReveal";
import { collectMarkdownLinks } from "../../shared/markdownLinkValidation";
import { splitWikiDestination } from "../../shared/wikiLinkResolution";

/** A link in a cell, by its range in the cell's text; a wikilink also names the note it looks for. */
export interface MarkdownCellLink extends MarkdownRange { readonly note?: string }
export interface MarkdownCellRun { from: number; to: number; text: string; className: string; link?: MarkdownCellLink }

/** The table remains the sole owner of its source. Parse only this cell, on
 * mount/blur, using the same grammar and semantic styles as ordinary prose. */
export function markdownCellPresentation(value: string): MarkdownCellRun[] {
  const tree = markdownCellParser.parse(value);
  const styles = classifyMarkdownPresentation(value, tree), parts = replacedParts(value, tree);
  const links = cellLinks(value, tree), cuts = new Set([0, value.length]);
  for (const range of [...styles, ...parts, ...links]) { cuts.add(range.from); cuts.add(range.to); }
  const positions = [...cuts].sort((a, b) => a - b), runs: MarkdownCellRun[] = [];
  for (let i = 0; i < positions.length - 1; i++) {
    const from = positions[i], to = positions[i + 1], part = parts.find(part => part.from <= from && part.to >= to);
    if (part?.kind === "hide") continue;
    // An entity is an indivisible source-to-glyph replacement.
    if (part?.kind === "text" && part.from !== from) continue;
    const link = links.find(link => link.from <= from && link.to >= to);
    runs.push({ from, to: part?.kind === "text" ? part.to : to,
      text: part?.kind === "text" ? part.label ?? "" : value.slice(from, to),
      className: styles.find(style => style.from <= from && style.to >= to)?.className ?? "", ...(link ? { link } : {}) });
  }
  return runs;
}

/** Where a reference leads is defined outside the table, and looked up when the link is used. */
const ANY_REFERENCE = { get: () => "" };

function cellLinks(value: string, tree: Tree): MarkdownCellLink[] {
  return collectMarkdownLinks(value, tree, [], [{ from: 0, to: value.length }], () => ANY_REFERENCE).map(({ from, to, kind, destination }) =>
    ({ from, to, ...(kind === "wiki" ? { note: splitWikiDestination(destination).path } : {}) }));
}

/** Whether a rendered cell would hide one of these changes in its value. */
export function cellHidesChange(value: string, changes: readonly MarkdownRange[]): boolean {
  return replacedParts(value, markdownCellParser.parse(value)).some(part => sourceRevealed(changes, part, part.owner));
}

/** Syntax that a cell hides or draws as something else. */
function replacedParts(value: string, tree: Tree): ReturnType<typeof classifyMarkdownPreview> {
  return classifyMarkdownPreview(Text.of(value.split("\n")), tree, [], [{ from: 0, to: value.length }]).filter(part => {
    if (part.kind !== "hide" && part.kind !== "text") return false;
    for (let node: SyntaxNode | null = tree.resolveInner(part.owner.from, 1); node; node = node.parent) {
      if (["FencedCode", "CodeBlock", "Blockquote", "ListItem", "MarkdownTOC", "FootnoteDefinition"].includes(node.name)) return false;
    }
    return true;
  });
}
