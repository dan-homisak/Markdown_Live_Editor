/**
 * Where the suggestion lists go around the caret: one list below it, or two,
 * with the upper list above the caret and the lower one below. Numbers only,
 * in CSS pixels of the window.
 */

export interface CaretBox { readonly left: number; readonly top: number; readonly bottom: number }
export interface ListSize { readonly width: number; readonly height: number }
export interface ListSpace { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
export interface ListPlace { readonly left: number; readonly top: number; readonly height: number }

/** `split` has one list on each side of the caret; the others put everything on one side. */
export type ListArrangement = "split" | "above" | "below";

export interface ListLayout {
  readonly arrangement: ListArrangement;
  readonly upper: ListPlace | null;
  readonly lower: ListPlace | null;
}

/** Between two lists on the same side of the caret. */
const BETWEEN = 2;
/** A list keeps its side of the caret while this many of its rows fit there. */
const LEAST_ROWS = 4;

/**
 * Places the lists. In every arrangement the upper list is on top of the lower
 * one, so the arrow keys walk through them the same way. A list that does not
 * fit is made shorter and scrolls. `previous` keeps the arrangement the lists
 * already have while it still fits, so that they do not jump as rows go.
 */
export function placeLists(caret: CaretBox, space: ListSpace, upper: ListSize | null, lower: ListSize | null,
    rowHeight: number, previous: ListArrangement | null = null): ListLayout {
  const above = Math.max(0, caret.top - space.top), below = Math.max(0, space.bottom - caret.bottom);
  const left = (size: ListSize): number => Math.max(space.left, Math.min(caret.left, space.right - size.width));
  const put = (size: ListSize, top: number, height: number): ListPlace => ({ left: left(size), top, height });
  if (upper && lower) {
    const least = Math.min(lower.height, rowHeight * LEAST_ROWS), total = upper.height + BETWEEN + lower.height;
    const stacked = upper.height + BETWEEN + least;
    const fits: Record<ListArrangement, boolean> = {
      split: above >= upper.height && below >= least, above: above >= stacked, below: below >= stacked,
    };
    const arrangement = previous && fits[previous] ? previous
      : fits.split ? "split" : fits.above && (above >= total || above >= below) ? "above" : fits.below ? "below"
      : fits.above ? "above" : above > below ? "above" : "below";
    if (arrangement === "split") {
      return { arrangement, upper: put(upper, caret.top - upper.height, upper.height),
        lower: put(lower, caret.bottom, Math.min(lower.height, below)) };
    }
    // One side holds both: the lower list gives way first, then the upper one.
    const room = arrangement === "above" ? above : below;
    const upperHeight = Math.min(upper.height, Math.max(0, room - BETWEEN - Math.min(least, rowHeight)));
    const lowerHeight = Math.min(lower.height, Math.max(0, room - BETWEEN - upperHeight));
    const top = arrangement === "above" ? caret.top - lowerHeight - BETWEEN - upperHeight : caret.bottom;
    return { arrangement, upper: put(upper, top, upperHeight), lower: put(lower, top + upperHeight + BETWEEN, lowerHeight) };
  }
  const size = upper ?? lower;
  if (!size) return { arrangement: "split", upper: null, lower: null };
  // One list alone takes its own side, and the other one when that has more room.
  const own: ListArrangement = upper ? "above" : "below", other: ListArrangement = upper ? "below" : "above";
  const room = { above, below, split: 0 };
  const side = previous && previous !== "split" && room[previous] >= size.height ? previous
    : room[own] >= size.height || room[own] >= room[other] ? own : other;
  const height = Math.min(size.height, room[side]);
  const place = put(size, side === "above" ? caret.top - height : caret.bottom, height);
  return { arrangement: side, upper: upper ? place : null, lower: upper ? null : place };
}
