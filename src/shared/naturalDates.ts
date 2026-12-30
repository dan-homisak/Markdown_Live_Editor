import { casual } from "chrono-node/en";
import type { ParsedComponents } from "chrono-node";
import { MONTHS, WEEKDAYS } from "./dateFormat";

/**
 * Dates written the way people say them, in English: "tomorrow", "next
 * friday", "in 5 days", "mid june". The parser is chrono-node; what is
 * decided here is the phrases it does not know or reads differently, and
 * that a text is a date only when all of it is.
 */

export interface NaturalDateOptions {
  readonly now: Date;
  /** The first day of a week: 0 is Sunday. */
  readonly weekStart: number;
}

export interface NaturalDate {
  readonly date: Date;
  /** The phrase names a time of day, as "at 5pm" and "in 1 hour" do. */
  readonly hasTime: boolean;
}

/** Longer text is no date phrase, and is not worth parsing on every key. */
export const MAX_DATE_PHRASE_LENGTH = 60;

type Period = "week" | "month" | "quarter" | "year";

/** Noon, so that no change to or from daylight saving time can move the day. */
const day = (year: number, month: number, date: number): Date => new Date(year, month, date, 12);

/** The first day of the period `offset` periods from the one `now` is in. */
function periodStart(period: Period, offset: number, { now, weekStart }: NaturalDateOptions): Date {
  const year = now.getFullYear(), month = now.getMonth(), date = now.getDate();
  switch (period) {
    case "week": return day(year, month, date - (now.getDay() - weekStart + 7) % 7 + 7 * offset);
    case "month": return day(year, month + offset, 1);
    case "quarter": return day(year, month - month % 3 + 3 * offset, 1);
    case "year": return day(year + offset, 0, 1);
  }
}

function periodEnd(period: Period, start: Date): Date {
  const year = start.getFullYear(), month = start.getMonth(), date = start.getDate();
  switch (period) {
    case "week": return day(year, month, date + 6);
    case "month": return day(year, month + 1, 0);
    case "quarter": return day(year, month + 3, 0);
    case "year": return day(year + 1, 0, 0);
  }
}

const OFFSETS: Record<string, number> = { this: 0, next: 1, last: -1, previous: -1 };
const PERIOD = /^(?:(this|next|last|previous) )?(week|month|quarter|year)$/u;
const EDGE = /^(?:(mid|middle of|end of|last day of|start of|beginning of|first day of)) (?:the )?(.+)$/u;

const ONES = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth",
  "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth"];
const ORDINALS = new Map<string, number>([...ONES.slice(1).map((word, index): [string, number] => [word, index + 1]),
  ...ONES.slice(1, 10).map((word, index): [string, number] => [`twenty ${word}`, 21 + index]), ["thirtieth", 30], ["thirty first", 31]]);

/** A month by name, with or without a year: the one nearest to now when it has none. */
function namedMonth(text: string, now: Date): Date | null {
  const match = /^([a-z]{3,9})\.?(?: (\d{4}))?$/u.exec(text);
  if (!match) return null;
  const name = match[1] === "sept" ? "sep" : match[1];
  const month = MONTHS.findIndex(each => each.toLowerCase() === name || each.slice(0, 3).toLowerCase() === name);
  if (month < 0) return null;
  if (match[2]) return day(Number(match[2]), month, 1);
  const distance = (year: number): number => Math.abs(day(year, month, 1).getTime() - now.getTime());
  const year = now.getFullYear();
  return day([year, year + 1, year - 1].reduce((best, each) => distance(each) < distance(best) ? each : best), month, 1);
}

/** Phrases about whole weeks, months, quarters and years, and about their edges. */
function periodPhrase(text: string, options: NaturalDateOptions): Date | null {
  const plain = PERIOD.exec(text);
  // "week" alone is not a date, but "end of week" is.
  if (plain) return plain[1] ? periodStart(plain[2] as Period, OFFSETS[plain[1]], options) : null;
  const edge = EDGE.exec(text);
  if (!edge) return null;
  const named = PERIOD.exec(edge[2]), period = (named?.[2] ?? "month") as Period;
  const start = named ? periodStart(period, OFFSETS[named[1] ?? "this"], options) : namedMonth(edge[2], options.now);
  if (!start) return null;
  if (edge[1].startsWith("mid")) return period === "month" ? day(start.getFullYear(), start.getMonth(), 15) : null;
  return edge[1] === "end of" || edge[1] === "last day of" ? periodEnd(period, start) : start;
}

/** Christmas, the next one, and "the 5th" or "twentieth" of this month. */
function namedDay(text: string, { now }: NaturalDateOptions): Date | null {
  const christmas = /^(?:christmas|xmas)( eve)?(?: day)?$/u.exec(text);
  if (christmas) {
    const date = christmas[1] ? 24 : 25, year = now.getFullYear();
    return day(now.getMonth() === 11 && now.getDate() > date ? year + 1 : year, 11, date);
  }
  const bare = text.replace(/^the /u, ""), digits = /^(\d{1,2})(?:st|nd|rd|th)$/u.exec(bare);
  const date = digits ? Number(digits[1]) : ORDINALS.get(bare.replace("-", " "));
  if (!date) return null;
  const result = day(now.getFullYear(), now.getMonth(), date);
  return result.getMonth() === now.getMonth() ? result : null;
}

