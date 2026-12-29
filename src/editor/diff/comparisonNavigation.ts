/** The next or previous changed line from `line`, starting over at the ends as the stock editor does. */
export function changeFrom(starts: readonly number[], line: number, lines: number, direction: "next" | "previous"): number | null {
  if (starts.length === 0) return null;
  if (direction === "next") {
    // On the last line there is nothing below, so a change that starts right there counts as seen.
    const next = line === lines ? 0 : starts.findIndex(start => start > line);
    return Math.max(0, next);
  }
  for (let index = starts.length - 1; index >= 0; index--) if (starts[index] < line) return index;
  return starts.length - 1;
}

export interface OverviewMark { top: number; height: number }

/**
 * Merges marks into rows of pixels, so that their number depends on the ruler and not on the document. Placed as the stock
 * editor places them on its canvas: in device pixels rounded down, at least four CSS pixels high around the middle, and within the ruler.
 */
export function overviewMarks(spans: readonly { top: number; bottom: number }[], total: number, height: number, ratio = 1): OverviewMark[] {
  const canvas = Math.floor(height * ratio), scale = canvas / Math.max(1, Math.floor(total)), least = Math.floor(MINIMUM_MARK * ratio / 2);
  const marks: OverviewMark[] = [];
  for (const span of spans) {
    const start = Math.floor(span.top * scale), end = Math.floor(span.bottom * scale), middle = Math.floor((start + end) / 2);
    const half = Math.max(least, end - middle), center = Math.min(canvas - half, Math.max(half, middle));
    const top = center - half, bottom = center + half;
    const last = marks.at(-1);
    if (last && top <= last.top + last.height) last.height = Math.max(last.height, bottom - last.top);
    else marks.push({ top, height: bottom - top });
  }
  return marks.map(({ top, height }) => ({ top: top / ratio, height: height / ratio }));
}
const MINIMUM_MARK = 4;

/** Where the carets are, on the scrollbar: two CSS pixels each. Carets close to each other share a mark. */
export function caretMarks(tops: readonly number[], total: number, height: number, ratio = 1): OverviewMark[] {
  const canvas = Math.floor(height * ratio), size = Math.floor(2 * ratio), half = Math.floor(size / 2), marks: OverviewMark[] = [];
  for (const top of tops) {
    const start = Math.min(canvas - half, Math.max(half, Math.floor(top * canvas / Math.max(1, total)))) - half, last = marks.at(-1);
    if (last && start <= last.top + last.height + 1) last.height = Math.max(last.height, start + size - last.top);
    else marks.push({ top: start, height: size });
  }
  return marks.map(({ top, height }) => ({ top: top / ratio, height: height / ratio }));
}
