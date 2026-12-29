/** The text a table shows, without its position. Short rows count as if filled with empty cells. */
export interface TableText { header: readonly string[]; body: readonly (readonly string[])[] }
/** Positions that belong together, in the order of the table. `null`: that side has none. */
export type Match = readonly [original: number | null, modified: number | null];
/** Rows count the body only; the two headers always belong together. */
export interface TableMatch { columns: Match[]; rows: Match[] }

/** Below this likeness two rows or columns are different ones and not an edited one. */
const LEAST_LIKENESS = 0.3;
/** Comparing every row with every row stays below this many cells; beyond it rows meet only by what is equal in them. */
const MOST_CELL_COMPARISONS = 1_000_000;
/** The same for columns; beyond it they meet by their names first. */
const MOST_COLUMN_COMPARISONS = 2_500;
/** As many rows as it takes to tell columns apart. */
const COLUMN_SAMPLE = 500;

/** Says whether the time for a comparison is over. */
export type OutOfTime = () => boolean;
const NO_LIMIT: OutOfTime = () => false;

/** Ends a matching from wherever it is. Never leaves this file. */
class TimeIsOver extends Error {}

function within<T>(match: () => T): T | null {
  try {
    return match();
  } catch (error) {
    if (error instanceof TimeIsOver) return null;
    throw error;
  }
}

/**
 * Pairs the columns and then the rows of two versions of a table. Rows are compared by the columns
 * both versions have, so that a new column does not make every row look new. `null`: there was not
 * enough time.
 */
export function matchTables(original: TableText, modified: TableText): TableMatch;
export function matchTables(original: TableText, modified: TableText, outOfTime: OutOfTime): TableMatch | null;
export function matchTables(original: TableText, modified: TableText, outOfTime = NO_LIMIT): TableMatch | null {
  return within(() => matchWithin(original, modified, outOfTime));
}

function matchWithin(original: TableText, modified: TableText, outOfTime: OutOfTime): TableMatch {
  const columns = matchColumns(columnProfiles(original), columnProfiles(modified), outOfTime);
  const shared = columns.filter((match): match is [number, number] => match[0] !== null && match[1] !== null);
  if (shared.length === 0) return { columns, rows: apart(0, original.body.length, 0, modified.body.length) };
  return { columns, rows: matchRows(
    original.body.map(row => shared.map(([column]) => row[column] ?? "")),
    modified.body.map(row => shared.map(([, column]) => row[column] ?? "")), outOfTime) };
}

export interface TableProfile { columns: readonly ColumnProfile[] }

/** What `tableLikeness` compares, so that a table is read once however many others it is compared with. */
export function tableProfile(table: TableText): TableProfile {
  return { columns: columnProfiles({ header: table.header, body: table.body.slice(0, 50) }) };
}

