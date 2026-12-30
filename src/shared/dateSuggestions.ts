import { formatDate, MONTHS, WEEKDAYS } from "./dateFormat";
import { NaturalDate, parseNaturalDate } from "./naturalDates";

/** The dates offered while typing after the trigger, and how a date is written. */

export interface DateSettings {
  readonly enabled: boolean;
  /** Opens the list; empty turns it off. */
  readonly trigger: string;
  readonly format: string;
  readonly timeFormat: string;
  /** Between a date and a time. */
  readonly separator: string;
  /** Write the time as well when the phrase names one. */
  readonly appendTime: boolean;
  /** 0 is Sunday. */
  readonly weekStart: number;
  /** Write dates as wikilinks. */
  readonly link: boolean;
  /** What a date with a time links to: a note of its own, or the note of the day. */
  readonly timeNote: "own" | "day";
  /** The name of a time's own note. */
  readonly timeNoteFormat: string;
  /** The folder a date's link names; empty names none. */
  readonly linkFolder: string;
  /** The format of a link's label; empty gives it none. */
  readonly linkAlias: string;
  readonly suggestions: readonly string[];
  readonly showDatePicker: boolean;
}

export const DEFAULT_DATE_SETTINGS: DateSettings = {
  enabled: true, trigger: "@", format: "YYYY-MM-DD", timeFormat: "HH:mm", separator: " ", appendTime: true, weekStart: 0,
  link: false, timeNote: "own", timeNoteFormat: "YYYY-MM-DD HH-mm", linkFolder: "", linkAlias: "", suggestions: ["Now", "Today", "Yesterday", "Tomorrow", "In 1 hour", "1 hour ago"], showDatePicker: true,
};
const MAX_CUSTOM_SUGGESTIONS = 50;

/** Reads the settings from either side of the message channel; what makes no sense becomes the default. */
export function normalizeDateSettings(value: unknown): DateSettings {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {}, base = DEFAULT_DATE_SETTINGS;
  const flag = (key: keyof DateSettings): boolean => typeof record[key] === "boolean" ? record[key] as boolean : base[key] as boolean;
  const text = (key: keyof DateSettings): string => typeof record[key] === "string" ? (record[key] as string).slice(0, 200) : base[key] as string;
  const filled = (key: keyof DateSettings): string => text(key).trim() ? text(key) : base[key] as string;
  const weekday = typeof record.weekStart === "string" ? WEEKDAYS.findIndex(name => name.toLowerCase() === (record.weekStart as string).toLowerCase()) : record.weekStart;
  return {
    enabled: flag("enabled"), trigger: text("trigger").trim(), format: filled("format"), timeFormat: filled("timeFormat"),
    separator: text("separator") || base.separator, appendTime: flag("appendTime"),
    weekStart: Number.isInteger(weekday) && (weekday as number) >= 0 && (weekday as number) < 7 ? weekday as number : base.weekStart,
    link: flag("link"), timeNote: record.timeNote === "day" ? "day" : base.timeNote, timeNoteFormat: filled("timeNoteFormat"), linkFolder: text("linkFolder").trim(), linkAlias: text("linkAlias").trim(),
    suggestions: Array.isArray(record.suggestions)
      ? record.suggestions.filter((item): item is string => typeof item === "string" && !!item.trim()).map(item => item.trim()).slice(0, MAX_CUSTOM_SUGGESTIONS)
      : base.suggestions,
    showDatePicker: flag("showDatePicker"),
  };
}

export interface DateSuggestion {
  readonly kind: "date" | "time" | "pick";
  readonly label: string;
  /** What will be read in the text: the date, with its time when it has one. */
  readonly detail: string;
  /** Where the label matched, as pairs of offsets. */
  readonly matches: readonly number[];
  readonly value?: NaturalDate;
}

export const PICK_LABEL = "Pick a date…";
const MAX_DATE_SUGGESTIONS = 12;
const TIMES = ["now", "+15 minutes", "+1 hour", "-15 minutes", "-1 hour"];
const PERIODS = ["week", "month", "quarter", "year"];

/** Phrases worth completing, in the order they are offered. */
const PHRASES: readonly string[] = [
  "Today", "Tomorrow", "Yesterday", "Now", ...WEEKDAYS,
  ...["Next", "Last", "This"].flatMap(word => [...PERIODS, ...WEEKDAYS].map(name => `${word} ${name}`)),
  ...MONTHS.flatMap(month => [month, `Mid ${month}`, `End of ${month}`, `Start of ${month}`]),
  ...["End", "Start"].flatMap(edge => PERIODS.flatMap(period => [`${edge} of ${period}`, `${edge} of next ${period}`])), "Christmas",
];

