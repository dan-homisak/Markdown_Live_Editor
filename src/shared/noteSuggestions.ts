import type { NoteMetadata } from "./noteMetadata";
import { resolveWikiLinkPath, WikiNoteIndex } from "./wikiLinkResolution";

/**
 * Suggestions while typing a wikilink, a note title or a tag, ranked from the vault's
 * listing and its notes' tags and aliases. Nothing here knows about VS Code.
 */

/** Most suggestions one answer carries, the longest query, and most excluded tags. */
export const MAX_SUGGESTIONS = 50;
export const MAX_SUGGESTION_QUERY_LENGTH = 200;
export const MAX_SUGGESTION_EXCLUDES = 500;

export type SuggestionKind = "note" | "tag" | "title";

/** Where a title is to be written, for the parts of a template that depend on it. */
export interface NoteTitleRequest {
  /** The line of the document the caret is on, from 0. */
  line: number;
  /** The selected text, which the title replaces. */
  selection: string;
  /** The one template to write, by name; all of them without it. */
  template?: string;
}

/** The webview asks for what may complete a wikilink or a tag, or for the note titles. */
export interface SuggestionRequest {
  type: "requestSuggestions";
  sessionToken: string;
  requestId: number;
  kind: SuggestionKind;
  /** What has been typed of the link target or the tag. */
  query: string;
  /** Tags the note already lists, which are not offered again. */
  exclude: string[];
  /** Only with the kind `title`. */
  title?: NoteTitleRequest;
}

export interface Suggestion {
  /** What the list shows. */
  label: string;
  /** Shown after the label, quieter: a note's folder, or the note an alias names. */
  detail: string;
  /** What is written: a wikilink's target, with `|alias` for an alias, a tag, or a title. */
  insert: string;
  /** A note, another file, a note's alias, a tag, or the title of a new note. */
  type: "note" | "file" | "alias" | "tag" | "title";
  /** Where the label matched the query, as pairs of offsets: from, to, from, to. */
  matches: number[];
}

