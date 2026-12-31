import type { SyntaxNode, Tree } from "@lezer/common";
import MarkdownIt from "markdown-it";
import { isMap, isScalar, parseDocument } from "yaml";
import { markdownAlertForQuote } from "../editor/markdown/markdownBlockSyntax";
import { decodeMarkdownEntity } from "../editor/markdown/markdownDocumentIndex";
import type { MarkdownRange, MarkdownSource } from "../editor/markdown/markdownSyntax";
import { markdownLinkDefinitions } from "./markdownLinkValidation";

const markdownUtils = new MarkdownIt("zero").utils;

/**
 * What a document says, without how Markdown writes it: the text that spelling and grammar are
 * checked on. Every construct that holds prose becomes blocks of plain text, and each block knows
 * which of its characters stand where in the source, so that an underline and a correction can go
 * back there. What is no prose (code, addresses, tags, names of files) is one stand-in word that
 * the engine leaves alone and that keeps the sentence around it whole.
 */
export interface ProseBlock extends MarkdownRange {
  readonly text: string;
  /** The runs of `text` that are in the source as they are, in order. */
  readonly parts: readonly ProsePart[];
  /** Not a whole sentence, such as a heading or a cell: nothing asks for a capital or a full stop. */
  readonly fragment: boolean;
  /** What this place in the source cannot take in a correction. */
  readonly refuses?: RegExp;
}
export interface ProsePart { readonly at: number; readonly from: number; readonly length: number }
export interface ProseCorrection extends MarkdownRange { readonly insert: string }

/** Code in Markdown, which the engine reads as a name it does not know. */
const STAND_IN = "`x`";
/** A block beyond this is data, not something a person reads through. */
const MAX_BLOCK = 50_000;
const PROSE_NODES = /^(?:Paragraph|Task|(?:ATX|Setext)Heading[1-6])$/u;
const DROPPED = new Set(["HeaderMark", "EmphasisMark", "StrikethroughMark", "LinkMark", "WikiMark", "QuoteMark", "TaskMarker",
  "ListMark", "Comment", "LinkTitle", "LinkLabel", "FootnoteLabel", "FootnoteReference"]);
const STOOD_IN = new Set(["InlineCode", "Autolink", "URL", "WikiEmbed"]);
const LITERAL_TAGS = new Set(["code", "kbd", "samp", "var", "pre", "script", "style", "svg", "math", "textarea"]);
const INLINE_TAGS = new Set(["a", "abbr", "b", "bdi", "bdo", "cite", "del", "dfn", "em", "font", "i", "ins", "mark", "q", "s", "small",
  "span", "strike", "strong", "sub", "sup", "time", "u"]);

