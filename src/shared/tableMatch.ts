/** The text a table shows, without its position. Short rows count as if filled with empty cells. */
export interface TableText { header: readonly string[]; body: readonly (readonly string[])[] }
/** Positions that belong together, in the order of the table. `null`: that side has none. */
export type Match = readonly [original: number | null, modified: number | null];
/** Rows count the body only; the two headers always belong together. */
export interface TableMatch { columns: Match[]; rows: Match[] }

/** Below this likeness two rows or columns are different ones and not an edited one. */
const LEAST_LIKENESS = 0.3;
/** Comparing everything with everything stays below this many comparisons; beyond it rows meet only by what is equal in them. */
const MOST_COMPARISONS = 250_000;
/** As many rows as it takes to tell columns apart. */
const COLUMN_SAMPLE = 500;

/**
 * Pairs the columns and then the rows of two versions of a table. Rows are compared by the columns
 * both versions have, so that a new column does not make every row look new.
 */
export function matchTables(original: TableText, modified: TableText): TableMatch {
  const old = columnProfiles(original), now = columnProfiles(modified);
  const columns = align(old.length, now.length, (a, b) => columnLikeness(old[a], now[b]));
  const shared = columns.filter((match): match is [number, number] => match[0] !== null && match[1] !== null);
  if (shared.length === 0) return { columns, rows: apart(0, original.body.length, 0, modified.body.length) };
  return { columns, rows: matchRows(
    original.body.map(row => shared.map(([column]) => row[column] ?? "")),
    modified.body.map(row => shared.map(([, column]) => row[column] ?? ""))) };
}

export interface TableProfile { columns: readonly ColumnProfile[] }

/** What `tableLikeness` compares, so that a table is read once however many others it is compared with. */
export function tableProfile(table: TableText): TableProfile {
  return { columns: columnProfiles({ header: table.header, body: table.body.slice(0, 50) }) };
}

/** From 0 to 1, by the columns two tables share. */
export function tableLikeness(old: TableProfile, now: TableProfile): number {
  let sum = 0;
  for (const [a, b] of align(old.columns.length, now.columns.length, (a, b) => columnLikeness(old.columns[a], now.columns[b]))) {
    if (a !== null && b !== null) sum += columnLikeness(old.columns[a], now.columns[b]);
  }
  return 2 * sum / Math.max(1, old.columns.length + now.columns.length);
}

interface ColumnProfile { header: string; values: Map<string, number>; count: number }

function columnProfiles(table: TableText): ColumnProfile[] {
  return table.header.map((header, column) => {
    const values = new Map<string, number>();
    let count = 0;
    for (const row of table.body.slice(0, COLUMN_SAMPLE)) {
      const value = row[column] ?? "";
      if (!value) continue;
      values.set(value, (values.get(value) ?? 0) + 1);
      count++;
    }
    return { header, values, count };
  });
}

/** Half for the name and half for the content, so a renamed column and a rewritten one are both found. */
function columnLikeness(old: ColumnProfile, now: ColumnProfile): number {
  const name = old.header === now.header ? 1 : 0;
  if (old.count === 0 || now.count === 0) return name;
  let common = 0;
  for (const [value, count] of old.values) common += Math.min(count, now.values.get(value) ?? 0);
  return (name + common / Math.min(old.count, now.count)) / 2;
}

function matchRows(original: readonly string[][], modified: readonly string[][]): Match[] {
  const oldKeys = original.map(row => row.join("\u0000")), nowKeys = modified.map(row => row.join("\u0000"));
  const matches: Match[] = [];
  let from = 0;
  while (from < oldKeys.length && from < nowKeys.length && oldKeys[from] === nowKeys[from]) { matches.push([from, from]); from++; }
  let oldEnd = oldKeys.length, nowEnd = nowKeys.length;
  while (oldEnd > from && nowEnd > from && oldKeys[oldEnd - 1] === nowKeys[nowEnd - 1]) { oldEnd--; nowEnd--; }

  stretch(from, oldEnd, from, nowEnd, 0);
  for (let index = 0; oldEnd + index < oldKeys.length; index++) matches.push([oldEnd + index, nowEnd + index]);
  return matches;

  /** `level` 0 divides a long stretch by equal rows, the next ones by a single column, such as a number of each row. */
  function stretch(old: number, oldTo: number, now: number, nowTo: number, level: number): void {
    if ((oldTo - old) * (nowTo - now) <= MOST_COMPARISONS) {
      for (const [a, b] of align(oldTo - old, nowTo - now, (a, b) => rowLikeness(original[old + a], modified[now + b]))) {
        matches.push([a === null ? null : old + a, b === null ? null : now + b]);
      }
      return;
    }
    if (level > (original[0]?.length ?? 0)) {
      matches.push(...apart(old, oldTo, now, nowTo));
      return;
    }
    const keys = level === 0 ? [oldKeys, nowKeys] : [original.map(row => row[level - 1]), modified.map(row => row[level - 1])];
    for (const [a, b] of anchors(keys[0], keys[1], old, oldTo, now, nowTo)) {
      if (level > 0 && rowLikeness(original[a], modified[b]) < LEAST_LIKENESS) continue;
      stretch(old, a, now, b, level + 1);
      matches.push([a, b]);
      old = a + 1; now = b + 1;
    }
    stretch(old, oldTo, now, nowTo, level + 1);
  }
}