/** The answer, possibly empty; the webview drops an answer it has stopped waiting for. */
export interface SuggestionResult {
  type: "suggestions";
  requestId: number;
  items: Suggestion[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";

function isNoteTitleRequest(value: unknown): value is NoteTitleRequest {
  return isRecord(value) && Number.isSafeInteger(value.line) && (value.line as number) >= 0 &&
    typeof value.selection === "string" && value.selection.length <= MAX_SUGGESTION_QUERY_LENGTH &&
    (value.template === undefined || typeof value.template === "string" && value.template.length <= MAX_SUGGESTION_QUERY_LENGTH);
}

export function isSuggestionRequest(value: unknown): value is SuggestionRequest {
  if (!isRecord(value)) return false;
  return value.type === "requestSuggestions" && typeof value.sessionToken === "string" &&
    Number.isSafeInteger(value.requestId) && (value.requestId as number) > 0 &&
    (value.kind === "note" || value.kind === "tag" || value.kind === "title") &&
    (value.kind === "title" ? isNoteTitleRequest(value.title) : value.title === undefined) &&
    typeof value.query === "string" && value.query.length <= MAX_SUGGESTION_QUERY_LENGTH &&
    Array.isArray(value.exclude) && value.exclude.length <= MAX_SUGGESTION_EXCLUDES &&
    value.exclude.every(item => typeof item === "string" && item.length <= MAX_SUGGESTION_QUERY_LENGTH);
}

const SUGGESTION_TYPES = new Set(["note", "file", "alias", "tag", "title"]);
export function isSuggestionResult(value: unknown): value is SuggestionResult {
  if (!isRecord(value) || value.type !== "suggestions" || !Number.isSafeInteger(value.requestId) ||
      !Array.isArray(value.items) || value.items.length > MAX_SUGGESTIONS) return false;
  return value.items.every(item => isRecord(item) && typeof item.label === "string" && typeof item.detail === "string" &&
    typeof item.insert === "string" && typeof item.type === "string" && SUGGESTION_TYPES.has(item.type) &&
    Array.isArray(item.matches) && item.matches.length % 2 === 0 &&
    item.matches.every((offset, index, all) => Number.isSafeInteger(offset) && offset >= 0 &&
      offset <= (item.label as string).length && (index % 2 === 0 || offset > all[index - 1])));
}

const fold = (value: string): string => value.normalize("NFC").toLowerCase();

export interface SuggestionMatch {
  /** Higher is better: 100 the whole text, 90 its start, 80 a word's start, 70 anywhere, 60 every word, 20-40 the letters in order. */
  score: number;
  matches: number[];
}

/** Characters after which a word starts. */
const SEPARATOR = /[\s\-_./]/u;

/**
 * How well a query (already folded) matches `text`, or null. The offsets
 * are in `text`; they are left out when lowercasing changes its length.
 */
export function matchSuggestion(query: string, text: string): SuggestionMatch | null {
  if (!query) return { score: 0, matches: [] };
  const lower = text.toLowerCase(), aligned = lower.length === text.length;
  const marked = (score: number, pairs: number[]): SuggestionMatch => ({ score, matches: aligned ? pairs : [] });
  if (lower === query) return marked(100, [0, text.length]);
  if (lower.startsWith(query)) return marked(90, [0, query.length]);
  const first = lower.indexOf(query);
  for (let at = first; at > 0; at = lower.indexOf(query, at + 1)) {
    if (SEPARATOR.test(lower[at - 1])) return marked(80, [at, at + query.length]);
  }
  if (first > 0) return marked(70, [first, first + query.length]);
  const words = query.split(/\s+/u).filter(Boolean);
  if (words.length > 1) {
    const found: [number, number][] = [];
    for (const word of words) {
      const at = lower.indexOf(word);
      if (at < 0) { found.length = 0; break; }
      found.push([at, at + word.length]);
    }
    if (found.length) return marked(60, mergeRanges(found));
  }
  // The letters in order, anywhere: fewer separate runs rank higher.
  const letters = query.replace(/\s+/gu, "");
  const runs: [number, number][] = [];
  let from = 0;
  for (const letter of letters) {
    const at = lower.indexOf(letter, from);
    if (at < 0) return null;
    const last = runs[runs.length - 1];
    if (last && last[1] === at) last[1] = at + letter.length; else runs.push([at, at + letter.length]);
    from = at + letter.length;
  }
  return marked(Math.max(20, 40 - 2 * (runs.length - 1)), runs.flat());
}

function mergeRanges(ranges: [number, number][]): number[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]), merged: [number, number][] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]); else merged.push([...range]);
  }
  return merged.flat();
}

/** Files Obsidian links to besides notes: images, audio, video, PDF and canvases. */
const ATTACHMENTS = new Set(["png", "jpg", "jpeg", "gif", "bmp", "svg", "webp", "avif", "mp3", "webm", "wav", "m4a",
  "ogg", "3gp", "flac", "mp4", "ogv", "mov", "mkv", "pdf", "canvas"]);

interface Candidate {
  readonly path: string;
  readonly label: string;
  /** The label and the path folded once, for sorting. */
  readonly labelKey: string;
  readonly pathKey: string;
  readonly folder: string;
  /** The path without `.md`, folded, for a query that names a folder. */
  readonly folded: string;
  readonly note: boolean;
}

const candidatesByIndex = new WeakMap<WikiNoteIndex, Candidate[]>();

/**
 * The files a wikilink is offered for: notes and attachments, outside hidden
 * folders, whose names a wikilink can hold. Kept per listing.
 */
