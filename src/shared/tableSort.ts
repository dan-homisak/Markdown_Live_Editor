import { markdownCellToDisplayText, ParsedTable } from "./tableModel";

export type TableSortDirection = "ascending" | "descending";

/**
 * The order of a table's rows when they are sorted once by a column: the old index at each new
 * place, where row 0 is the header and stays. Rows with equal cells keep their order, and rows
 * without a value come last in both directions.
 *
 * A column of numbers is compared as numbers and one of dates as dates. Any other is compared as
 * text, without regard to case and with the numbers in it counted, so that `item 9` is before
 * `item 10`.
 */
export function sortedTableRowOrder(table: ParsedTable, column: number, direction: TableSortDirection): number[] {
  const texts = table.body.map(row => shownText(markdownCellToDisplayText(row.cells[column]?.raw ?? "")));
  const missing = (text: string): boolean => text === "" || PLACEHOLDER.test(text);
  const values = texts.filter(text => !missing(text));
  const read = values.length === 0 ? undefined
    : [readNumber, readDate("month"), readDate("day")].find(reader => values.every(text => reader(text) !== null));
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const compare = (left: string, right: string): number => read ? read(left)! - read(right)! : collator.compare(left, right);
  const sign = direction === "ascending" ? 1 : -1;
  const order = texts.map((_, index) => index).sort((left, right) => {
    const a = texts[left], b = texts[right];
    return missing(a) || missing(b) ? Number(missing(a)) - Number(missing(b)) || left - right
      : sign * compare(a, b) || left - right;
  });
  return [0, ...order.map(index => index + 1)];
}

/** What people write in a cell that has no value. */
const PLACEHOLDER = /^(?:[-\u2013\u2014?]|n\/?a)$/i;

/** The text of a cell without the Markdown around its words, as it is read in the table. */
function shownText(text: string): string {
  return text
    .replace(/\\\|/g, "|")
    .replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, target: string, alias?: string) => alias?.trim() || target)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|~~|==|`/g, "")
    .replace(/^([*_])(.*)\1$/s, "$2")
    .trim();
}

/** `1,200.50`, `1.200,50`, `3,5`, `-$5`, `12 %`. A comma before three digits groups them. */
function readNumber(text: string): number | null {
  const match = /^([-+\u2212]?)\s*[$\u20ac\u00a3\u00a5]?\s*([-+\u2212]?)(\d[\d.,]*|[.,]\d+)\s*[%$\u20ac\u00a3\u00a5]?$/.exec(text);
  if (!match || (match[1] && match[2])) return null;
  const digits = match[3];
  const plain = /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(digits) ? digits
    : /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(digits) ? digits.replace(/,/g, "")
      : /^(?:\d+|\d{1,3}(?:\.\d{3})+)?,\d+$/.test(digits) ? digits.replace(/\./g, "").replace(",", ".")
        : /^\d{1,3}(?:\.\d{3}){2,}$/.test(digits) ? digits.replace(/\./g, "") : null;
  if (plain === null) return null;
  const sign = match[1] || match[2];
  return (sign && sign !== "+" ? -1 : 1) * Number(plain);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const TIME = "(?:,?[ T]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?\\s*([ap]m)?)?$";
const YEAR_FIRST = new RegExp(`^(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})${TIME}`, "i");
const DAY_MONTH_YEAR = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?[ -]${MONTH}[ ,-]+(\\d{4})${TIME}`, "i");
const MONTH_DAY_YEAR = new RegExp(`^${MONTH} (\\d{1,2})(?:st|nd|rd|th)?,? +(\\d{4})${TIME}`, "i");
const DIGITS = new RegExp(`^(\\d{1,2})([/.-])(\\d{1,2})\\2(\\d{4})${TIME}`, "i");

/** In `2/1/2027` either the month or the day is first; the caller finds the one that fits a whole column. */
function readDate(first: "month" | "day"): (text: string) => number | null {
  return text => {
    let match = YEAR_FIRST.exec(text);
    if (match) return instant(match[1], match[2], match[3], match.slice(4));
    match = DAY_MONTH_YEAR.exec(text);
    if (match) return instant(match[3], monthNumber(match[2]), match[1], match.slice(4));
    match = MONTH_DAY_YEAR.exec(text);
    if (match) return instant(match[3], monthNumber(match[1]), match[2], match.slice(4));
    match = DIGITS.exec(text);
    if (!match) return null;
    // With full stops the day is first wherever dates are written so.
    return first === "day" || match[2] === "." ? instant(match[4], match[3], match[1], match.slice(5))
      : instant(match[4], match[1], match[3], match.slice(5));
  };
}

const monthNumber = (name: string): number => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

function instant(year: string, month: string | number, day: string, time: readonly (string | undefined)[]): number | null {
  const [hour = "0", minute = "0", second = "0", half] = time;
  const hours = half ? Number(hour) % 12 + (half.toLowerCase() === "pm" ? 12 : 0) : Number(hour);
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), hours, Number(minute), Number(second)));
  // 31 February is not a date, and neither is month 15.
  return date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day) ? date.getTime() : null;
}