/** "5", "in 5", "5 d": the steps ahead and back that begin that way. */
function steps(query: string): string[] {
  const match = /^(in )?(\d{1,4})(?: |$)/u.exec(query);
  if (!match) return [];
  const unit = (name: string): string => `${match[2]} ${name}${Number(match[2]) === 1 ? "" : "s"}`;
  const ahead = ["minute", "hour", "day", "week", "month", "year"].map(name => `In ${unit(name)}`);
  const back = ["day", "week", "month", "year"].map(name => `${unit(name)} ago`);
  const begins = `${match[1] ? "" : "in "}${query}`;
  return [...ahead.filter(label => label.toLowerCase().startsWith(begins)), ...match[1] ? [] : back.filter(label => label.startsWith(query))];
}

/** How a date reads in the text, without a link. */
export function plainDate(value: NaturalDate, settings: DateSettings): string {
  const day = formatDate(value.date, settings.format, settings.weekStart);
  return value.hasTime && settings.appendTime ? `${day}${settings.separator}${formatDate(value.date, settings.timeFormat, settings.weekStart)}` : day;
}

/**
 * What to offer for the text typed after the trigger, best first. Nothing
 * when the text neither begins a known phrase nor is a date, so that a name
 * or an address after the trigger is left alone.
 */
export function suggestDates(typed: string, settings: DateSettings, now: Date): DateSuggestion[] {
  const query = typed.trimEnd().replace(/\s+/gu, " ").toLowerCase(), options = { now, weekStart: settings.weekStart };
  if (/^time/u.test(query)) {
    const written = query.replace(/^time:? ?/u, ""), known = TIMES.filter(time => `time:${time}`.startsWith(query));
    return (known.length ? known : [written]).flatMap(phrase => {
      const value = parseNaturalDate(phrase, options);
      return value?.hasTime ? [{ kind: "time" as const, label: `time:${phrase}`, detail: formatDate(value.date, settings.timeFormat, settings.weekStart),
        matches: known.length ? [0, query.length] : [0, 5 + phrase.length], value }] : [];
    });
  }
  const labels = new Map<string, number>();
  const offer = (label: string, matched: number): void => {
    if (!Array.from(labels.keys()).some(each => each.toLowerCase() === label.toLowerCase())) labels.set(label, matched);
  };
  if (!query) for (const label of settings.suggestions) offer(label, 0);
  else {
    // One letter is most often the start of a name: only the person's own suggestions and the days answer it.
    const phrases = query.length > 1 ? PHRASES : PHRASES.slice(0, 11);
    for (const label of [...settings.suggestions, ...phrases]) if (label.toLowerCase().startsWith(query)) offer(label, query.length);
    for (const label of steps(query)) offer(label, label.toLowerCase().startsWith(query) ? query.length : 0);
  }
  const items: DateSuggestion[] = [];
  for (const [label, matched] of labels) {
    const value = parseNaturalDate(label, options);
    if (value) items.push({ kind: "date", label, detail: plainDate(value, settings), matches: matched ? [0, matched] : [], value });
    if (items.length === MAX_DATE_SUGGESTIONS && query) break;
  }
  if (query && !items.some(item => item.label.toLowerCase() === query)) {
    const value = parseNaturalDate(query, options);
    const label = typed.trimEnd();
    // An abbreviation that names the same day as the word it begins needs no entry of its own.
    if (value && !items.some(item => item.detail === plainDate(value, settings))) {
      items.unshift({ kind: "date", label, detail: plainDate(value, settings), matches: [0, label.length], value });
    }
  }
  if (settings.showDatePicker && PICK_LABEL.toLowerCase().startsWith(query)) {
    items.push({ kind: "pick", label: PICK_LABEL, detail: "", matches: query ? [0, query.length] : [] });
  }
  return items;
}

/**
 * The note a date's link names: the day's, or for a date with a time one of its
 * own. No character that ends the link or that a file name cannot hold.
 */
