import type { EditorView } from "@codemirror/view";
import type { Match } from "../../shared/tableMatch";
import { screenPixelsToCssPixels } from "../table/tableHeightEstimate";
import { getRenderedTableModel, tableBodyRows } from "../table/tableWidgetState";
import type { ComparisonSide, RowRoom } from "./comparisonField";

/** Smaller differences than this come from rounding to device pixels. */
const TOLERANCE = 0.1;

/** A row as drawn, and the height that was asked of it. */
export interface RowHeight { height: number; least: number }
/** What a row gets so that both sides are level: a least height, and gaps where the other side has more rows. */
export interface RowSpace { row: number; least: number; above: number; below: number }

/**
 * Which rows stand at the same height, the header being row 0. Rows without a partner stand beside
 * each other as far as both sides have some, as replaced lines do in the text.
 */
export function rowPlan(rows: readonly Match[]): Match[] {
  const plan: Match[] = [[0, 0]];
  let gone: number[] = [], added: number[] = [];
  const flush = (): void => {
    for (let index = 0; index < Math.max(gone.length, added.length); index++) plan.push([gone[index] ?? null, added[index] ?? null]);
    gone = []; added = [];
  };
  for (const [old, now] of rows) {
    if (old !== null && now !== null) {
      flush();
      plan.push([old + 1, now + 1]);
    } else if (old !== null) gone.push(old + 1);
    else if (now !== null) added.push(now + 1);
  }
  flush();
  return plan;
}

/**
 * One step towards rows that are equally high. How high a row would be on its own is not known while
 * a height is asked of it, so at most one row of a pair is asked for one: the lower one. When the
 * other changes, a second or third step finds the new heights.
 */
export function levelRows(plan: readonly Match[], old: readonly RowHeight[], now: readonly RowHeight[]): { original: RowSpace[]; modified: RowSpace[] } {
  const original = old.map((_, row): RowSpace => ({ row, least: 0, above: 0, below: 0 }));
  const modified = now.map((_, row): RowSpace => ({ row, least: 0, above: 0, below: 0 }));
  const owed = { original: 0, modified: 0 };
  for (const [a, b] of plan) {
    if (a !== null) { original[a].above = owed.original; owed.original = 0; }
    else if (b !== null) owed.original += now[b].height;
    if (b !== null) { modified[b].above = owed.modified; owed.modified = 0; }
    else if (a !== null) owed.modified += old[a].height;
    if (a !== null && b !== null) [original[a].least, modified[b].least] = levelPair(old[a], now[b]);
  }
  if (original.length > 0) original[original.length - 1].below = owed.original;
  if (modified.length > 0) modified[modified.length - 1].below = owed.modified;
  const used = (space: RowSpace): boolean => space.least > 0 || space.above > 0 || space.below > 0;
  return { original: original.filter(used), modified: modified.filter(used) };
}

function levelPair(old: RowHeight, now: RowHeight): [number, number] {
  if (old.least > 0 && now.least > 0) return [0, 0];
  if (Math.abs(old.height - now.height) < TOLERANCE) return [old.least, now.least];
  if (old.height > now.height) {
    const [least, asked] = levelPair(now, old);
    return [asked, least];
  }
  // The modified row is higher: on its own, or because the original once was.
  if (now.least === 0) return [now.height, 0];
  return Math.abs(now.least - old.height) < TOLERANCE ? [now.height, 0] : [0, old.height];
}

/** A table that both sides show, with the rows that belong together. */
export interface DrawnPair { original: HTMLElement; modified: HTMLElement; rows: readonly Match[] }
interface Leveled { original: HTMLElement; modified: HTMLElement; rows: readonly Match[]; models: readonly unknown[]; size: string }

/** More steps than heights ever take to settle. */
const MOST_STEPS = 5;

/** Makes the rows of tables that both sides show equally high. */
export class TableLeveler {
  /** By either table of a pair. */
  private readonly known = new WeakMap<HTMLElement, Leveled>();

  /** The rows of this table have to be read again. */
  public forget(table: HTMLElement): void {
    const pair = this.known.get(table);
    if (!pair) return;
    this.known.delete(pair.original);
    this.known.delete(pair.modified);
  }

  /** `write` draws the rooms of one side at once. Answers whether any height changed. */
  public level(pairs: readonly DrawnPair[], sides: Record<ComparisonSide, { view: EditorView; rooms: () => readonly RowRoom[] }>,
    write: (side: ComparisonSide, rooms: readonly RowRoom[]) => void): boolean {
    const open = pairs.filter(pair => !this.isLevel(pair));
    if (open.length === 0) return false;
    let written = false;
    for (let step = 0; step < MOST_STEPS; step++) {
      const next = open.map(pair => levelRows(rowPlan(pair.rows), heights(pair.original, sides.original.view), heights(pair.modified, sides.modified.view)));
      let changed = false;
      for (const side of ["original", "modified"] as const) {
        const tables = open.map(pair => getRenderedTableModel(pair[side])!);
        const rooms = [
          // Tables that are not on screen keep the room they had.
          ...sides[side].rooms().filter(({ at }) => !tables.some(table => at >= table.from && at <= table.to)),
          ...open.flatMap((_, index) => next[index][side].map(({ row, ...space }) => ({ at: (row === 0 ? tables[index].header : tables[index].body[row - 1]).from, ...space }))),
        ].sort((a, b) => a.at - b.at);
        if (sameRooms(rooms, sides[side].rooms())) continue;
        write(side, rooms);
        changed = true;
      }
      if (!changed) break;
      written = true;
    }
    for (const pair of open) {
      const state = this.state(pair);
      this.known.set(pair.original, state);
      this.known.set(pair.modified, state);
    }
    return written;
  }

  /** Reading every row on every scroll would cost too much. Without another size or text nothing can have moved. */
  private isLevel(pair: DrawnPair): boolean {
    const known = this.known.get(pair.modified);
    if (!known || known.original !== pair.original || known.modified !== pair.modified || known.rows !== pair.rows) return false;
    const { models, size } = this.state(pair);
    return size === known.size && models.every((model, index) => model === known.models[index]);
  }

  private state(pair: DrawnPair): Leveled {
    const boxes = [pair.original, pair.modified].map(wrapper => wrapper.querySelector(".mlrt-table")!.getBoundingClientRect());
    return { original: pair.original, modified: pair.modified, rows: pair.rows, models: [getRenderedTableModel(pair.original), getRenderedTableModel(pair.modified)],
      size: boxes.map(({ width, height }) => `${width.toFixed(2)} ${height.toFixed(2)}`).join() };
  }
}

function heights(wrapper: HTMLElement, view: EditorView): RowHeight[] {
  return [wrapper.querySelector<HTMLElement>("thead tr")!, ...tableBodyRows(wrapper)].map(row => ({
    height: screenPixelsToCssPixels(row.getBoundingClientRect().height, view.scaleY), least: parseFloat(row.style.height) || 0 }));
}

function sameRooms(a: readonly RowRoom[], b: readonly RowRoom[]): boolean {
  const near = (one: number, other: number): boolean => Math.abs(one - other) < TOLERANCE;
  return a.length === b.length && a.every((room, index) => room.at === b[index].at && near(room.least, b[index].least) &&
    near(room.above, b[index].above) && near(room.below, b[index].below));
}
