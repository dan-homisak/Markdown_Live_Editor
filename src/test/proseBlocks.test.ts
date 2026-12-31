import assert from "node:assert/strict";
import { markdownCellParser, markdownRenderingParser } from "../editor/markdown/markdownSyntax";
import { cellProse, documentProse, ProseBlock, proseCorrection, proseRanges } from "../shared/proseBlocks";
import { parseMarkdownTables } from "../shared/tableModel";

const blocksOf = (source: string, windows = [{ from: 0, to: source.length }]): ProseBlock[] =>
  documentProse(source, markdownRenderingParser.parse(source), parseMarkdownTables(source), windows);
const textsOf = (source: string): string[] => blocksOf(source).map(block => block.text);
const cellOf = (value: string): ProseBlock[] => cellProse(value, markdownCellParser.parse(value));

/** Every character that says where it came from must be that character in the source. */
function assertMapped(source: string, blocks: readonly ProseBlock[]): void {
  for (const block of blocks) for (const part of block.parts) {
    assert.equal(source.slice(part.from, part.from + part.length), block.text.slice(part.at, part.at + part.length), `mapped text of ${JSON.stringify(block.text)}`);
  }
}

/** The source under one word of the checked text. */
function sourceOf(source: string, word: string): string[] {
  for (const block of blocksOf(source)) {
    const at = block.text.indexOf(word);
    if (at >= 0) return proseRanges(block, at, at + word.length).map(range => source.slice(range.from, range.to));
  }
  return [];
}

function corrected(source: string, wrong: string, right: string): string | null {
  for (const block of blocksOf(source)) {
    const at = block.text.indexOf(wrong);
    if (at < 0) continue;
    const change = proseCorrection(source, block, at, at + wrong.length, right);
    return change && source.slice(0, change.from) + change.insert + source.slice(change.to);
  }
  throw new Error(`${wrong} is not in the checked text of ${JSON.stringify(source)}`);
}

// --- Which text is prose, in every construct ------------------------------------------

{
  const cases: [name: string, source: string, texts: string[]][] = [
    ["paragraphs", "One line.\n\nAnother one.", ["One line.", "Another one."]],
    ["a paragraph over several rows", "One line\n  goes on\nhere.", ["One line goes on here."]],
    ["headings", "# First *thing* #\n\nSecond\n======\n", ["First thing", "Second"]],
    ["lists at any depth", "- one\n  1. two\n     - three\n\n       more of three\n", ["one", "two", "three", "more of three"]],
    ["tasks", "- [ ] buy milk\n- [x] sell it\n", ["buy milk", "sell it"]],
    ["quotes at any depth", "> outer row\n> goes on\n> > inner row\n> > goes on\n", ["outer row goes on", "inner row goes on"]],
    ["a callout's title and body", "> [!note] A fine title\n> The body\n> goes on.\n", ["A fine title", "The body goes on."]],
    ["a folded callout", "> [!tip]- Folded title\n> Hidden body.\n", ["Folded title", "Hidden body."]],
    ["a callout without a title", "> [!warning]\n> Only a body.\n", ["Only a body."]],
    ["a list in a callout", "> [!note] Title\n> - first\n> - second\n", ["Title", "first", "second"]],
    ["a nested callout", "> [!note] Outer\n> Text.\n>\n> > [!tip] Inner\n> > Inner text.\n", ["Outer", "Text.", "Inner", "Inner text."]],
    ["footnotes", "Text[^1] goes on.\n\n[^1]: The note text.\n", ["Text goes on.", "The note text."]],
    ["emphasis", "A **bold** and *slanted* and ~~struck~~ word.", ["A bold and slanted and struck word."]],
    ["emphasis inside a word", "A re**mark**able word.", ["A remarkable word."]],
    ["highlights", "A ==marked== word.", ["A marked word."]],
    ["links", "See [the *long* guide](https://example.com/teh \"titel\") now.", ["See the long guide now."]],
    ["wikilinks", "See [[Som Note|this note]] and [[Som Note]].", ["See this note and `x`."]],
    ["an image's description", "Look: ![a small house|100](hous.png) here.", ["Look: `x` here.", "a small house"]],
    ["escapes and entities", "One \\* two &amp; three.", ["One * two & three."]],
    ["HTML tags in a row", "Press <kbd>Ctrl</kbd> and <b>hold</b> it.", ["Press `x` and hold it."]],
    ["text in an HTML block", "<details>\n<summary>Click <i>here</i></summary>\n\nInner text.\n\n</details>\n", ["Click here", "Inner text."]],
    ["HTML blocks that hold no prose", "<style>\nbdy { colr: red }\n</style>\n\n<!-- a commnt -->\n", []],
    ["a row that breaks", "First row  \nsecond row\\\nthird row", ["First row", "second row", "third row"]],
    ["inline code", "Run `npm tset` twice.", ["Run `x` twice."]],
    ["endings of a name in code", "The `file`'s own and `file`s and `file`-like and `a` so.", ["The `x` own and `x` and `x`-like and `x` so."]],
    ["addresses", "Go to https://exmple.com/teh or <https://exmple.com> or write a@exmple.com.", ["Go to `x` or `x` or write `x`."]],
    ["tags", "A #projct/notez here.", ["A `x` here."]],
    ["math", "The sum $a_b + teh$ is right.\n\n$$\nteh\n$$\n", ["The sum `x` is right."]],
    ["comments between percent signs", "Seen %%not sen%% here.", ["Seen here."]],
    ["block identifiers", "A row of text. ^abc123", ["A row of text."]],
    ["code blocks", "```js\nteh\n```\n\n    teh indented\n\nText.", ["Text."]],
    ["link definitions and contents lists", "[TOC]\n\n[teh]: https://example.com \"teh\"\n\nText.", ["Text."]],
    ["names of things in code", "Set fileName in src/webview/entry.ts, .gitignore and MY_VALUE now.", ["Set `x` in `x`, `x` and `x` now."]],
    ["ordinary words with capitals and points", "The U.S. team met Dr. McKay, e.g. today.", ["The U.S. team met Dr. McKay, e.g. today."]],
  ];
  for (const [name, source, texts] of cases) {
    assert.deepEqual(textsOf(source), texts, name);
    assertMapped(source, blocksOf(source));
  }
}

