import assert from "node:assert/strict";
import { editorFontFeatureSettings, editorFontVariationSettings, editorLineHeight, inlineScriptJson } from "../shared/editorHtml";

// --- Values written into the page's inline script ------------------------------

// The HTML parser reads the script before JavaScript does. `<!--` followed by
// `<script` makes it ignore the closing tag, so document text must not be able
// to spell any of them.
for (const text of ["</script>", "</SCRIPT >", "<!-- <script> -->", "<!--\n<script>\nalert(1)\n", "<", "a < b", "\u2028 \u2029", "\\u003c"]) {
  const written = inlineScriptJson({ text });
  assert.ok(!written.includes("<"), `no markup in ${JSON.stringify(text)}`);
  assert.deepEqual(JSON.parse(written), { text }, "and the value is unchanged");
  assert.deepEqual(new Function(`return ${written};`)(), { text }, "read as JavaScript too");
}
assert.equal(inlineScriptJson(undefined), "null");
assert.equal(inlineScriptJson(null), "null");

// --- Ligatures and font variations, as the stock editor reads the settings -----

const off = '"liga" off, "calt" off', on = '"liga" on, "calt" on';
assert.equal(editorFontFeatureSettings(false), off, "off is said, or a font with ligatures shows them");
assert.equal(editorFontFeatureSettings(undefined), off);
assert.equal(editorFontFeatureSettings(""), off);
assert.equal(editorFontFeatureSettings("false"), off);
assert.equal(editorFontFeatureSettings(true), on);
assert.equal(editorFontFeatureSettings("true"), on);
assert.equal(editorFontFeatureSettings("'ss01', 'zero'"), "'ss01', 'zero'");
assert.equal(editorFontFeatureSettings("'ss01'; } body { color: red"), "'ss01'  body  color: red", "a setting cannot leave its declaration");
assert.equal(editorFontVariationSettings(false), "normal");
assert.equal(editorFontVariationSettings("false"), "normal");
assert.equal(editorFontVariationSettings("'wght' 350"), "'wght' 350");
// --- Line height, rounded to whole pixels as the stock editor does ---------------

const ratio = (value: string): string => `max(8px, round(nearest, calc(var(--mlrt-editor-font-size) * ${value}), 1px))`;
assert.equal(editorLineHeight(0, true), ratio("1.5000"));
assert.equal(editorLineHeight(0, false), ratio("1.3500"));
assert.equal(editorLineHeight(1.7, true), ratio("1.7000"), "below 8 it is a multiplier");
// Pixels are pixels, whatever font size `[markdown]` or the page has.
assert.equal(editorLineHeight(8, true), "8px");
assert.equal(editorLineHeight(27.6, false), "28px");
console.log("Editor page values passed.");