function candidates(index: WikiNoteIndex): Candidate[] {
  let list = candidatesByIndex.get(index);
  if (list) return list;
  list = [];
  for (const path of index.paths) {
    const slash = path.lastIndexOf("/"), name = path.slice(slash + 1), dot = name.lastIndexOf(".");
    const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
    const note = extension === "md";
    if (!note && !ATTACHMENTS.has(extension)) continue;
    if (/[[\]|#]/u.test(path) || path.split("/").some(segment => segment.startsWith("."))) continue;
    const label = (note ? name.slice(0, dot) : name).normalize("NFC");
    if (!label) continue;
    list.push({ path, label, labelKey: fold(label), pathKey: fold(path), folder: slash < 0 ? "" : path.slice(0, slash).normalize("NFC"),
      folded: fold(note ? path.slice(0, -3) : path), note });
  }
  candidatesByIndex.set(index, list);
  return list;
}

/**
 * The shortest wikilink target that names `path` from the note at
 * `sourcePath`: the name alone when it is unambiguous, otherwise as much of
 * the path as it takes. `.md` is left out.
 */
export function wikiLinkText(path: string, sourcePath: string, index: WikiNoteIndex): string {
  const note = /\.md$/iu.test(path), segments = path.split("/");
  for (let start = segments.length - 1; start >= 0; start--) {
    const written = segments.slice(start).join("/");
    for (const candidate of note ? [written.slice(0, -3), written] : [written]) {
      if (candidate && resolveWikiLinkPath(candidate, sourcePath, index) === path) return candidate.normalize("NFC");
    }
  }
  return (note ? path.slice(0, -3) : path).normalize("NFC");
}

interface Ranked {
  readonly candidate: Candidate;
  readonly score: number;
  readonly matches: number[];
  /** Set when the alias matched rather than the name. */
  readonly alias?: string;
  /** What is shown, folded, for sorting. */
  readonly key: string;
}

const compareKeys = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

function compareRanked(query: string) {
  return (a: Ranked, b: Ranked): number =>
    b.score - a.score || Number(b.candidate.note) - Number(a.candidate.note) ||
    (query ? (a.alias ?? a.candidate.label).length - (b.alias ?? b.candidate.label).length : 0) ||
    compareKeys(a.key, b.key) || compareKeys(a.alias ?? a.candidate.label, b.alias ?? b.candidate.label) ||
    compareKeys(a.candidate.pathKey, b.candidate.pathKey) || compareKeys(a.candidate.path, b.candidate.path);
}

function compareText(a: string, b: string): number {
  return compareKeys(fold(a), fold(b)) || compareKeys(a, b);
}

/** Every note by name, sorted once per listing: what an empty query shows. */
const sortedByIndex = new WeakMap<WikiNoteIndex, Ranked[]>();

/**
 * Notes and attachments for a wikilink being typed in the note at
 * `sourcePath`, best first. A note matches by its name, by its path when the
 * query names a folder, and by its aliases, each offered as its own entry
 * that writes `[[Note|Alias]]`. An empty query lists every note by name.
 */
export function suggestNotes(query: string, sourcePath: string, index: WikiNoteIndex,
    metadata?: ReadonlyMap<string, NoteMetadata>, limit = MAX_SUGGESTIONS): Suggestion[] {
  const wanted = fold(query.trim()), list = candidates(index);
  let ranked: Ranked[] = [];
  if (!wanted) {
    let sorted = sortedByIndex.get(index);
    if (!sorted) {
      sorted = list.map(candidate => ({ candidate, score: 0, matches: [], key: candidate.labelKey })).sort(compareRanked(""));
      sortedByIndex.set(index, sorted);
    }
    ranked = sorted;
  } else {
    for (const candidate of list) {
      const byName = matchSuggestion(wanted, candidate.label);
      if (byName) { ranked.push({ candidate, score: byName.score, matches: byName.matches, key: candidate.labelKey }); continue; }
      const byPath = matchSuggestion(wanted, candidate.folded);
      if (byPath) ranked.push({ candidate, score: byPath.score >= 60 ? 50 : 15, matches: [], key: candidate.labelKey });
    }
    if (metadata) {
      const byPath = new Map(list.map(candidate => [candidate.path, candidate]));
      for (const [path, note] of metadata) {
        const candidate = note.aliases.length ? byPath.get(path) : undefined;
        if (!candidate) continue;
        for (const alias of note.aliases) {
          // A bracket or a line break would end or break the link.
          if (/[[\]\r\n]/u.test(alias)) continue;
          const match = matchSuggestion(wanted, alias);
          if (match) ranked.push({ candidate, alias, score: match.score - 3, matches: match.matches, key: fold(alias) });
        }
      }
    }
    ranked.sort(compareRanked(wanted));
  }
  return ranked.slice(0, limit).map(({ candidate, alias, matches }) => {
    const target = wikiLinkText(candidate.path, sourcePath, index);
    return alias
      ? { label: alias, detail: candidate.label, insert: `${target}|${alias}`, type: "alias", matches }
      : { label: candidate.label, detail: candidate.folder, insert: target, type: candidate.note ? "note" : "file", matches };
  });
}

/** A tag in the vault and how many notes use it. */
export interface TagUse {
  readonly name: string;
  readonly count: number;
}

/** Counts each tag once per note, in its most used spelling. */
export function countTags(notes: Iterable<NoteMetadata>): TagUse[] {
  const byTag = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const note of notes) for (const tag of note.tags) {
    const key = fold(tag);
    let entry = byTag.get(key);
    if (!entry) byTag.set(key, entry = { count: 0, spellings: new Map() });
    entry.count++;
    entry.spellings.set(tag, (entry.spellings.get(tag) ?? 0) + 1);
  }
  return Array.from(byTag.values(), entry => {
    let name = "", most = 0;
    for (const [spelling, uses] of entry.spellings) if (uses > most || uses === most && spelling < name) { name = spelling; most = uses; }
    return { name, count: entry.count };
  });
}

/**
 * The folder's tags with one note's tags as counted replaced by the ones
 * it has now: the note being edited, whose text has moved on since it was
 * read and whose properties are listed or being typed.
 */
export function replaceNoteTags(tags: readonly TagUse[], counted: readonly string[], now: readonly string[]): TagUse[] {
  const byKey = new Map(tags.map(tag => [fold(tag.name), { ...tag }]));
  for (const tag of new Set(counted.map(fold))) {
    const entry = byKey.get(tag);
    if (entry && --entry.count <= 0) byKey.delete(tag);
  }
  for (const tag of now) {
    const key = fold(tag), entry = byKey.get(key);
    if (entry) entry.count++; else byKey.set(key, { name: tag, count: 1 });
  }
  return Array.from(byKey.values());
}

/**
 * Tags for a tag being typed, best first, without the ones the note
 * already lists. A query matches a tag's start, the start of a part after
 * `/`, or its letters in order; among equals the most used tag comes first.
 */
export function suggestTags(query: string, tags: readonly TagUse[], exclude: readonly string[] = [],
    limit = MAX_SUGGESTIONS): Suggestion[] {
  const wanted = fold(query.trim().replace(/^#/u, "")), skip = new Set(exclude.map(tag => fold(tag.trim().replace(/^#/u, ""))));
  const ranked: { tag: TagUse; score: number; matches: number[] }[] = [];
  for (const tag of tags) {
    if (skip.has(fold(tag.name))) continue;
    const match = matchSuggestion(wanted, tag.name);
    if (match) ranked.push({ tag, score: match.score, matches: match.matches });
  }
  ranked.sort((a, b) => b.score - a.score || b.tag.count - a.tag.count || compareText(a.tag.name, b.tag.name));
  return ranked.slice(0, limit).map(({ tag, matches }) => ({ label: tag.name, detail: "", insert: tag.name, type: "tag", matches }));
}
