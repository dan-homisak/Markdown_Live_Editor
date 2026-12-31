import { snapToDevicePixel } from "../selectionGeometry";

export interface RowRect { left: number; right: number; top: number; bottom: number }

/** The height of a row of text, and how far it reaches above and below its letters (rowMetrics.ts). */
export interface RowSize { height: number; above: number; below: number }

/**
 * The rows that marked text covers, on whole device pixels, for a display scale at which a row is no whole number of them.
 *
 * A row that is 22.5 pixels high starts on a half pixel every second time. Painted one by one, such rows overlap or leave a gap, which
 * shows as a faint line through a color that is not opaque. Here a row ends on the very pixel on which the next one begins. The rectangles are
 * the ones a range gives, which has several in a row, and some twice, where the text has elements.
 *
 * Answers null where one paint of the text will do: rows of whole pixels, text on a single row, or no letters of the ordinary height
 * to tell the rows by.
 */
export function cellRowFills(rects: readonly RowRect[], { height, above, below }: RowSize, ratio: number): RowRect[] | null {
  const isWhole = (value: number): boolean => Math.abs(value - Math.round(value)) < 0.01;
  if (!(height > 0) || !(ratio > 0) || isWhole(height * ratio)) return null;
  const seen = rects.filter(({ left, right, top, bottom }) => right > left && bottom > top);
  const plain = seen.find(({ top, bottom }) => Math.abs(bottom - top + above + below - height) < 0.1);
  if (!plain) return null;
  const first = plain.top - above, rows = new Map<number, RowRect[]>();
  for (const rect of seen) {
    const row = Math.floor(((rect.top + rect.bottom) / 2 - first) / height);
    rows.set(row, [...rows.get(row) ?? [], rect]);
  }
  if (rows.size < 2) return null;
  const snap = (value: number): number => snapToDevicePixel(value, ratio);
  return [...rows].sort(([a], [b]) => a - b).flatMap(([row, parts]) => {
    const top = snap(first + row * height), bottom = snap(first + (row + 1) * height), joined: RowRect[] = [];
    for (const { left, right } of parts.map(part => ({ left: snap(part.left), right: snap(part.right) })).sort((a, b) => a.left - b.left)) {
      const last = joined.at(-1);
      if (last && left <= last.right) last.right = Math.max(last.right, right);
      else joined.push({ left, right, top, bottom });
    }
    return joined.filter(({ left, right }) => right > left);
  });
}