/** From 0 to 1, by the columns two tables share. Without the time to tell, they are taken for different ones. */
export function tableLikeness(old: TableProfile, now: TableProfile, outOfTime = NO_LIMIT): number {
  let sum = 0;
  for (const [a, b] of within(() => matchColumns(old.columns, now.columns, outOfTime)) ?? []) {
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

function matchColumns(old: readonly ColumnProfile[], now: readonly ColumnProfile[], outOfTime: OutOfTime): Match[] {
  const matches: Match[] = [];
  const stretch = (from: number, to: number, nowFrom: number, nowTo: number): void => {
    const all = (to - from) * (nowTo - nowFrom) <= MOST_COLUMN_COMPARISONS;
    for (const [a, b] of all ? align(to - from, nowTo - nowFrom, (a, b) => columnLikeness(old[from + a], now[nowFrom + b]), outOfTime)
      : apart(0, to - from, 0, nowTo - nowFrom)) matches.push([a === null ? null : from + a, b === null ? null : nowFrom + b]);
  };
  let from = 0, nowFrom = 0;
  if (old.length * now.length > MOST_COLUMN_COMPARISONS) {
    for (const [a, b] of anchors(old.map(({ header }) => header), now.map(({ header }) => header), 0, old.length, 0, now.length)) {
      stretch(from, a, nowFrom, b);
      matches.push([a, b]);
      from = a + 1; nowFrom = b + 1;
    }
  }
  stretch(from, old.length, nowFrom, now.length);
  return matches;
}

function matchRows(original: readonly string[][], modified: readonly string[][], outOfTime: OutOfTime): Match[] {
  const oldKeys = original.map(row => row.join("\u0000")), nowKeys = modified.map(row => row.join("\u0000"));
  const matches: Match[] = [], likeness = rowLikeness(), columns = original[0]?.length ?? 0;
  let from = 0;
  while (from < oldKeys.length && from < nowKeys.length && oldKeys[from] === nowKeys[from]) { matches.push([from, from]); from++; }
  let oldEnd = oldKeys.length, nowEnd = nowKeys.length;
  while (oldEnd > from && nowEnd > from && oldKeys[oldEnd - 1] === nowKeys[nowEnd - 1]) { oldEnd--; nowEnd--; }

  stretch(from, oldEnd, from, nowEnd, 0);
  for (let index = 0; oldEnd + index < oldKeys.length; index++) matches.push([oldEnd + index, nowEnd + index]);
  return matches;

  /** `level` 0 divides a long stretch by equal rows, the next ones by a single column, such as a number of each row. */
  function stretch(old: number, oldTo: number, now: number, nowTo: number, level: number): void {
    if ((oldTo - old) * (nowTo - now) * columns <= MOST_CELL_COMPARISONS) {
      for (const [a, b] of align(oldTo - old, nowTo - now, (a, b) => likeness(original[old + a], modified[now + b]), outOfTime)) {
        matches.push([a === null ? null : old + a, b === null ? null : now + b]);
      }
      return;
    }
    if (level > columns) {
      for (const match of apart(old, oldTo, now, nowTo)) matches.push(match);
      return;
    }
    if (outOfTime()) throw new TimeIsOver();
    const keys = level === 0 ? [oldKeys, nowKeys] : [original.map(row => row[level - 1]), modified.map(row => row[level - 1])];
    for (const [a, b] of anchors(keys[0], keys[1], old, oldTo, now, nowTo)) {
      if (level > 0 && likeness(original[a], modified[b]) < LEAST_LIKENESS) continue;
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

/** Compares rows by their cells. What it reads of a text it keeps, because each one is compared many times. */
function rowLikeness(): (old: readonly string[], now: readonly string[]) => number {
  const known = new Map<string, Uint32Array>();
  const pairsOf = (text: string): Uint32Array => {
    let pairs = known.get(text);
    if (!pairs) known.set(text, pairs = characterPairs(text));
    return pairs;
  };
  return (old, now) => {
    let sum = 0, counted = 0;
    for (let index = 0; index < old.length; index++) {
      if (!old[index] && !now[index]) continue;
      counted++;
      sum += old[index] === now[index] ? 1 : textLikeness(pairsOf(old[index]), pairsOf(now[index])) * 0.7;
    }
    return counted === 0 ? 1 : sum / counted;
  };
}

/** The pairs of neighboring characters in a text, sorted. Long texts are judged by their start. */
function characterPairs(text: string): Uint32Array {
  const start = text.slice(0, 200).toLowerCase(), pairs = new Uint32Array(Math.max(0, start.length - 1));
  for (let index = 0; index < pairs.length; index++) pairs[index] = start.charCodeAt(index) * 65536 + start.charCodeAt(index + 1);
  return pairs.sort();
}

/** How many of these two texts share, from 0 to 1. */
function textLikeness(old: Uint32Array, now: Uint32Array): number {
  if (old.length === 0 || now.length === 0) return 0;
  let common = 0;
  for (let a = 0, b = 0; a < old.length && b < now.length;) {
    if (old[a] === now[b]) { common++; a++; b++; }
    else if (old[a] < now[b]) a++;
    else b++;
  }
  return 2 * common / (old.length + now.length);
}

/** The pairing in order with the greatest likeness in all. What one side lacks comes before what the other lacks. */
function align(oldCount: number, nowCount: number, likeness: (old: number, now: number) => number, outOfTime: OutOfTime): Match[] {
  const width = nowCount + 1, best = new Float64Array((oldCount + 1) * width), step = new Uint8Array((oldCount + 1) * width);
  for (let old = oldCount - 1; old >= 0; old--) {
    if (outOfTime()) throw new TimeIsOver();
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

/** Pairs things in order by a likeness from 0 to 1. `null`: there was not enough time. */
export function alignWithin(oldCount: number, nowCount: number, likeness: (old: number, now: number) => number, outOfTime: OutOfTime): Match[] | null {
  return within(() => align(oldCount, nowCount, likeness, outOfTime));
}
