export function computeMinimalTextChange(
  currentText: string,
  nextText: string,
): { from: number; to: number; insert: string } {
  let from = 0;
  while (
    from < currentText.length &&
    from < nextText.length &&
    currentText[from] === nextText[from]
  ) {
    from++;
  }

  let currentTo = currentText.length;
  let nextTo = nextText.length;
  while (
    currentTo > from &&
    nextTo > from &&
    currentText[currentTo - 1] === nextText[nextTo - 1]
  ) {
    currentTo--;
    nextTo--;
  }

  return {
    from,
    to: currentTo,
    insert: nextText.slice(from, nextTo),
  };
}
