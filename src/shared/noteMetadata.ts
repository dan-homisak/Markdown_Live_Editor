import { parse, parseDocument, visit } from "yaml";

/**
 * What a note says about itself that other notes are offered: its tags and
 * its aliases. Read from the note's text alone; nothing here knows about
 * VS Code or a folder.
 */
export interface NoteMetadata {
  /** Without `#`, in the spelling the note uses, each once. */
  readonly tags: readonly string[];
  readonly aliases: readonly string[];
}

/** One note contributes at most this many of each, and none longer than this. */
export const MAX_NOTE_TAGS = 500;
export const MAX_NOTE_ALIASES = 100;
export const MAX_TAG_LENGTH = 200;
export const MAX_ALIAS_LENGTH = 200;

const empty: NoteMetadata = { tags: [], aliases: [] };

/** A tag's characters, as Obsidian allows them: letters, digits, `_`, `-`, `/` and emoji. */
const TAG_CHARACTERS = String.raw`[\p{L}\p{N}\p{M}_\-/\p{Extended_Pictographic}‍️]`;
const wholeTag = new RegExp(`^${TAG_CHARACTERS}+$`, "u");
/** `#` at the start of a line or after a space, followed by tag characters. */
const inlineTag = new RegExp(`(?<=^|\\s)#(${TAG_CHARACTERS}+)`, "gu");

/**
 * The tag a written value names, or null. A leading `#` and trailing `/` are
 * dropped; a tag made of digits alone is no tag, as in Obsidian.
 */
export function normalizeTag(value: string): string | null {
  const tag = value.trim().replace(/^#/u, "").replace(/\/+$/u, "");
  if (!tag || tag.length > MAX_TAG_LENGTH || !wholeTag.test(tag) || /^[\d/]+$/u.test(tag) || tag.startsWith("/")) return null;
  return tag;
}

/** The front matter's body, between a first line `---` and the next `---` or `...` line. */
function frontmatterBody(text: string): { body: string; end: number } | null {
  const opener = /^﻿?---[ \t]*\r?\n/u.exec(text);
  if (!opener) return null;
  const closer = /^(?:---|\.\.\.)[ \t]*$/mu;
  const rest = text.slice(opener[0].length), match = closer.exec(rest);
  if (!match) return null;
  return { body: rest.slice(0, match.index), end: opener[0].length + match.index + match[0].length };
}

/** A property's values: a list's items, or a string's comma-separated parts. */
function values(value: unknown, separators: RegExp): string[] {
  if (typeof value === "string") return value.split(separators);
  if (typeof value === "number") return [String(value)];
  if (Array.isArray(value)) return value.flatMap(item => typeof item === "string" || typeof item === "number" ? [String(item)] : []);
  return [];
}

/** The key's value, looked up the way Obsidian reads it: the plural name, then the singular. */
function property(yaml: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) if (Object.prototype.hasOwnProperty.call(yaml, key)) return yaml[key];
  return undefined;
}

/** Removes inline code spans, so a `#` inside one is no tag. */
function withoutCodeSpans(line: string): string {
  return line.replace(/(`+)(?:(?!\1)[^])*?\1/gu, match => " ".repeat(match.length));
}

/** The properties of a front matter's text; none when it is not valid YAML. */
function yamlRecord(body: string): Record<string, unknown> {
  let yaml: unknown;
  try { yaml = parse(body, { uniqueKeys: false, prettyErrors: false }); } catch { yaml = undefined; }
  return yaml && typeof yaml === "object" && !Array.isArray(yaml) ? yaml as Record<string, unknown> : {};
}

/** The properties at the top of a note, with a number as it is written: `1.10` is a version and `0012` an identifier. */
export function noteProperties(text: string): Readonly<Record<string, unknown>> {
  const frontmatter = frontmatterBody(text);
  if (!frontmatter) return {};
  try {
    const document = parseDocument(frontmatter.body, { uniqueKeys: false, prettyErrors: false });
    if (document.errors.length) return {};
    visit(document, { Scalar(_key, node) { if (typeof node.value === "number" && node.source) node.value = node.source; } });
    const yaml: unknown = document.toJS();
    return yaml && typeof yaml === "object" && !Array.isArray(yaml) ? yaml as Record<string, unknown> : {};
  } catch { return {}; }
}

/**
 * The tags and aliases a note declares: `tags` and `aliases` (or `tag` and
 * `alias`) in its front matter, and `#tags` in its text outside code. Front
 * matter that is not valid YAML declares nothing, as in Obsidian. With
 * `properties: false` only the text's tags are read.
 */
export function extractNoteMetadata(text: string, options: { properties?: boolean } = {}): NoteMetadata {
  if (!text) return empty;
  const tags = new Map<string, string>(), aliases = new Map<string, string>();
  const addTag = (value: string): void => {
    const tag = normalizeTag(value);
    if (tag && tags.size < MAX_NOTE_TAGS && !tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
  };
  const frontmatter = frontmatterBody(text);
  if (frontmatter && options.properties !== false) {
    const record = yamlRecord(frontmatter.body);
    for (const value of values(property(record, "tags", "tag"), /[,\s]+/u)) addTag(value);
    for (const value of values(property(record, "aliases", "alias"), /,/u)) {
      const alias = value.trim();
      if (alias && alias.length <= MAX_ALIAS_LENGTH && aliases.size < MAX_NOTE_ALIASES && !aliases.has(alias.toLowerCase())) {
        aliases.set(alias.toLowerCase(), alias);
      }
    }
  }
  let fence: { mark: string; length: number } | null = null;
  const body = frontmatter ? text.slice(frontmatter.end) : text;
  for (const line of body.split(/\r?\n/u)) {
    const opener = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
    if (fence) {
      if (opener && opener[1][0] === fence.mark && opener[1].length >= fence.length && !line.slice(opener[0].length).trim()) fence = null;
      continue;
    }
    if (opener) { fence = { mark: opener[1][0], length: opener[1].length }; continue; }
    if (!line.includes("#")) continue;
    for (const match of withoutCodeSpans(line).matchAll(inlineTag)) addTag(match[1]);
    if (tags.size >= MAX_NOTE_TAGS) break;
  }
  return { tags: Array.from(tags.values()), aliases: Array.from(aliases.values()) };
}
