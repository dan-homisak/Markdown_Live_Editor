/**
 * How far a misspelling is from a word, by the mistakes people make: letters that changed places,
 * a letter doubled or not, one vowel for another. The engine's own order knows only how common a
 * word is and how many letters differ, which puts `wish` before `which` for `wich`.
 */
export function misspellingDistance(misspelled: string, word: string): number {
  const a = misspelled.toLowerCase(), b = word.toLowerCase();
  const isVowel = (letter: string): boolean => "aeiouy".includes(letter);
  /** Leaving out or adding one letter: easy where it is doubled, no letter, the e of `-ed`, or an h that is not heard. */
  const gap = (text: string, at: number): number =>
    text[at] === text[at - 1] || text[at] === text[at + 1] ? 0.5 : /['’\s-]/u.test(text[at]) || at === text.length - 2 && text.endsWith("ed") ? 0.6
      : text[at] === "h" && "wrg".includes(text[at - 1] ?? " ") ? 0.7 : 1;
  const rows: number[][] = [[0]];
  for (let j = 1; j <= b.length; j++) rows[0][j] = rows[0][j - 1] + gap(b, j - 1);
  for (let i = 1; i <= a.length; i++) {
    const row = rows[i] = [rows[i - 1][0] + gap(a, i - 1)];
    for (let j = 1; j <= b.length; j++) {
      const x = a[i - 1], y = b[j - 1];
      row[j] = Math.min(rows[i - 1][j - 1] + (x === y ? 0 : isVowel(x) && isVowel(y) ? 0.8 : 1.1), rows[i - 1][j] + gap(a, i - 1), row[j - 1] + gap(b, j - 1));
      if (i > 1 && j > 1 && x === b[j - 2] && y === a[i - 2]) row[j] = Math.min(row[j], rows[i - 2][j - 2] + 0.6);
    }
  }
  // The first letter is rarely the wrong one, unless it only changed places with the second.
  const firstDiffers = a[0] !== b[0] && !(a[0] === b[1] && a[1] === b[0]);
  // The last one is wrong less often than one before it is missing: `happend` is `happened`, not `happen`.
  const lastDiffers = a.at(-1) !== b.at(-1) && !(a.at(-1) === b.at(-2) && a.at(-2) === b.at(-1));
  return rows[a.length][b.length] + (firstDiffers ? 0.5 : 0) + (lastDiffers ? 0.2 : 0);
}

/** The words that swapping two neighboring letters gives, written with the same capitals. */
export function letterSwaps(word: string): string[] {
  const swaps = new Set<string>(), lower = word.toLowerCase();
  const capital = word[0] !== lower[0] && word.slice(1) === lower.slice(1);
  if (!capital && word !== lower) return [];
  for (let at = 0; at + 1 < lower.length; at++) {
    if (lower[at] === lower[at + 1] || !/^\p{L}{2}$/u.test(lower.slice(at, at + 2))) continue;
    const swapped = lower.slice(0, at) + lower[at + 1] + lower[at] + lower.slice(at + 2);
    swaps.add(capital ? swapped[0].toUpperCase() + swapped.slice(1) : swapped);
  }
  return [...swaps];
}

/** Best first, each once. Among equals the engine's order stays. */
export function rankSpellings(misspelled: string, words: readonly string[]): string[] {
  return [...new Set(words)].map((word, at) => ({ word, distance: misspellingDistance(misspelled, word) + at * 0.01 }))
    .sort((a, b) => a.distance - b.distance).map(({ word }) => word);
}
