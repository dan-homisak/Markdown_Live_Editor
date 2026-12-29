import { comparisonPlacement, ComparisonSide } from "../shared/comparison";

/** A stock diff tab, as far as it matters here. */
export interface DiffTab<Side extends ComparisonSide = ComparisonSide> {
  original: Side;
  modified: Side;
  isActive: boolean;
}

/**
 * Decides which stock comparisons open rendered by themselves. One that was switched to raw stays
 * raw for as long as its tab is open, and so does one that was open before the extension started.
 */
export class AutomaticComparisons {
  private readonly raw = new Set<string>();

  public constructor(open: readonly DiffTab[]) {
    for (const tab of open) this.keepRaw(tab);
  }

  /** Also while a tab is being replaced, so that what happens to it meanwhile starts nothing. */
  public keepRaw({ original, modified }: Pick<DiffTab, "original" | "modified">): void {
    this.raw.add(keyOf(original, modified));
  }

  /** `open` are the stock diffs that are left. A tab moved to another group closes in one and opens in the other. */
  public closed(tabs: readonly DiffTab[], open: readonly DiffTab[]): void {
    const left = new Set(open.map(({ original, modified }) => keyOf(original, modified)));
    for (const { original, modified } of tabs) {
      const key = keyOf(original, modified);
      if (!left.has(key)) this.raw.delete(key);
    }
  }

  /** For a tab that was left before it could be replaced. */
  public release({ original, modified }: Pick<DiffTab, "original" | "modified">): void {
    this.raw.delete(keyOf(original, modified));
  }

  /** A tab in the background waits until someone looks at it. */
  public opensRendered({ original, modified, isActive }: DiffTab): boolean {
    return isActive && comparisonPlacement(original, modified) === "replace" && !this.raw.has(keyOf(original, modified));
  }
}

function keyOf(original: ComparisonSide, modified: ComparisonSide): string {
  return JSON.stringify([original.toString(), modified.toString()]);
}
