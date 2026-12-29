/** Values the host writes into the live editor's page. Pure, so both the page
 * and the tests use the same text. */

/** JSON for the page's inline script. The HTML parser reads a script before
 * JavaScript does: `</script` ends it, and `<!--` followed by `<script` keeps
 * it from ending. Without a `<`, document text can spell neither. */
export function inlineScriptJson(value: unknown): string {
  return (JSON.stringify(value) ?? "null").replace(/</g, "\\u003c");
}

/** `editor.fontLigatures` as the stock editor applies it. Off has to be said:
 * `normal` leaves a font's own ligatures on. */
export function editorFontFeatureSettings(value: boolean | string | undefined): string {
  if (value === true || value === "true") return '"liga" on, "calt" on';
  if (!value || value === "false") return '"liga" off, "calt" off';
  return sanitizeCssValue(value, "normal");
}

export function editorFontVariationSettings(value: boolean | string | undefined): string {
  return typeof value !== "string" || value === "true" || value === "false" ? "normal" : sanitizeCssValue(value, "normal");
}

/** `editor.lineHeight` as the stock editor applies it: 0 is a ratio of the font
 * size, taller on macOS than elsewhere; below 8 it is a multiplier; otherwise
 * pixels. The result is a whole number of pixels, or rows would drift from the
 * stock editor's by a fraction each. A ratio applies to the injected font size,
 * which is the one VS Code shows. */
export function editorLineHeight(configured: number, mac: boolean): string {
  if (configured >= 8) return `${Math.round(configured)}px`;
  const ratio = configured === 0 ? (mac ? 1.5 : 1.35) : configured;
  return `max(8px, round(nearest, calc(var(--mlrt-editor-font-size) * ${ratio.toFixed(4)}), 1px))`;
}

export function sanitizeCssValue(value: string, fallback: string): string {
  return value.replace(/[;{}<>]/g, "").trim() || fallback;
}