{
  const source = "Before.\n\n| Nmae | B |\n| --- | --- |\n| teh | x |\n\nAfter.";
  assert.deepEqual(textsOf(source), ["Before.", "After."], "a table's own source is left to its cells");
  assert.deepEqual(cellOf("A **bold** [link](x) and `cde`").map(block => block.text), ["A bold link and `x`"], "a cell holds the same prose as a paragraph");
  assert.deepEqual(cellOf("[[Note|labl]] and text").map(block => block.text), ["labl and text"]);
  assert.deepEqual(cellOf("").map(block => block.text), []);
  assert.deepEqual(cellOf("12.5 %").map(block => block.text), [], "a cell without a word is not checked");
}

{
  const long = "a".repeat(200);
  assert.deepEqual(textsOf(`See ${long} here.`), ["See `x` here."], "a very long run of letters never reaches the engine");
}

{
  // Each of these once took from seconds to minutes. The bound is loose on purpose: it separates
  // work that grows with the length from work that grows with its square, on any computer.
  const hostile = ["-".repeat(40_000), "word-".repeat(8_000), "ab.".repeat(13_000), "$a ".repeat(13_000), "%%a ".repeat(10_000), "_".repeat(40_000),
    "A row of *plain* text\n".repeat(20_000)];
  for (const text of hostile) {
    const source = `x ${text}`, tree = markdownRenderingParser.parse(source), started = performance.now();
    documentProse(source, tree, [], [{ from: 0, to: source.length }]);
    assert.ok(performance.now() - started < 1_000, `${JSON.stringify(text.slice(0, 12))} repeated is read in one pass`);
  }
  assert.deepEqual(textsOf("Some words. ".repeat(6_000)), [], "a block that is far too long is not checked");
}

// --- Properties -----------------------------------------------------------------------

{
  const source = "---\ntitle: A fine titel\ndescription: \"Quoted text here\"\nsummary: 'Single one here'\ntags: [one two, thre]\nword: titel\n" +
    "created: 2026-01-01 10:00\nlink: \"[[Som Note]] here\"\nlong: >\n  Folded text\n  goes on.\n---\n\nBody.";
  assert.deepEqual(textsOf(source), ["A fine titel", "Quoted text here", "Single one here", "Folded text goes on.", "Body."], "sentences in properties, nothing else");
  assertMapped(source, blocksOf(source));
  assert.equal(corrected(source, "titel", "title"), source.replace("fine titel", "fine title"));
  const single = blocksOf(source).find(block => block.text === "Single one here")!;
  assert.equal(proseCorrection(source, single, 0, 6, "Single's"), null, "an apostrophe would end a value in single quotes");
  const plain = blocksOf(source)[0];
  assert.equal(proseCorrection(source, plain, 2, 6, "fine: a"), null, "a colon would make another property of it");
  assert.deepEqual(textsOf("---\ntitle: [broken here\n---\n\nBody."), ["Body."], "properties that are not valid are left alone");
}

