import { MAX_DATE_PHRASE_LENGTH } from "./naturalDates";
import { MAX_SUGGESTION_QUERY_LENGTH } from "./noteSuggestions";

/**
 * What typing a wikilink, a note title or a date does to one line of text,
 * from the line and the caret alone. The same rules serve the document's text
 * and a table cell; `cell` marks the one difference, that a pipe inside a
 * table is written `\|`. Whether the caret is in code is for the caller to
 * know. A plan that is null leaves the key to do what it always does.
 */

export interface TextEdit { readonly from: number; readonly to: number; readonly insert: string }

export interface InlinePlan {
  /** In the order of the text, without overlaps. */
  readonly edits: readonly TextEdit[];
  /** Where the caret goes, in the text as it is afterwards. */
  readonly caret: number;
}

export function applyInlinePlan(text: string, plan: InlinePlan): string {
  let result = "", at = 0;
  for (const edit of plan.edits) { result += text.slice(at, edit.from) + edit.insert; at = edit.to; }
  return result + text.slice(at);
}

export interface LinkContext {
  /** Just after `[[`. */
  readonly from: number;
  /** Where the link's target ends: before its label, its heading or `]]`, or the caret when the link is not closed. */
  readonly to: number;
  /** What has been typed of the target. */
  readonly query: string;
  /** Where the link's closing `]]` starts, or -1 when it has none on this line. */
  readonly closer: number;
}

/**
 * The wikilink target the caret is typing, or null: after `[[`, with no `]`,
 * `[`, `|` or `#` between it and the caret.
 */
export function linkContext(text: string, caret: number, cell = false): LinkContext | null {
  const before = text.slice(0, caret), open = before.lastIndexOf("[[");
  if (open < 0 || before[open - 1] === "\\") return null;
  const query = before.slice(open + 2);
  if (/[[\]|#]/u.test(query) || query.length > MAX_SUGGESTION_QUERY_LENGTH) return null;
  const after = text.slice(caret), close = after.indexOf("]]"), next = after.indexOf("[[");
  const closer = close >= 0 && (next < 0 || next > close) && !after.slice(0, close).includes("[") ? caret + close : -1;
  const end = closer < 0 ? 0 : after.slice(0, close).search(cell ? /\\?\||#/u : /[|#]/u);
  return { from: open + 2, to: closer < 0 ? caret : caret + (end < 0 ? close : end), query, closer };
}

/**
 * Typing the second `[` of `[[` writes `]]` after the caret in the same
 * step, so one Undo removes all of it. Only where the link would end
 * anyway: at the end of the line, or before a space or closing punctuation.
 */
export function planLinkOpen(text: string, caret: number): InlinePlan | null {
  const before = text.slice(0, caret), after = text.slice(caret);
  if (!before.endsWith("[") || before.endsWith("[[") || before.endsWith("\\[")) return null;
  if (after && !/^[\s)\]}>.,;:!?]/u.test(after)) return null;
  const present = /^\]{0,2}/u.exec(after)![0].length;
  return { edits: [{ from: caret, to: caret, insert: `[${"]".repeat(2 - present)}` }], caret: caret + 1 };
}