function linkTarget(value: NaturalDate, settings: DateSettings): string {
  const ownNote = value.hasTime && settings.appendTime && settings.timeNote === "own";
  const name = formatDate(value.date, ownNote ? settings.timeNoteFormat : settings.format, settings.weekStart).replace(/[:\\|]/gu, "-").replace(/[[\]#^*?"<>\r\n]/gu, "").trim();
  const folder = settings.linkFolder.replace(/\\/gu, "/").replace(/^\/+|\/+$/gu, "").replace(/[[\]|#^\r\n]/gu, "");
  return folder ? `${folder}/${name}` : name;
}

const linkLabel = (text: string, cell: boolean): string =>
  text.replace(/[[\]\r\n]/gu, "").replace(/\\?\|/gu, cell ? "\\|" : "|").trim();

/**
 * A date as it is written into the text: the date alone, or a wikilink to its
 * note. `alias` keeps the words that were typed as the link's label.
 */
export function dateText(value: NaturalDate, settings: DateSettings, options: { alias?: string; cell?: boolean; plain?: boolean } = {}): string {
  const shown = plainDate(value, settings);
  if (options.plain || !settings.link) return shown;
  return wikilink(linkTarget(value, settings), options.alias || (value.hasTime && settings.appendTime ? shown
    : settings.linkAlias ? formatDate(value.date, settings.linkAlias, settings.weekStart) : ""), options.cell === true);
}

function wikilink(target: string, shown: string, cell: boolean): string {
  const label = linkLabel(shown, cell);
  return label && label !== target ? `[[${target}${cell ? "\\|" : "|"}${label}]]` : `[[${target}]]`;
}

/** The words as a Markdown link to the file of the date's note, from the note at `notePath` in the workspace folder. */
export function markdownDateLink(value: NaturalDate, words: string, settings: DateSettings, notePath: string): string {
  const target = linkTarget(value, settings);
  // A wikilink with a folder in it is read from the root of the workspace folder.
  const up = target.includes("/") ? "../".repeat(notePath.split("/").length - 1) : "";
  const path = target.split("/").map(part => encodeURIComponent(part).replace(/[()]/gu, char => `%${char.charCodeAt(0).toString(16)}`)).join("/");
  return `[${words.replace(/\\?([[\]])/gu, "\\$1")}](${up}${path}.md)`;
}

/** What the picker's box says: a date, with the text after `|` as its label, or before a final `|`. Empty is today. */
export function parseDateInput(input: string, settings: DateSettings, now: Date): (NaturalDate & { alias?: string }) | null {
  const bar = input.indexOf("|"), phrase = (bar < 0 ? input : input.slice(0, bar)).trim() || "today";
  const value = parseNaturalDate(phrase, { now, weekStart: settings.weekStart });
  return value && (bar < 0 ? value : { ...value, alias: input.slice(bar + 1).trim() || phrase });
}

/** Whether a format writes a time of its own, outside its text in brackets. */
const writesTime = (format: string): boolean => /[HhksSmaAxX]|LT|L{3,4}/u.test(format.replace(/\[[^\]\n]*\]/gu, ""));

/** What the picker writes: a date in its own format, linked or not. */
export function pickedDateText(value: NaturalDate & { readonly alias?: string }, settings: DateSettings,
    choice: { readonly format: string; readonly link: boolean }, cell: boolean): string {
  const format = choice.format.trim() || settings.format;
  if (value.hasTime && writesTime(format)) {
    // The format is how the time reads; the note is the one that any other link to this time names.
    const shown = formatDate(value.date, format, settings.weekStart);
    return choice.link ? wikilink(linkTarget(value, { ...settings, appendTime: true }), value.alias || shown, cell) : shown;
  }
  return dateText(value, { ...settings, format, link: choice.link }, { alias: value.alias, cell });
}

/** The words a chosen suggestion keeps as its link's label: as typed when they were typed in full. */
export function keptWords(label: string, typed: string): string {
  const words = typed.trim().replace(/\s+/gu, " ");
  return words.toLowerCase() === label.toLowerCase() ? words : label;
}

/** The six weeks a calendar shows for a month, from the first day of the week the month starts in. */
export function monthDays(year: number, month: number, weekStart: number): Date[] {
  const before = (new Date(year, month, 1).getDay() - weekStart + 7) % 7;
  return Array.from({ length: 42 }, (_, index) => new Date(year, month, 1 - before + index));
}

/** What a date command writes at the caret or over the selected words. */
export type DateCommand = "wikilink" | "markdownLink" | "plain" | "parsedTime" | "now" | "today" | "time" | "pick";
export const DATE_COMMANDS: readonly DateCommand[] = ["wikilink", "markdownLink", "plain", "parsedTime", "now", "today", "time", "pick"];

/** The text a command writes for `words`, or null when they are not the date or time it needs. */
export function dateCommandText(command: Exclude<DateCommand, "pick">, words: string, settings: DateSettings, now: Date,
    options: { readonly cell: boolean; readonly notePath: string }): string | null {
  const time = (date: Date): string => formatDate(date, settings.timeFormat, settings.weekStart);
  switch (command) {
    case "now": return `${formatDate(now, settings.format, settings.weekStart)}${settings.separator}${time(now)}`;
    case "today": return formatDate(now, settings.format, settings.weekStart);
    case "time": return time(now);
  }
  const value = parseNaturalDate(words, { now, weekStart: settings.weekStart });
  if (!value) return null;
  switch (command) {
    case "wikilink": return dateText(value, { ...settings, link: true }, { cell: options.cell });
    case "markdownLink": return markdownDateLink(value, words.trim(), settings, options.notePath);
    case "plain": return dateText(value, settings, { plain: true });
    case "parsedTime": return value.hasTime ? time(value.date) : null;
  }
}

/** The word at `offset`, as a range: letters, digits and what joins them in a date such as 2026-12-30 or 5:30. */
export function wordRange(text: string, offset: number): { from: number; to: number } {
  const joined = /[\p{L}\p{N}\p{M}_:/+-]/u;
  let from = offset, to = offset;
  while (from > 0 && joined.test(text[from - 1])) from--;
  while (to < text.length && joined.test(text[to])) to++;
  return { from, to };
}
