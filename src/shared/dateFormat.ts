/**
 * Dates written by a format string, with the tokens Obsidian's settings use
 * (`YYYY-MM-DD`, `dddd, MMMM Do`). Text in square brackets is kept as it is.
 * English names only.
 */

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December"] as const;
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

const TOKENS = /\[([^\]\n]*)\]|LTS|LT|L{1,4}|YYYY|YY|GGGG|GG|gggg|gg|Qo|Q|MMMM|MMM|MM|Mo|M|DDDD|DDDo|DDD|DD|Do|D|dddd|ddd|dd|do|d|E|e|ww|wo|w|WW|Wo|W|HH|H|hh|h|kk|k|mm|m|ss|s|SSS|SS|S|ZZ|Z|A|a|X|x/gu;

/** What the locale tokens stand for, as in American English. */
const LONG_FORMS: Record<string, string> = {
  LTS: "h:mm:ss A", LT: "h:mm A", L: "MM/DD/YYYY", LL: "MMMM D, YYYY", LLL: "MMMM D, YYYY h:mm A", LLLL: "dddd, MMMM D, YYYY h:mm A",
};

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

function ordinal(value: number): string {
  const tens = value % 100, ones = value % 10;
  return `${value}${tens >= 11 && tens <= 13 ? "th" : ones === 1 ? "st" : ones === 2 ? "nd" : ones === 3 ? "rd" : "th"}`;
}

/** Days since a fixed day, from the calendar alone: a day with 23 or 25 hours still counts as one. */
const dayNumber = (year: number, month: number, day: number): number => Math.round(Date.UTC(year, month, day) / 86_400_000);

/**
 * The week a day is in and the year that week belongs to. `first` is the
 * week's first day; `anchor` is the day of January that is always in week 1:
 * the 4th for ISO weeks, the 1st for weeks as counted in North America.
 */
function weekOf(date: Date, first: number, anchor: number): { year: number; week: number } {
  const today = dayNumber(date.getFullYear(), date.getMonth(), date.getDate());
  const startOfYear = (year: number): number => {
    const day = dayNumber(year, 0, anchor);
    return day - (new Date(year, 0, anchor).getDay() - first + 7) % 7;
  };
  let year = date.getFullYear() + 1;
  while (startOfYear(year) > today) year--;
  return { year, week: Math.floor((today - startOfYear(year)) / 7) + 1 };
}

/** Writes `date` by `format`. `weekStart` (0 is Sunday) only matters to the tokens `w`, `gg` and `e`. */
export function formatDate(date: Date, format: string, weekStart = 0): string {
  return format.replace(TOKENS, (token: string, literal: string | undefined): string => {
    if (literal !== undefined) return literal;
    if (LONG_FORMS[token]) return formatDate(date, LONG_FORMS[token], weekStart);
    const year = date.getFullYear(), month = date.getMonth(), day = date.getDate(), weekday = date.getDay();
    const hours = date.getHours(), half = hours % 12 || 12;
    const dayOfYear = (): number => dayNumber(year, month, day) - dayNumber(year, 0, 1) + 1;
    const quarter = Math.floor(month / 3) + 1;
    const isoWeek = (): { year: number; week: number } => weekOf(date, 1, 4);
    const week = (): { year: number; week: number } => weekOf(date, weekStart, 1);
    const zone = (separator: string): string => {
      const offset = -date.getTimezoneOffset(), size = Math.abs(offset);
      return `${offset < 0 ? "-" : "+"}${pad(Math.floor(size / 60))}${separator}${pad(size % 60)}`;
    };
    switch (token) {
      case "YYYY": return pad(year, 4);
      case "YY": return pad(year % 100);
      case "GGGG": return pad(isoWeek().year, 4);
      case "GG": return pad(isoWeek().year % 100);
      case "gggg": return pad(week().year, 4);
      case "gg": return pad(week().year % 100);
      case "Q": return String(quarter);
      case "Qo": return ordinal(quarter);
      case "MMMM": return MONTHS[month];
      case "MMM": return MONTHS[month].slice(0, 3);
      case "MM": return pad(month + 1);
      case "Mo": return ordinal(month + 1);
      case "M": return String(month + 1);
      case "DDDD": return pad(dayOfYear(), 3);
      case "DDDo": return ordinal(dayOfYear());
      case "DDD": return String(dayOfYear());
      case "DD": return pad(day);
      case "Do": return ordinal(day);
      case "D": return String(day);
      case "dddd": return WEEKDAYS[weekday];
      case "ddd": return WEEKDAYS[weekday].slice(0, 3);
      case "dd": return WEEKDAYS[weekday].slice(0, 2);
      case "do": return ordinal(weekday);
      case "d": return String(weekday);
      case "E": return String(weekday || 7);
      case "e": return String((weekday - weekStart + 7) % 7);
      case "ww": return pad(week().week);
      case "wo": return ordinal(week().week);
      case "w": return String(week().week);
      case "WW": return pad(isoWeek().week);
      case "Wo": return ordinal(isoWeek().week);
      case "W": return String(isoWeek().week);
      case "HH": return pad(hours);
      case "H": return String(hours);
      case "hh": return pad(half);
      case "h": return String(half);
      case "kk": return pad(hours || 24);
      case "k": return String(hours || 24);
      case "mm": return pad(date.getMinutes());
      case "m": return String(date.getMinutes());
      case "ss": return pad(date.getSeconds());
      case "s": return String(date.getSeconds());
      case "SSS": return pad(date.getMilliseconds(), 3);
      case "SS": return pad(Math.floor(date.getMilliseconds() / 10));
      case "S": return String(Math.floor(date.getMilliseconds() / 100));
      case "ZZ": return zone("");
      case "Z": return zone(":");
      case "A": return hours < 12 ? "AM" : "PM";
      case "a": return hours < 12 ? "am" : "pm";
      case "X": return String(Math.floor(date.getTime() / 1000));
      case "x": return String(date.getTime());
      default: return token;
    }
  });
}