/** Rows that occur once on each side, as many as keep their order. */
function anchors(old: readonly string[], now: readonly string[], oldFrom: number, oldEnd: number, nowFrom: number, nowEnd: number): [number, number][] {
  const once = (keys: readonly string[], from: number, end: number): Map<string, number> => {
    const places = new Map<string, number>();
    for (let index = from; index < end; index++) places.set(keys[index], places.has(keys[index]) ? -1 : index);
    return places;
  };
  const places = once(old, oldFrom, oldEnd), pairs: [number, number][] = [];
  for (const [key, index] of once(now, nowFrom, nowEnd)) {
    const other = places.get(key);
    if (index >= 0 && other !== undefined && other >= 0) pairs.push([other, index]);
  }
  // The longest run of pairs that grows on the original's side as well.
  const tails: number[] = [], before: number[] = [];
  pairs.forEach(([place], index) => {
    let low = 0, high = tails.length;
    while (low < high) { const middle = (low + high) >> 1; if (pairs[tails[middle]][0] < place) low = middle + 1; else high = middle; }
    before[index] = low > 0 ? tails[low - 1] : -1;
    tails[low] = index;
  });
  const run: [number, number][] = [];
  for (let index = tails.at(-1) ?? -1; index >= 0; index = before[index]) run.push(pairs[index]);
  return run.reverse();
}

function rowLikeness(old: readonly string[], now: readonly string[]): number {
  let sum = 0, counted = 0;
  for (let index = 0; index < old.length; index++) {
    if (!old[index] && !now[index]) continue;
    counted++;
    sum += old[index] === now[index] ? 1 : textLikeness(old[index], now[index]) * 0.7;
  }
  return counted === 0 ? 1 : sum / counted;
}

/** How many pairs of neighboring characters two texts share, from 0 to 1. Long texts are judged by their start. */
function textLikeness(old: string, now: string): number {
  const pairs = new Map<string, number>();
  const a = old.slice(0, 200).toLowerCase(), b = now.slice(0, 200).toLowerCase();
  if (a.length < 2 || b.length < 2) return 0;
  for (let index = 1; index < a.length; index++) { const pair = a.slice(index - 1, index + 1); pairs.set(pair, (pairs.get(pair) ?? 0) + 1); }
  let common = 0;
  for (let index = 1; index < b.length; index++) {
    const pair = b.slice(index - 1, index + 1), left = pairs.get(pair) ?? 0;
    if (left > 0) { common++; pairs.set(pair, left - 1); }
  }
  return 2 * common / (a.length + b.length - 2);
}

/** The pairing in order with the greatest likeness in all. What one side lacks comes before what the other lacks. */
export function align(oldCount: number, nowCount: number, likeness: (old: number, now: number) => number): Match[] {
  const width = nowCount + 1, best = new Float64Array((oldCount + 1) * width), step = new Uint8Array((oldCount + 1) * width);
  for (let old = oldCount - 1; old >= 0; old--) {
    for (let now = nowCount - 1; now >= 0; now--) {
      const at = old * width + now, like = likeness(old, now);
      const paired = like >= LEAST_LIKENESS ? like + best[at + width + 1] : -1;
      const without = Math.max(best[at + width], best[at + 1]);
      if (paired >= without) { best[at] = paired; step[at] = 1; }
      else { best[at] = without; step[at] = best[at + width] >= best[at + 1] ? 2 : 3; }
    }
  }
  const matches: Match[] = [];
  let old = 0, now = 0;
  while (old < oldCount || now < nowCount) {
    const kind = old === oldCount ? 3 : now === nowCount ? 2 : step[old * width + now];
    if (kind === 1) matches.push([old++, now++]);
    else if (kind === 2) matches.push([old++, null]);
    else matches.push([null, now++]);
  }
  return matches;
}

function apart(old: number, oldEnd: number, now: number, nowEnd: number): Match[] {
  const matches: Match[] = [];
  for (; old < oldEnd; old++) matches.push([old, null]);
  for (; now < nowEnd; now++) matches.push([null, now]);
  return matches;
}
