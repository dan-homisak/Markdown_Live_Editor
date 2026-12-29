import { Facet } from "@codemirror/state";
import { MarkdownRange } from "./markdownSyntax";

const none: readonly MarkdownRange[] = [];

/**
 * Ranges whose source has to be readable although no caret is there: the changes of a comparison,
 * in order and without overlaps. Syntax a change touches is shown as written, because a color on
 * hidden characters says nothing.
 */
export const revealedSource = Facet.define<readonly MarkdownRange[], readonly MarkdownRange[]>({
  combine: values => values.find(ranges => ranges.length > 0) ?? none,
});

/** Everything a comparison shows as changed, whole lines and places where lines are missing included. */
export const changedSource = Facet.define<readonly MarkdownRange[], readonly MarkdownRange[]>({
  combine: values => values.find(ranges => ranges.length > 0) ?? none,
});

/** Whether a block that is drawn in place of its line holds a change. No line is left there to carry the color. */
export function replacedLineChanged(ranges: readonly MarkdownRange[], part: MarkdownRange): boolean {
  return ranges.some(range => range.from < range.to && range.from < part.to && range.to > part.from);
}

/** Whether a fold that hides the lines after `header` up to `to` would hide a change. */
export function foldHidesChange(ranges: readonly MarkdownRange[], header: number, to: number): boolean {
  // Where lines are missing below the last one, the place is the start of the next line.
  return ranges.some(range => range.to > header && range.from <= (range.from === range.to ? to + 1 : to));
}

/**
 * Whether one of `ranges` touches the hidden `part` of `owner`. An empty range, which marks where
 * the other side has more, counts strictly inside. A range that covers the whole owner does not:
 * then the visible text is colored too, and nothing about the change is lost.
 */
export function sourceRevealed(ranges: readonly MarkdownRange[], part: MarkdownRange, owner: MarkdownRange = part): boolean {
  let low = 0, high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ranges[middle].to <= part.from) low = middle + 1;
    else high = middle;
  }
  for (let index = low; index < ranges.length && ranges[index].from < part.to; index++) {
    const range = ranges[index];
    if (!(range.from <= owner.from && range.to >= owner.to)) return true;
  }
  return false;
}
