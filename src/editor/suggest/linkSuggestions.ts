import { linkContext, planLinkCompletion } from "../../shared/inlineSuggestions";
import { Suggestion } from "../../shared/noteSuggestions";
import { SuggestRow } from "./suggestList";
import { SuggestSource } from "./suggestSource";
import { suggestionProviderFacet } from "./suggestionProvider";

/** Notes, other files and aliases after `[[`. */
export const linkSuggestions: SuggestSource = {
  context(view, place, line) {
    const provider = view.state.facet(suggestionProviderFacet), link = provider && linkContext(line.text, line.caret, place.cell);
    if (!provider || !link || place.inCode(line.caret)) return null;
    return { from: link.from, load: async () => {
      const items = await provider("note", link.query, []);
      return { lower: (items ?? []).map(item => noteRow(item)) };
    } };
  },
  lowerName: "Notes",
  upperName: "Note titles",
};

function noteRow(item: Suggestion): SuggestRow {
  return { type: item.type, label: item.label, detail: item.detail, matches: item.matches,
    choose(place) {
      const line = place.line(), plan = line && planLinkCompletion(line.text, line.caret, item.insert, place.cell);
      if (plan) place.write(plan, "input.complete");
      return false;
    } };
}
