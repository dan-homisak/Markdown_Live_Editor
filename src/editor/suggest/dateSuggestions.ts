import { dateTriggerContext, planDateInsert } from "../../shared/inlineSuggestions";
import { DateSettings, DateSuggestion, dateText, keptWords, suggestDates } from "../../shared/dateSuggestions";
import { SuggestRow } from "./suggestList";
import { SuggestSource } from "./suggestSource";
import { inlineSuggestionOptions } from "./suggestionProvider";

/** Dates after the trigger: `@tomorrow`, `@next friday`, `@time:+15 minutes`. */
export const dateSuggestions: SuggestSource = {
  context(view, place, line) {
    const settings = view.state.facet(inlineSuggestionOptions)?.dates;
    const typed = settings?.enabled ? dateTriggerContext(line.text, line.caret, settings.trigger) : null;
    if (!settings || !typed || place.inCode(line.caret)) return null;
    return { from: typed.from, load: () =>
      ({ lower: suggestDates(typed.query, settings, new Date()).map(item => dateRow(item, typed.query, settings)) }) };
  },
  lowerName: "Dates",
  upperName: "",
};

function dateRow(item: DateSuggestion, typed: string, settings: DateSettings): SuggestRow {
  const { kind, label, detail, matches, value } = item;
  return { type: kind, label, detail, writes: "detail", matches,
    choose(place, keepWords) {
      // The picker writes over the trigger itself, once a date is picked.
      if (kind === "pick" || !value) return "pick";
      // A time is written as the list shows it, without a link.
      const text = kind === "time" ? detail : dateText(value, settings, { alias: keepWords ? keptWords(label, typed) : undefined, cell: place.cell });
      const line = place.line(), plan = line && planDateInsert(line.text, line.caret, settings.trigger, text);
      if (plan) place.write(plan, "input.complete");
      return "close";
    } };
}
