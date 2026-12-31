/** What the page, the host and the proofing worker say to each other about spelling and grammar. */
export type ProofingKind = "spelling" | "grammar";
export const PROOFING_DIALECTS = ["american", "british", "canadian", "australian", "indian"] as const;
export type ProofingDialect = typeof PROOFING_DIALECTS[number];

/** What counts as an issue. Everything the answer for a text depends on, besides the text. */
export interface ProofingRules {
  readonly spelling: boolean;
  readonly grammar: boolean;
  readonly style: boolean;
  readonly dialect: ProofingDialect;
  readonly customWords: readonly string[];
  readonly disabledRules: readonly string[];
}

export interface ProseQuery {
  readonly text: string;
  /** Not a whole sentence: nothing asks for a capital. */
  readonly fragment: boolean;
}

export interface ProseIssue {
  readonly from: number;
  readonly to: number;
  readonly kind: ProofingKind;
  /** The engine's name for what it noticed, which `disabledRules` takes. */
  readonly rule: string;
  readonly message: string;
  /** What the range can become, best first. Empty text removes it. */
  readonly suggestions: readonly string[];
}

export const MAX_SUGGESTIONS = 5;
/** Texts in one question from the page, and their length together. */
export const MAX_QUERIES = 200;
export const MAX_QUERY_TEXT = 200_000;
