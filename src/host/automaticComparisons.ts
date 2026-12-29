import { comparisonPlacement, ComparisonSide } from "../shared/comparison";

/** A stock diff tab, as far as it matters here. */
export interface DiffTab<Side extends ComparisonSide = ComparisonSide> {
  original: Side;
  modified: Side;
  isActive: boolean;
}
type Sides = Pick<DiffTab, "original" | "modified">;

/**
 * Decides which stock comparisons open rendered by themselves. One that was switched to raw stays
 * raw for as long as its tab is open, and so does one that nobody opened while this was on.
 */
export class AutomaticComparisons {
  private readonly raw = new Set<string>();
  private readonly replacing = new Set<string>();

  public constructor(open: readonly Sides[]) {
    for (const tab of open) this.keepRaw(tab);
  }

  public keepRaw(tab: Sides): void {
    this.raw.add(keyOf(tab));
  }

  /** `open` are the stock diffs that are left. A tab moved to another group closes in one and opens in the other. */
  public closed(tabs: readonly Sides[], open: readonly Sides[]): void {
    const left = new Set(open.map(keyOf));
    for (const tab of tabs) if (!left.has(keyOf(tab))) this.raw.delete(keyOf(tab));
  }

  /** A tab in the background waits until someone looks at it. */
  public opensRendered(tab: DiffTab): boolean {
    return tab.isActive && comparisonPlacement(tab.original, tab.modified) === "replace" && !this.raw.has(keyOf(tab)) && !this.isReplacing(tab);
  }

  /** While a tab is being replaced, what happens to it starts nothing. */
  public async replace(tab: Sides, run: () => Promise<void>): Promise<void> {
    this.replacing.add(keyOf(tab));
    try {
      await run();
    } finally {
      this.replacing.delete(keyOf(tab));
    }
  }

  public isReplacing(tab: Sides): boolean {
    return this.replacing.has(keyOf(tab));
  }
}

function keyOf({ original, modified }: Sides): string {
  return JSON.stringify([original.toString(), modified.toString()]);
}
