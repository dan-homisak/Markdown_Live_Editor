import { Extension, Facet } from "@codemirror/state";
import { InlineSuggestionOptions } from "../../shared/inlineSuggestionOptions";
import { NoteTitleRequest, Suggestion, SuggestionKind } from "../../shared/noteSuggestions";

/** Asks for suggestions; null when there is no answer. Only the host can see the folder. */
export type MarkdownSuggestionProvider =
  (kind: SuggestionKind, query: string, exclude: readonly string[], title?: NoteTitleRequest) => Promise<readonly Suggestion[] | null>;

export const suggestionProviderFacet = Facet.define<MarkdownSuggestionProvider | null, MarkdownSuggestionProvider | null>({
  combine: values => values.find(value => value !== null) ?? null,
});

/** The settings for titles and dates; null while Markdown rendering is off. */
export const inlineSuggestionOptions = Facet.define<InlineSuggestionOptions | null, InlineSuggestionOptions | null>({
  combine: values => values.find(value => value !== null) ?? null,
});

/** The source of note and tag suggestions for this editor. Without one, links and tags get no list. */
export function markdownSuggestionProvider(provider: MarkdownSuggestionProvider | null): Extension {
  return suggestionProviderFacet.of(provider);
}
