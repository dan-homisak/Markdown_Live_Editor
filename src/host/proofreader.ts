import type { Dialect, Lint, LintConfig, LocalLinter } from "harper.js" with { "resolution-mode": "import" };
import { MAX_SUGGESTIONS, ProofingDialect, ProofingKind, ProofingRules, ProseIssue, ProseQuery } from "../shared/proofing";
import { letterSwaps, rankSpellings } from "./proofingRanking";

const DIALECTS: Record<ProofingDialect, Dialect> = { american: 0, british: 1, australian: 2, canadian: 3, indian: 4 };

/** Advice about how to write, not mistakes: only with `style` on. */
const STYLE_KINDS = new Set(["Style", "Formatting", "Readability", "Redundancy", "Enhancement", "Regionalism"]);
const STYLE_RULES = new RegExp(`^(?:${["Expand.*", "Redundant.*", "Avoid.*", "BoringWords", "CompoundNouns", "CondenseAllThe", "Dashes", "DiscourseMarkers",
  "EllipsisLength", "LongSentences", "NoFrenchSpaces", "NoOxfordComma", "OxfordComma", "PhrasalVerbAsCompoundNoun", "QuoteSpacing", "Spaces",
  "SpelledNumbers", "UseEllipsisCharacter", "UseTitleCase",
  // Mistakes in name, but on careful technical prose nearly every one of them is a false alarm.
  "DoubleClick", "MassNouns", "MissingPreposition", "MissingTo", "OutOfDate", "SingleBe", "WrongNegative"].join("|")})$`, "u");
/** Always off: it takes a misspelled word for two words, and hides the word that was meant. */
const HARMFUL_RULES = ["SplitWords"];
const CACHED_TEXTS = 4000;

/** Checks plain text with the engine and answers in the editor's terms. One question at a time. */
export class Proofreader {
  private rules: ProofingRules | undefined;
  private rulesKey = "";
  private words = new Set<string>();
  private readonly cache = new Map<string, readonly ProseIssue[]>();

  public constructor(private readonly engine: LocalLinter) {}

  public async configure(rules: ProofingRules): Promise<void> {
    const key = JSON.stringify(rules);
    if (key === this.rulesKey) return;
    if (rules.dialect !== (this.rules?.dialect ?? "american")) await this.engine.setDialect(DIALECTS[rules.dialect]);
    const config: LintConfig = {};
    for (const rule of Object.keys(await this.engine.getLintConfig())) {
      const off = HARMFUL_RULES.includes(rule) || rules.disabledRules.includes(rule) || !rules.style && STYLE_RULES.test(rule);
      config[rule] = off ? false : null;
    }
    await this.engine.setLintConfig(config);
    this.words = new Set(rules.customWords.map(word => word.trim()).filter(Boolean));
    await this.engine.clearWords();
    // The engine takes a word as it is written, so what belongs to it is a word of its own.
    if (this.words.size > 0) await this.engine.importWords([...this.words].flatMap(word => [word, `${word}'s`, `${word}’s`]));
    this.cache.clear();
    this.rules = rules;
    this.rulesKey = key;
  }

  public async check(query: ProseQuery): Promise<readonly ProseIssue[]> {
    const key = `${query.fragment ? "f" : "s"}${query.text}`, known = this.cache.get(key);
    if (known) {
      this.cache.delete(key);
      this.cache.set(key, known);
      return known;
    }
    const issues = await this.read(query);
    this.cache.set(key, issues);
    if (this.cache.size > CACHED_TEXTS) this.cache.delete(this.cache.keys().next().value!);
    return issues;
  }

  private async read({ text, fragment }: ProseQuery): Promise<readonly ProseIssue[]> {
    const { rules } = this, found: ProseIssue[] = [];
    if (!rules || !rules.spelling && !rules.grammar && !rules.style) return found;
    for (const [rule, lints] of Object.entries(await this.engine.organizedLints(text, { language: "markdown" }))) for (const lint of lints) {
      const issue = this.issue(text, fragment, rule, lint, rules);
      lint.free();
      if (issue) found.push(issue);
    }
    // One underline to a place. A misspelled word is the reason for whatever else is said about it.
    found.sort((a, b) => Number(b.kind === "spelling") - Number(a.kind === "spelling") || a.from - b.from || b.to - a.to);
    const kept: ProseIssue[] = [];
    for (const issue of found) if (!kept.some(other => other.from < issue.to && issue.from < other.to)) kept.push(issue);
    kept.sort((a, b) => a.from - b.from);
    return Promise.all(kept.map(issue => this.withSpellings(text, issue)));
  }

  private issue(text: string, fragment: boolean, rule: string, lint: Lint, rules: ProofingRules): ProseIssue | null {
    const { start: from, end: to } = lint.span(), problem = text.slice(from, to), engineKind = lint.lint_kind();
    if (from >= to || problem !== lint.get_problem_text()) return null;
    const kind: ProofingKind = engineKind === "Spelling" || engineKind === "Typo" ? "spelling" : "grammar";
    if (kind === "spelling" ? !rules.spelling : STYLE_KINDS.has(engineKind) || STYLE_RULES.test(rule) ? !rules.style : !rules.grammar) return null;
    if (kind === "spelling" && this.isName(problem)) return null;
    // A unit after its number, as in 0.5 px.
    if (/^\p{L}{1,2}(?!\p{L})/u.test(problem) && /\p{N}\s?$/u.test(text.slice(Math.max(0, from - 2), from))) return null;
    if (fragment && rule === "SentenceCapitalization") return null;
    const suggestions = new Set<string>();
    for (const suggestion of lint.suggestions()) {
      const replacement = suggestion.get_replacement_text(), change = suggestion.kind();
      const result = change === 1 ? "" : change === 2 ? problem + replacement : replacement;
      suggestion.free();
      if (result.trimEnd() !== problem) suggestions.add(/\s$/u.test(problem) ? result : result.trimEnd());
    }
    return { from, to, kind, rule, message: lint.message(), suggestions: [...suggestions].slice(0, MAX_SUGGESTIONS) };
  }

  /** Words that are written so on purpose: NASA, x86, and what the writer added. */
  private isName(word: string): boolean {
    return !/\p{Ll}/u.test(word.replace(/['’]s$/u, "")) || /\p{N}/u.test(word) || this.words.has(word) || this.words.has(word.replace(/['’]s$/u, ""));
  }

  /** The engine does not think of two letters that changed places, so it is asked about those words. */
  private async withSpellings(text: string, issue: ProseIssue): Promise<ProseIssue> {
    const word = text.slice(issue.from, issue.to);
    if (issue.kind !== "spelling" || /\s/u.test(word)) return issue;
    const swaps = letterSwaps(word), wrong = new Set<string>();
    if (swaps.length > 0) for (const lint of await this.engine.lint(swaps.join("\n\n"), { language: "plaintext" })) {
      if (/^(?:Spelling|Typo)$/u.test(lint.lint_kind())) wrong.add(lint.get_problem_text());
      lint.free();
    }
    return { ...issue, suggestions: rankSpellings(word, [...issue.suggestions, ...swaps.filter(swap => !wrong.has(swap))]).slice(0, MAX_SUGGESTIONS) };
  }
}
