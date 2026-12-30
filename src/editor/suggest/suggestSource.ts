import { EditorView } from "@codemirror/view";
import { SuggestRow } from "./suggestList";
import { SuggestPlace, TypedLine } from "./suggestPlace";

export interface SuggestLists {
  /** The list above the caret, its rows from top to bottom. The last one is nearest the caret. */
  readonly upper?: readonly SuggestRow[];
  /** The list below the caret. Its first row is chosen when the lists open. */
  readonly lower: readonly SuggestRow[];
}

export interface SuggestContext {
  /** The offset in the line that the lists stand at. */
  readonly from: number;
  /** The rows, at once or when the host has answered. Null when there is nothing to offer. */
  load(): SuggestLists | null | Promise<SuggestLists | null>;
}

/** One kind of thing to suggest. */
export interface SuggestSource {
  /**
   * What the caret is typing, or null when it is not this source's to complete.
   * `previous` is this source's context before the last key, while its lists are open.
   */
  context(view: EditorView, place: SuggestPlace, line: TypedLine, previous: SuggestContext | null): SuggestContext | null;
  /** What a screen reader calls each list. */
  readonly upperName: string;
  readonly lowerName: string;
}
