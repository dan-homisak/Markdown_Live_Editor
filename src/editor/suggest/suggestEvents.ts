/** On everything the suggestions put on the page: the lists and the date picker. */
export const SUGGEST_LAYER_CLASS = "mlrt-suggest-layer";

/** A press on a list belongs to the text being typed: it moves no caret, starts no selection and takes no focus. */
export function isSuggestEvent(event: Event): boolean {
  return event.target instanceof Element && event.target.closest(`.${SUGGEST_LAYER_CLASS}`) !== null;
}