// --- Only what is on screen -----------------------------------------------------------

{
  const source = "First one.\n\nSecond one.\n\nThird one.";
  const at = source.indexOf("Second");
  assert.deepEqual(blocksOf(source, [{ from: at + 2, to: at + 4 }]).map(block => block.text), ["Second one."], "a block that the window touches comes whole");
}

// --- From the checked text back to the source ------------------------------------------

{
  assert.deepEqual(sourceOf("A re**mark**able word.", "remarkable"), ["re", "mark", "able"], "hidden marks are not underlined");
  assert.deepEqual(sourceOf("> one two\n> three", "two three"), ["two", "three"], "nor is what separates two rows");
  assert.deepEqual(sourceOf("A **bold** word.", "bold"), ["bold"]);
}

// --- Corrections change only the letters that differ ----------------------------------

{
  assert.equal(corrected("I **recieve** it.", "recieve", "receive"), "I **receive** it.");
  assert.equal(corrected("A apple.", "A", "An"), "An apple.", "letters are added after the ones that stay");
  assert.equal(corrected("The the end.", "The the", "The"), "The end.", "a repeated word goes with one space");
  assert.equal(corrected("It is re**mrak**able.", "remrakable", "remarkable"), "It is re**mark**able.", "a change inside one run of letters keeps the marks around it");
  assert.equal(corrected("A t**e**h word.", "teh", "the"), null, "a change across hidden marks is not offered");
  assert.equal(corrected("> One the\n> the end.", "the the", "the"), null, "nor one across two rows");
  assert.equal(corrected("See [teh guide](teh.md).", "teh", "the"), "See [the guide](teh.md).", "the address stays");
  assert.equal(corrected("> [!note] Teh title\n> Body.", "Teh", "The"), "> [!note] The title\n> Body.");
  assert.equal(corrected("I love 😀 recieve.", "recieve", "receive"), "I love 😀 receive.", "offsets count as the editor counts them");
  const source = "Same word.", block = blocksOf(source)[0];
  assert.equal(proseCorrection(source, block, 0, 4, "Same"), null, "nothing to change");
  assert.equal(proseCorrection(`X${source}`, block, 0, 4, "Some"), null, "source that is no longer the checked text is refused");
}

// --- What belongs to someone else --------------------------------------------------------

{
  // A table is edited in its cells, wherever it stands. Its source is hidden, and no block may reach into it.
  const html = "<div>\nBefore it.\n| Nmae | B |\n| --- | --- |\n| recieve | x |\n</div>";
  assert.deepEqual(textsOf(html), ["Before it."], "a table inside an HTML block");
  const properties = "---\ntext: |\n  Some words\n\n  | Nmae | B |\n  | --- | --- |\n  | recieve | x |\n---\n";
  for (const block of blocksOf(properties)) assert.ok(!block.text.includes("recieve"), "a table inside the properties");
  // The text of such a link is also the name it is looked up by.
  assert.deepEqual(textsOf("See [Enviroment][] now.\n\n[Enviroment]: https://example.com"), ["See `x` now."]);
  assert.deepEqual(textsOf("See [Enviroment] now.\n\n[enviroment]: https://example.com"), ["See `x` now."]);
  assert.deepEqual(textsOf("See [the enviroment][e] now.\n\n[e]: https://example.com"), ["See the enviroment now."]);
  assert.deepEqual(textsOf("Some [optional] words."), ["Some [optional] words."], "brackets without a definition are brackets");
  assert.deepEqual(cellOf("See [Enviroment][] now").map(block => block.text), ["See `x` now"], "a cell does not know the definitions");
}

// --- Sentences and fragments ----------------------------------------------------------

{
  const fragments = (source: string): boolean[] => blocksOf(source).map(block => block.fragment);
  assert.deepEqual(fragments("A sentence.\n\nno end\n\n# Heading.\n\n- item\n- A whole one.\n"), [false, true, true, true, false]);
  assert.equal(cellOf("some words")[0].fragment, true);
}

console.log("Prose block checks passed.");
