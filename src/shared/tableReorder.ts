/** Where a row or a column is along the axis it moves on, measured in the table. */
export interface ReorderSlot { start: number; size: number }
export interface ReorderBlock { first: number; last: number }

/**
 * The order of `count` rows or columns after the block `first`..`last` moved so that it starts at
 * `target`: the old index at each new place. Null when the block or its new place is outside.
 */
export function blockMoveOrder(count: number, first: number, last: number, target: number): number[] | null {
  if (![count, first, last, target].every(Number.isInteger) || first < 0 || last < first || last >= count ||
    target < 0 || target + last - first >= count) {
    return null;
  }
  const order = Array.from({ length: count }, (_, index) => index);
  order.splice(target, 0, ...order.splice(first, last - first + 1));
  return order;
}

const end = (slot: ReorderSlot): number => slot.start + slot.size;
const center = (slot: ReorderSlot): number => slot.start + slot.size / 2;
export const blockSize = (slots: readonly ReorderSlot[], { first, last }: ReorderBlock): number => end(slots[last]) - slots[first].start;

/**
 * Where a dragged block would land: the index of its first row or column. A neighbor makes room as
 * soon as the edge of the block passes its middle. It depends on the block's place alone and not on
 * what has moved out of the way, so a pointer at rest never makes two rows change places back and forth.
 */
export function reorderTarget(slots: readonly ReorderSlot[], block: ReorderBlock, start: number, lowest = 0): number {
  const stop = start + blockSize(slots, block);
  let target = block.first;
  for (let index = block.last + 1; index < slots.length && stop > center(slots[index]); index++) target++;
  for (let index = block.first - 1; index >= lowest && start < center(slots[index]); index--) target--;
  return target;
}

/** How far each row or column moves aside for a block that would land at `target`. The block's own entries are 0. */
export function reorderShifts(slots: readonly ReorderSlot[], block: ReorderBlock, target: number): number[] {
  const size = blockSize(slots, block), length = block.last - block.first + 1;
  return slots.map((_, index) => index > block.last && index < target + length ? -size
    : index < block.first && index >= target ? size : 0);
}

/** Where the block starts once it has landed at `target`. */
export function reorderLanding(slots: readonly ReorderSlot[], block: ReorderBlock, target: number): number {
  return target <= block.first ? slots[target].start
    : end(slots[target + block.last - block.first]) - blockSize(slots, block);
}

/** A block that is pulled past the edge of its table follows only a little. */
export function resistPastEdges(start: number, lowest: number, highest: number): number {
  const give = (distance: number): number => 14 * (1 - Math.exp(-distance / 60));
  return start < lowest ? lowest - give(lowest - start) : start > highest ? highest + give(start - highest) : start;
}

/** Speed in pixels per frame at which a view scrolls while something is dragged near or past its edge. */
export function edgeScrollSpeed(pointer: number, low: number, high: number, zone = 44, fastest = 16): number {
  const into = pointer < low + zone ? pointer - (low + zone) : pointer > high - zone ? pointer - (high - zone) : 0;
  const strength = Math.min(1, Math.abs(into) / zone);
  return Math.sign(into) * fastest * strength * strength;
}
