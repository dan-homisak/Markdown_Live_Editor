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

/** Merges marks into rows of pixels, so that their number depends on the ruler and not on the document. */
export function overviewMarks(spans: readonly { top: number; bottom: number }[], scale: number, height: number): OverviewMark[] {
  const marks: OverviewMark[] = [];
  for (const span of spans) {
    const top = Math.min(Math.max(0, height - 1), Math.floor(span.top * scale));
    const bottom = Math.min(height, Math.max(top + MINIMUM_MARK, Math.ceil(span.bottom * scale)));
    const last = marks.at(-1);
    if (last && top <= last.top + last.height) last.height = Math.max(last.height, bottom - last.top);
    else marks.push({ top, height: bottom - top });
  }
  return marks;
}
const MINIMUM_MARK = 6;