const COUNTS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** "A few" is what the parser makes of it, so that "in a few months" agrees with "in a few days". */
const LOOSE_COUNTS: Record<string, number> = { couple: 2, few: 3, several: 7 };
const MONTH_STEP = new RegExp(`^(in )?(?:(\\d{1,4}|an?|${COUNTS.slice(1).join("|")})|(?:an? )?(couple|few|several)(?: of)?) ` +
  "(mo|month|qtr|quarter|yr|year)s?( ago| from now| from today)?$", "u");

/** "in 2 months": the same day of that month, or its last day when the month is shorter. */
function monthStep(text: string, { now }: NaturalDateOptions): Date | null {
  const match = MONTH_STEP.exec(text);
  if (!match || !match[1] === !match[5]) return null;
  const count = match[3] ? LOOSE_COUNTS[match[3]] : /^\d/u.test(match[2]) ? Number(match[2]) : Math.max(1, COUNTS.indexOf(match[2]));
  const months = count * (match[4].startsWith("y") ? 12 : match[4].startsWith("q") ? 3 : 1) * (match[5] === " ago" ? -1 : 1);
  const last = day(now.getFullYear(), now.getMonth() + months + 1, 0);
  return day(last.getFullYear(), last.getMonth(), Math.min(now.getDate(), last.getDate()));
}

/** A weekday alone, or one of a week: "friday", "on friday at 5pm", "friday last week", "monday of next week". */
const WEEKDAY = new RegExp(`^(?:on )?(${WEEKDAYS.map(name => `${name}|${name.slice(0, 3)}`).join("|")}|tues|weds|thur|thurs)\\.?` +
  "(?:,? (?:of )?(this|next|last|previous) week)?(?=$|,? )(.*)$", "iu");

/** The day such a phrase names, and what it says after it, which can only be a time. */
function weekdayPhrase(text: string, options: NaturalDateOptions): { day: Date; week: boolean; rest: string } | null {
  const match = WEEKDAY.exec(text);
  if (!match) return null;
  const { now, weekStart } = options, weekday = WEEKDAYS.findIndex(name => name.slice(0, 3).toLowerCase() === match[1].slice(0, 3).toLowerCase());
  const week = match[2] && periodStart("week", OFFSETS[match[2].toLowerCase()], options);
  // Without a week it lies ahead: on a Wednesday, "wednesday" is a week away at any time of the day.
  const named = week ? day(week.getFullYear(), week.getMonth(), week.getDate() + (weekday - weekStart + 7) % 7)
    : day(now.getFullYear(), now.getMonth(), now.getDate() + ((weekday - now.getDay() + 6) % 7) + 1);
  return { day: named, week: !!week, rest: match[3].replace(/^,? /u, "") };
}

/** What the parser makes of a text, when all of it is one date or time. */
function parsed(text: string, now: Date): ParsedComponents | null {
  const results = casual.parse(text, now);
  if (results.length !== 1 || results[0].end) return null;
  const [result] = results;
  // Only filler may be left over: "meeting tomorrow" is not a date.
  const rest = `${text.slice(0, result.index)}${text.slice(result.index + result.text.length)}`.trim().toLowerCase();
  return !rest || rest === "the" || rest === "on" || rest === "at" ? result.start : null;
}

/** Days and times as they were named. The parser itself would use today's distance from UTC for a day after the clocks change. */
function dateOf(components: ParsedComponents): Date {
  // A named zone, and hours counted from now, are moments and not a day and a time.
  if (components.isCertain("timezoneOffset")) return components.date();
  const [year, month, date, hour, minute, second] = (["year", "month", "day", "hour", "minute", "second"] as const).map(each => components.get(each) ?? 0);
  const result = new Date(year, month - 1, date, hour, minute, second);
  result.setFullYear(year);
  return result;
}

/**
 * The date a phrase names, or null when the text, all of it, is not one.
 * A weekday alone lies ahead; "this", "next" and "last" with a week, a month,
 * a quarter or a year name its first day.
 */
export function parseNaturalDate(phrase: string, options: NaturalDateOptions): NaturalDate | null {
  const text = phrase.trim().replace(/\s+/gu, " ");
  if (!text || text.length > MAX_DATE_PHRASE_LENGTH) return null;
  // `+15 minutes` and `-1 hour` are "in 15 minutes" and "1 hour ago".
  const signed = /^([+-]) ?(\d.*)$/u.exec(text);
  const written = signed ? signed[1] === "+" ? `in ${signed[2]}` : `${signed[2]} ago` : text;
  const lower = written.toLowerCase().replace(/^mid-(?=[a-z])/u, "mid ");
  const own = periodPhrase(lower, options) ?? namedDay(lower, options) ?? monthStep(lower, options);
  if (own) return { date: own, hasTime: false };
  const weekday = weekdayPhrase(written, options);
  if (weekday && !weekday.rest) return { date: weekday.day, hasTime: false };
  const time = weekday && parsed(weekday.rest, weekday.day);
  // "Friday, Dec 25" is a date of its own, but nothing after "friday last week" is.
  const onlyTime = time && !(["year", "month", "day", "weekday"] as const).some(each => time.isCertain(each));
  const components = onlyTime ? time : weekday?.week ? null : parsed(written, options.now);
  if (!components) return null;
  const date = dateOf(components);
  return Number.isNaN(date.getTime()) ? null : { date, hasTime: components.isCertain("hour") };
}
