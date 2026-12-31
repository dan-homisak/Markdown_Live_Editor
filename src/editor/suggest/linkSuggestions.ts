import { EditorView } from "@codemirror/view";
import { linkContext, planLinkCompletion, planLinkFinish, planTitleInsert } from "../../shared/inlineSuggestions";
import { MAX_SUGGESTION_QUERY_LENGTH, NoteTitleRequest, Suggestion } from "../../shared/noteSuggestions";
import { SuggestRow } from "./suggestList";
import { SuggestPlace } from "./suggestPlace";
import { SuggestContext, SuggestSource } from "./suggestSource";
import { suggestionProviderFacet } from "./suggestionProvider";

/** The titles offered for a link, asked for once: a date or a random part must not change while it is read. */
const titlesOf = new WeakMap<SuggestContext, Promise<readonly SuggestRow[]>>();

/** The link that last got its title from a template, and what it said then. */
const titledLinks = new WeakMap<EditorView, { readonly key: string; readonly query: string }>();

/** Notes, other files and aliases after `[[`, and above them the titles for a new note. */
export const linkSuggestions: SuggestSource = {
  context(view, place, line, previous) {
    const provider = view.state.facet(suggestionProviderFacet), link = provider && linkContext(line.text, line.caret, place.cell);
    if (!provider || !link || place.inCode(line.caret)) return null;
    const titles = (previous?.from === link.from ? titlesOf.get(previous) : undefined) ??
      provider("title", "", [], titleRequest(place)).then(items => (items ?? []).map(item => titleRow(view, item)));
    const titled = titledLinks.get(view);
    const fresh = titled?.key === place.key(link.from) && link.query.startsWith(titled.query);
    const context: SuggestContext = { from: link.from, load: async () => {
      const [items, upper] = await Promise.all([provider("note", link.query, []), titles]);
      const notes = items ?? [], name = link.query.trim();
      const isNew = name && !names(notes, name) && (fresh || !notes.length);
      // The first template of the settings is nearest the caret, one Up away.
      return { upper: [...upper].reverse(), lower: [...(isNew ? [newNoteRow(name)] : []), ...notes.map(noteRow)] };
    } };
    titlesOf.set(context, titles);
    return context;
  },
  lowerName: "Notes",
  upperName: "Note titles",
};

/** What a template may need to know of the place it is written at. */
export function titleRequest(place: SuggestPlace, template?: string): NoteTitleRequest {
  const selected = place.selected();
  return { line: place.documentLine(), selection: selected?.text.slice(selected.from, selected.to).slice(0, MAX_SUGGESTION_QUERY_LENGTH) ?? "", template };
}

/** Remembers the link at the caret as one that is being given a new note's title. */
export function linkTitled(view: EditorView, place: SuggestPlace): void {
  const line = place.line(), link = line && linkContext(line.text, line.caret, place.cell);
  if (link) titledLinks.set(view, { key: place.key(link.from), query: link.query.trimEnd() });
}

/** Whether one of the notes is called exactly this, by its name, its path or its alias. */
function names(notes: readonly Suggestion[], written: string): boolean {
  const fold = (value: string): string => value.normalize("NFC").toLowerCase(), wanted = fold(written);
  return notes.some(note => fold(note.label) === wanted || note.type !== "alias" && fold(`${note.detail}/${note.label}`) === wanted);
}

function noteRow(item: Suggestion): SuggestRow {
  return { type: item.type, label: item.label, detail: item.detail, writes: "label", matches: item.matches,
    choose(place) {
      const line = place.line(), plan = line && planLinkCompletion(line.text, line.caret, item.insert, place.cell);
      if (plan) place.write(plan, "input.complete");
      return "close";
    } };
}

/** The link as it was typed, for a note that does not exist yet. */
function newNoteRow(name: string): SuggestRow {
  return { type: "new", label: name, detail: "New note", writes: "label", matches: [],
    choose(place) {
      const line = place.line(), plan = line && planLinkFinish(line.text, line.caret, place.cell);
      if (plan) place.write(plan, "input.complete");
      return "close";
    } };
}

/** A template by name, with the title it writes. More can be typed after it. */
function titleRow(view: EditorView, item: Suggestion): SuggestRow {
  return { type: "title", label: item.label, detail: item.insert.trim(), writes: "detail", matches: [],
    choose(place) {
      const line = place.line(), plan = line && planTitleInsert(line.text, line.caret, line.caret, item.insert);
      if (!plan) return "close";
      place.write(plan, "input.complete");
      linkTitled(view, place);
      return "more";
    } };
}