/** Typing `]` before a wikilink's own `]` steps over it instead of adding one. */
export function planLinkCloseOvertype(text: string, caret: number): InlinePlan | null {
  const before = text.slice(0, caret);
  if (text[caret] !== "]" || !/\[\[[^[\]\n]*\]?$/u.test(before)) return null;
  if (before.endsWith("]") && text[caret + 1] === "]") return null;
  return { edits: [], caret: caret + 1 };
}

/** Backspace in an empty `[[]]` takes back what typing the second `[` added. */
export function planLinkBackspace(text: string, caret: number): InlinePlan | null {
  const before = text.slice(0, caret), after = text.slice(caret);
  if (!before.endsWith("[[") || before.endsWith("[[[") || before.endsWith("\\[[") || !after.startsWith("]]") || after.startsWith("]]]")) return null;
  return { edits: [{ from: caret - 1, to: caret + 2, insert: "" }], caret: caret - 1 };
}

/** Where a caret at `position` of the old text is afterwards, behind anything inserted there. */
function mapped(edits: readonly TextEdit[], position: number): number {
  let shift = 0;
  for (const edit of edits) if (edit.to <= position) shift += edit.insert.length - (edit.to - edit.from);
  return position + shift;
}

/**
 * Writes a chosen note into the link being typed and puts the caret after
 * its `]]`, adding the `]]` when the link has none. A label the link
 * already has is kept, and an alias then adds none.
 */
export function planLinkCompletion(text: string, caret: number, insert: string, cell = false): InlinePlan | null {
  const link = linkContext(text, caret, cell);
  if (!link) return null;
  const bar = insert.indexOf("|"), target = bar < 0 ? insert : insert.slice(0, bar);
  const alias = bar < 0 ? "" : cell ? insert.slice(bar).replace(/\|/gu, "\\|") : insert.slice(bar);
  if (link.closer < 0) {
    const written = `${target}${alias}]]`;
    return { edits: [{ from: link.from, to: link.to, insert: written }], caret: link.from + written.length };
  }
  const labelled = text.slice(link.to, link.closer).includes("|");
  const edits = [{ from: link.from, to: link.to, insert: target }, ...(alias && !labelled ? [{ from: link.closer, to: link.closer, insert: alias }] : [])];
  return { edits, caret: mapped(edits, link.closer + 2) };
}

/** Ends the link being typed as it stands: the caret goes after its `]]`. */
export function planLinkFinish(text: string, caret: number, cell = false): InlinePlan | null {
  const link = linkContext(text, caret, cell);
  if (!link || !text.slice(link.from, link.to).trim()) return null;
  // The space a title ends with, for more to be typed, does not belong to the note's name.
  const end = link.from + text.slice(link.from, link.to).trimEnd().length;
  const edits: TextEdit[] = end < link.to || link.closer < 0 ? [{ from: end, to: link.to, insert: link.closer < 0 ? "]]" : "" }] : [];
  return { edits, caret: link.closer < 0 ? end + 2 : mapped(edits, link.closer + 2) };
}

/** Whether `caret` is after a `[[` that no `]]` has closed: in a target, a heading or a label. */
function insideLink(text: string, caret: number): boolean {
  const before = text.slice(0, caret), open = before.lastIndexOf("[[");
  return open >= 0 && before[open - 1] !== "\\" && before.indexOf("]]", open) < 0 && text.indexOf("]]", caret) >= 0;
}

/**
 * Puts a title in place of `from`..`to` and leaves the caret after it, still
 * inside the link. Outside a link it brings one along. Null in a link's
 * heading or label, where a title has no place.
 */
export function planTitleInsert(text: string, from: number, to: number, title: string): InlinePlan | null {
  const inside = linkContext(text, from);
  if (inside && to <= inside.to) return { edits: [{ from, to, insert: title }], caret: from + title.length };
  if (inside || insideLink(text, from)) return null;
  return { edits: [{ from, to, insert: `[[${title}]]` }], caret: from + 2 + title.length };
}

/** The line of a selection, and where the selection starts and ends in it. */
export interface LineSelection { readonly text: string; readonly from: number; readonly to: number }

/**
 * Puts a title that was asked for at `asked` into the line as it is `now`. What
 * was typed at that place in between goes behind the title, as it would have
 * without the wait. After any other change the title goes where the caret is.
 */
export function planLateTitle(asked: LineSelection, now: LineSelection, title: string): InlinePlan | null {
  const before = asked.text.slice(0, asked.from), after = asked.text.slice(asked.to), typedTo = now.text.length - after.length;
  if (now.from === now.to && now.from === typedTo && typedTo >= asked.from && now.text.startsWith(before) && now.text.endsWith(after)) {
    return planTitleInsert(now.text, asked.from, typedTo, title + now.text.slice(asked.from, typedTo));
  }
  return planTitleInsert(now.text, now.from, now.to, title);
}

export interface DateContext {
  /** Where the trigger starts. */
  readonly from: number;
  readonly to: number;
  /** What has been typed after the trigger. */
  readonly query: string;
}

/**
 * The date phrase being typed after `trigger`, or null. A trigger right after
 * a letter, a digit, a backtick, a dot or a slash is part of an address or of
 * code, and a wikilink has its own list.
 */
export function dateTriggerContext(text: string, caret: number, trigger: string): DateContext | null {
  if (!trigger) return null;
  const before = text.slice(0, caret), from = before.lastIndexOf(trigger);
  if (from < 0) return null;
  const query = before.slice(from + trigger.length);
  if (/^\s/u.test(query) || query.length > MAX_DATE_PHRASE_LENGTH || /[[\]|`]/u.test(query)) return null;
  const previous = before.slice(0, from);
  if (previous && (/[\p{L}\p{N}`_./\\]$/u.test(previous) || previous.endsWith(trigger))) return null;
  return insideLink(text, from) || linkContext(text, from) ? null : { from, to: caret, query };
}

/** Writes a date over the trigger and the phrase after it. */
export function planDateInsert(text: string, caret: number, trigger: string, insert: string): InlinePlan | null {
  const context = dateTriggerContext(text, caret, trigger);
  return context && { edits: [{ from: context.from, to: context.to, insert }], caret: context.from + insert.length };
}
