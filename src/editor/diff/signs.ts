/**
 * The strokes of the `+` and `-` beside changed lines.
 *
 * The stock signs are glyphs of an icon font at 11 px. In sixteenths of that, their strokes go from 1
 * to 14 and lie between 7 and 8, so they are 0.69 px thick. A gradient has no smooth edges of its own:
 * each edge fades over the one device pixel it lies in.
 *
 * They depend on the display alone, so they are worked out once, as a style sheet of the page. With
 * custom properties in `liveDiff.css` a browser would work them out again for every row of a table.
 */
const SIGNED = ".cm-gutterElement.mlrt-diff-signed, .mlrt-diff-signed-row > .mlrt-table-source-line";

export function signRules(ratio: number): string {
  const half = 0.5 / ratio, thickness = 0.6875, px = (value: number): string => `calc(50% ${value < 0 ? "-" : "+"} ${Math.abs(value).toFixed(4)}px)`;
  const ink = `rgb(0 0 0 / ${(Math.min(1, thickness * ratio) * 100).toFixed(2)}%)`;
  const thick = `transparent ${px(-thickness - half)}, ${ink} ${px(-thickness + Math.min(half, thickness - half))} ${px(-thickness + Math.max(half, thickness - half))}, transparent ${px(half)}`;
  const long = `transparent ${px(-4.8125 - half)}, #000 ${px(-4.8125 + half)} ${px(4.125 - half)}, transparent ${px(4.125 + half)}`;
  const across = `linear-gradient(to right, ${long}), linear-gradient(${thick})`, upright = `linear-gradient(to right, ${thick}), linear-gradient(${long})`;
  return `.mlrt-diff-modified :is(${SIGNED})::after { mask-image: ${across}, ${upright}; }
.mlrt-diff-original :is(${SIGNED})::after, .mlrt-diff-signed-row > .mlrt-table-old-number::after { mask-image: ${across}; }`;
}

const sheets = new WeakMap<Document, { sheet: CSSStyleSheet; ratio: number }>();

export function styleSigns(page: Document): void {
  const { CSSStyleSheet: Sheet, devicePixelRatio: ratio = 1 } = page.defaultView as Window & { CSSStyleSheet: typeof CSSStyleSheet };
  const known = sheets.get(page);
  if (known?.ratio === ratio) return;
  const sheet = known?.sheet ?? new Sheet();
  sheet.replaceSync(signRules(ratio));
  if (!known) page.adoptedStyleSheets = [...page.adoptedStyleSheets, sheet];
  sheets.set(page, { sheet, ratio });
}