/** What is no prose although Markdown has no name for it: comments, math, highlight marks, block identifiers. */
const NOT_PROSE = /%%[\s\S]*?%%|\$\$[\s\S]*?\$\$|\$(?=[^\s$])[^$\n]*?[^\s$\\]\$(?!\d)|==|(?<=\s)\^[\w-]+$/gu;
/** Runs in which a name from code can stand. One pass, so a run of any length costs its length. */
const NAME_RUN = /[\p{L}\p{N}_.~/\\@'’+:#-]+/gu;
const WORD_RUN = /[\p{L}\p{N}]+/gu;
const DROPPED_TEXT = /^(?:%%|==|\^)/u;

/** Names in running text that are no words: a/path, MY_VALUE, file.txt, .gitignore, fileName, #tag. */
function namesIn(text: string): MarkdownRange[] {
  const names: MarkdownRange[] = [];
  for (const { 0: run, index } of text.matchAll(NAME_RUN)) {
    let to = run.length;
    while (to > 0 && ".:'’+#-".includes(run[to - 1])) to--;
    const name = run.slice(0, to), add = (from: number, end: number): void => { names.push({ from: index + from, to: index + end }); };
    if (name.startsWith("#")) {
      const tag = /^#[\p{L}\p{N}_/-]+/u.exec(name)?.[0] ?? "";
      if (/\p{L}/u.test(tag)) add(0, tag.length);
      continue;
    }
    if (/[/\\_@]/u.test(name) && /[\p{L}\p{N}]/u.test(name) || /^\.\p{L}/u.test(name) || /[\p{L}\p{N}]{2}\.[\p{Ll}\p{N}][\p{L}\p{N}]/u.test(name)) {
      add(0, to);
      continue;
    }
    // The last is no word either, and more than the engine can take.
    for (const { 0: word, index: at } of name.matchAll(WORD_RUN)) if (/\p{Ll}{2}\p{Lu}/u.test(word) || word.length > 60) add(at, at + word.length);
  }
  return names;
}

/** Collects one block's text and where each run of it came from. */
class ProseBuilder {
  /** Joined only at the end: reading a string that is still growing copies it each time. */
  private pieces: string[] = [];
  private length = 0;
  private parts: { at: number; from: number; length: number }[] = [];
  private from = -1;
  private to = -1;

  public constructor(public readonly read: (from: number, to: number) => string) {}

  /** Source that is prose as far as Markdown says, from which the rest is taken out. */
  public source(from: number, to: number): void {
    if (this.length > MAX_BLOCK) return;
    const text = this.read(from, to);
    let at = 0;
    for (const match of text.matchAll(NOT_PROSE)) {
      this.words(from + at, text.slice(at, match.index));
      at = match.index + match[0].length;
      if (DROPPED_TEXT.test(match[0])) this.note(from + match.index, from + at);
      else this.standIn(from + match.index, from + at);
    }
    this.words(from + at, text.slice(at));
  }

  /** One word that the engine leaves alone. */
  public standIn(from: number, to: number): void {
    this.note(from, to);
    if (this.pieces.at(-1) !== STAND_IN) this.write(STAND_IN);
  }

  /** Text that the source writes in another way. */
  public replaced(from: number, to: number, text: string): void {
    this.note(from, to);
    this.write(text);
  }

  public space(from: number, to: number): void {
    this.note(from, to);
    if (this.length > 0 && !this.endsInSpace()) this.write(" ");
  }

  /** The block so far, or null when it holds no word. A new one begins after it. */
  public finish(whole: boolean, refuses?: RegExp): ProseBlock | null {
    const text = this.pieces.join("").trimEnd(), { parts, from, to } = this;
    this.pieces = [];
    this.length = 0;
    this.parts = [];
    this.from = this.to = -1;
    if (text.length > MAX_BLOCK || !/\p{L}{2}|\p{L}['’ ]/u.test(text.replaceAll(STAND_IN, "")) && !/^\p{L}$/u.test(text)) return null;
    return { from, to, text, fragment: !whole || !/[.!?…]["'”’)\]]*$/u.test(text), ...(refuses ? { refuses } : {}),
      parts: parts.flatMap(part => part.at >= text.length ? [] : [{ ...part, length: Math.min(part.length, text.length - part.at) }]) };
  }

  private words(from: number, text: string): void {
    let at = 0;
    for (const name of namesIn(text)) {
      this.rows(from + at, text.slice(at, name.from));
      this.standIn(from + name.from, from + name.to);
      at = name.to;
    }
    this.rows(from + at, text.slice(at));
  }

  /** A row's end and the space around it is one space. */
  private rows(from: number, text: string): void {
    let at = 0;
    for (const match of text.matchAll(/[\r\n]\s*/gu)) {
      const row = text.slice(at, match.index).trimEnd();
      this.plain(from + at, row);
      this.space(from + at + row.length, from + match.index + match[0].length);
      at = match.index + match[0].length;
    }
    this.plain(from + at, text.slice(at));
  }

  private plain(from: number, text: string): void {
    // Space at the start, and on both sides of something taken out, would be two.
    // The ending of a name belongs to it: `file`'s and `file`s are the file's and files.
    const ending = this.pieces.at(-1) === STAND_IN ? /^['’]?s(?![\p{L}\p{N}])/u.exec(text)?.[0].length ?? 0 : 0;
    const skipped = ending || (this.length === 0 || this.endsInSpace() ? text.length - text.trimStart().length : 0);
    const start = from + skipped, kept = text.slice(skipped);
    if (!kept) return;
    this.note(start, start + kept.length);
    const last = this.parts.at(-1), at = this.length;
    if (last && last.at + last.length === at && last.from + last.length === start) last.length += kept.length;
    else this.parts.push({ at, from: start, length: kept.length });
    this.write(kept);
  }

  private write(text: string): void {
    if (!text) return;
    this.pieces.push(text);
    this.length += text.length;
  }

  private endsInSpace(): boolean {
    return /\s/u.test(this.pieces.at(-1)?.at(-1) ?? "");
  }

  private note(from: number, to: number): void {
    if (this.from < 0) this.from = from;
    this.to = Math.max(this.to, to);
  }
}

/** The prose of a document in `windows`. A block that a window touches comes whole. */
export function documentProse(source: MarkdownSource, tree: Tree, tables: readonly MarkdownRange[], windows: readonly MarkdownRange[]): ProseBlock[] {
  const read = reader(source), found = new Map<string, ProseBlock>();
  const isDefined = (label: string): boolean => markdownLinkDefinitions(source, tree, tables)?.get(markdownUtils.normalizeReference(label)) !== undefined;
  const add = (block: ProseBlock | null): void => { if (block) found.set(`${block.from}:${block.to}`, block); };
  for (const window of windows) tree.iterate({ from: window.from, to: window.to, enter({ node }) {
    if (node.name === "MarkdownFrontmatter") {
      propertyProse(read, node, tables).forEach(add);
      return false;
    }
    if (node.name === "HTMLBlock") {
      htmlProse(read, node, tables).forEach(add);
      return false;
    }
    if (!PROSE_NODES.test(node.name)) return undefined;
    // A table is a paragraph to the parser. Its cells are checked where they are edited.
    let from = node.from;
    const quote = node.parent, alert = quote?.name === "Blockquote" ? markdownAlertForQuote(source, quote) : null;
    if (alert && alert.from === node.from) {
      const builder = new ProseBuilder(read);
      from = alert.headerTo ?? alert.to;
      const label = /^[+-]/u.exec(read(alert.to, from))?.[0].length ?? 0;
      inline(builder, node, alert.to + label, from, add, false, isDefined);
      add(builder.finish(false));
    }
    for (const table of tables) {
      if (table.to <= from || table.from >= node.to) continue;
      if (table.from > from) prose(node, from, table.from);
      from = table.to;
    }
    if (from < node.to) prose(node, from, node.to);
    return false;
  } });
  return [...found.values()].sort((a, b) => a.from - b.from);

  function prose(node: SyntaxNode, from: number, to: number): void {
    if (/^\s*\$\$/u.test(read(from, Math.min(to, from + 100)))) return;
    const builder = new ProseBuilder(read), whole = !node.name.includes("Heading");
    inline(builder, node, from, to, add, whole, isDefined);
    add(builder.finish(whole));
  }
}

/** The prose of one table cell. Offsets are those of the cell's text. */
export function cellProse(value: string, tree: Tree): ProseBlock[] {
  const read = reader(value), builder = new ProseBuilder(read), blocks: ProseBlock[] = [];
  // Marks that begin a block mean nothing in a cell, so whatever holds the text is walked through.
  inline(builder, tree.topNode, 0, value.length, block => { if (block) blocks.push({ ...block, fragment: true }); }, false, () => true);
  const rest = builder.finish(false);
  return (rest ? [...blocks, rest] : blocks).sort((a, b) => a.from - b.from);
}

function reader(source: MarkdownSource): (from: number, to: number) => string {
  return (from, to) => typeof source === "string" ? source.slice(from, to) : source.sliceString(from, to);
}

function tagName(tag: string): { name: string; closes: boolean } {
  const match = /^<(\/?)([a-z][\w-]*)/iu.exec(tag);
  return { name: match?.[2].toLowerCase() ?? "", closes: match?.[1] === "/" };
}

/** Adds the text of `node` between two positions, without its syntax. */
function inline(builder: ProseBuilder, node: SyntaxNode, from: number, to: number, add: (block: ProseBlock | null) => void, whole: boolean, isDefined: (label: string) => boolean): void {
  const { read } = builder;
  /** Inside an element such as `<kbd>`: its name, until it ends. */
  let literal = "";
  walk(node, from, to);

  function text(start: number, end: number): void {
    if (start < end && !literal) builder.source(start, end);
  }

  function walk(parent: SyntaxNode, start: number, end: number): void {
    let at = start;
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.to <= start) continue;
      if (child.from >= end) break;
      text(at, child.from);
      visit(child, Math.max(start, child.from), Math.min(end, child.to));
      at = Math.min(end, child.to);
    }
    text(at, end);
  }

  function visit(child: SyntaxNode, start: number, end: number): void {
    const { name } = child;
    if (name === "HTMLTag") {
      const tag = tagName(read(start, end));
      if (literal) { if (tag.closes && tag.name === literal) literal = ""; }
      else if (LITERAL_TAGS.has(tag.name) && !tag.closes) { literal = tag.name; builder.standIn(start, end); }
      else if (tag.name === "br") builder.space(start, end);
      return;
    }
    if (literal || DROPPED.has(name)) return;
    if (name === "HardBreak") {
      add(builder.finish(whole));
    } else if (name === "Image") {
      builder.standIn(start, end);
      const marks = child.getChildren("LinkMark"), close = marks.find(mark => read(mark.from, mark.to) === "]");
      if (!marks[0] || !close) return;
      const label = read(marks[0].to, close.from), description = new ProseBuilder(read);
      // Without a description of its own an image often has the name of its file, or only a width.
      if (/^\S+\.\w+$/u.test(label.trim())) return;
      const size = /\|\s*\d+(?:x\d+)?\s*$/u.exec(label);
      inline(description, child, marks[0].to, size ? marks[0].to + size.index : close.from, add, false, isDefined);
      add(description.finish(false));
    } else if (name === "WikiLink") {
      const label = child.getChild("WikiLabel");
      if (label) walk(label, label.from, label.to);
      else builder.standIn(start, end);
    } else if (name === "Link") {
      // Only what stands in the brackets: an address, a title and a reference are not read.
      const marks = child.getChildren("LinkMark"), close = marks.find(mark => read(mark.from, mark.to) === "]");
      if (!marks[0] || !close) return;
      // `[text][]` and `[text]` are looked up by their text, and a correction would lose the address.
      const label = child.getChild("LinkLabel"), looked = !marks.some(mark => read(mark.from, mark.to) === "(") && (!label || label.to - label.from <= 2);
      if (looked && isDefined(read(marks[0].to, close.from))) builder.standIn(start, end);
      else if (looked) text(start, end);
      else walk(child, marks[0].to, close.from);
    } else if (STOOD_IN.has(name)) {
      builder.standIn(start, end);
    } else if (name === "Escape") {
      const character = read(start + 1, end);
      if (character === "`") builder.replaced(start, end, "'");
      else builder.source(start + 1, end);
    } else if (name === "Entity") {
      const label = decodeMarkdownEntity(read(start, end));
      if (/^\s*$/u.test(label)) builder.space(start, end);
      else builder.replaced(start, end, label);
    } else walk(child, start, end);
  }
}

/** Text between the tags of an HTML block. An element that is a block of its own ends the text before it. */
function htmlProse(read: (from: number, to: number) => string, node: SyntaxNode, tables: readonly MarkdownRange[]): ProseBlock[] {
  const blocks: ProseBlock[] = [], builder = new ProseBuilder(read), source = read(node.from, node.to);
  const finish = (): void => {
    const block = builder.finish(true);
    if (block) blocks.push(block);
  };
  let at = 0, literal = "";
  // A table in here is shown as one, and its cells are checked where they are edited.
  const own = tables.filter(table => table.from < node.to && table.to > node.from).map(table => ({ from: table.from - node.from, to: table.to - node.from }));
  const text = (end: number): void => {
    for (const table of own) {
      if (table.from >= end || table.to <= at) continue;
      piece(table.from);
      finish();
      at = table.to;
    }
    piece(end);
  };
  const piece = (end: number): void => {
    if (literal) return;
    // Quote marks of an enclosing callout are part of each row.
    for (const match of source.slice(at, end).matchAll(/&(?:#\w+|\w+);|(?:^|(?<=\n))[ \t]*(?:>[ \t]?)+|(?:(?!&(?:#\w+|\w+);)[^\n]|\n(?![ \t]*>))+|\n/gu)) {
      const from = node.from + at + match.index, to = from + match[0].length;
      if (match[0] === "\n") builder.space(from, to);
      else if (/^[ \t]*>/u.test(match[0])) continue;
      else if (/^&(?:#\w+|\w+);$/u.test(match[0])) builder.replaced(from, to, decodeMarkdownEntity(match[0]));
      else builder.source(from, to);
    }
  };
  for (const match of source.matchAll(/<!--[\s\S]*?(?:-->|$)|<\/?[a-z][^<>]*>/giu)) {
    if (own.some(table => match.index >= table.from && match.index < table.to)) continue;
    text(match.index);
    at = match.index + match[0].length;
    if (match[0].startsWith("<!--")) continue;
    const tag = tagName(match[0]);
    if (literal) { if (tag.closes && tag.name === literal) literal = ""; continue; }
    if (LITERAL_TAGS.has(tag.name) && !tag.closes) {
      literal = tag.name;
      if (!["pre", "script", "style"].includes(tag.name)) builder.standIn(node.from + match.index, node.from + at);
    } else if (tag.name === "br") builder.space(node.from + match.index, node.from + at);
    else if (!INLINE_TAGS.has(tag.name)) finish();
  }
  text(source.length);
  finish();
  return blocks;
}

const NAME_PROPERTIES = /^(?:tags?|alias(?:es)?|cssclass(?:es)?|date|created|updated|publish|permalink)$/iu;

/** Sentences in properties: text of more than one word, where the source writes it as it reads. */
function propertyProse(read: (from: number, to: number) => string, node: SyntaxNode, tables: readonly MarkdownRange[]): ProseBlock[] {
  const content = node.getChild("MarkdownFrontmatterContent");
  if (!content) return [];
  const body = read(content.from, content.to), yaml = parseDocument(body, { prettyErrors: false, strict: true, uniqueKeys: true });
  if (yaml.errors.length || !isMap(yaml.contents)) return [];
  const blocks: ProseBlock[] = [];
  for (const { key, value } of yaml.contents.items) {
    if (!isScalar(key) || NAME_PROPERTIES.test(String(key.value)) || !isScalar(value) || typeof value.value !== "string" || !value.range) continue;
    if (!/\p{L}\s+\S/u.test(value.value) || /\[\[|:\/\//u.test(value.value)) continue;
    if (tables.some(table => table.from < content.from + value.range![1] && table.to > content.from + value.range![0])) continue;
    const [start, end] = value.range, raw = body.slice(start, end), builder = new ProseBuilder(read);
    const style = value.type;
    let refuses: RegExp;
    if (style === "BLOCK_FOLDED" || style === "BLOCK_LITERAL") {
      refuses = /\n/u;
      builder.source(content.from + start + raw.indexOf("\n") + 1, content.from + end);
    } else {
      const quote = style === "QUOTE_DOUBLE" || style === "QUOTE_SINGLE" ? 1 : 0;
      // A value with escapes, or over several rows, is not in the source as it reads.
      if (raw.slice(quote, raw.length - quote) !== value.value) continue;
      refuses = style === "QUOTE_DOUBLE" ? /["\\\n]/u : style === "QUOTE_SINGLE" ? /['\n]/u : /[:#\n]|^[^\p{L}\p{N}]/u;
      builder.source(content.from + start + quote, content.from + end - quote);
    }
    const block = builder.finish(true, refuses);
    if (block) blocks.push(block);
  }
  return blocks;
}

/** Where a range of a block's text is in the source, without the syntax between. */
export function proseRanges(block: ProseBlock, from: number, to: number): MarkdownRange[] {
  const ranges: { from: number; to: number }[] = [];
  for (const part of block.parts) {
    const start = Math.max(from, part.at), end = Math.min(to, part.at + part.length);
    if (start >= end) continue;
    const range = { from: part.from + start - part.at, to: part.from + end - part.at }, last = ranges.at(-1);
    if (last && last.to === range.from) last.to = range.to;
    else ranges.push(range);
  }
  return ranges;
}

/**
 * The change that turns a range of a block's text into `replacement`, by the letters that differ
 * alone. Null when there is none, when it would reach across syntax the reader does not see, when
 * the place cannot hold it, or when the source is no longer the text that was checked.
 */
export function proseCorrection(source: MarkdownSource, block: ProseBlock, from: number, to: number, replacement: string): ProseCorrection | null {
  const read = reader(source), before = block.text.slice(from, to);
  if (before === replacement || block.refuses?.test(replacement)) return null;
  for (const { at, from: start, length } of block.parts) {
    if (at < to && at + length > from && read(start, start + length) !== block.text.slice(at, at + length)) return null;
  }
  const splits = (text: string, at: number): boolean => /[\udc00-\udfff]/u.test(text.charAt(at)) && /[\ud800-\udbff]/u.test(text.charAt(at - 1));
  const shorter = Math.min(before.length, replacement.length);
  let start = 0, end = 0;
  while (start < shorter && before[start] === replacement[start]) start++;
  if (splits(before, start) || splits(replacement, start)) start--;
  while (end < shorter - start && before.at(-1 - end) === replacement.at(-1 - end)) end++;
  if (splits(before, before.length - end) || splits(replacement, replacement.length - end)) end--;
  const insert = replacement.slice(start, replacement.length - end), a = from + start, b = to - end;
  if (a < b) {
    const ranges = proseRanges(block, a, b);
    return ranges.length === 1 && ranges[0].to - ranges[0].from === b - a ? { ...ranges[0], insert } : null;
  }
  // Letters are only added: they go with the letter before them, which is in the same word.
  const left = start > 0 ? proseRanges(block, a - 1, a)[0] : undefined, right = proseRanges(block, a, a + 1)[0];
  const at = left?.to ?? right?.from;
  return at === undefined ? null : { from: at, to: at, insert };
}
