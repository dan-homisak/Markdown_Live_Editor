import { Extension, Facet } from "@codemirror/state";
import { Suggestion, SuggestionKind } from "../../shared/noteSuggestions";

/** Asks for suggestions; null when there is no answer. Only the host can see the folder. */
export type MarkdownSuggestionProvider =
  (kind: SuggestionKind, query: string, exclude: readonly string[]) => Promise<readonly Suggestion[] | null>;

export const suggestionProviderFacet = Facet.define<MarkdownSuggestionProvider | null, MarkdownSuggestionProvider | null>({
  combine: values => values.find(value => value !== null) ?? null,
});

/** The source of note and tag suggestions for this editor. Without one, links and tags get no list. */
export function markdownSuggestionProvider(provider: MarkdownSuggestionProvider | null): Extension {
  return suggestionProviderFacet.of(provider);
}
