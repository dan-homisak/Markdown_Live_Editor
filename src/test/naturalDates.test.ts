import assert from "node:assert/strict";
import test from "node:test";
import { formatDate } from "../shared/dateFormat";
import { parseNaturalDate } from "../shared/naturalDates";

const iso = (date: Date): string => formatDate(date, "YYYY-MM-DD");
/** A Wednesday afternoon, two days before the year ends. */
const now = new Date(2026, 11, 30, 14, 5, 9);

test("date formats use the tokens Obsidian uses", () => {
  const date = new Date(2026, 0, 5, 9, 7, 3, 45);
  const cases: [string, string][] = [
    ["YYYY-MM-DD", "2026-01-05"], ["YY/M/D", "26/1/5"], ["YYYYMMDDHHmm", "202601050907"], ["HH:mm:ss.SSS", "09:07:03.045"],
    ["h:mm a", "9:07 am"], ["hh A", "09 AM"], ["dddd, MMMM Do YYYY", "Monday, January 5th 2026"], ["ddd dd d E", "Mon Mo 1 1"],
    ["MMM D", "Jan 5"], ["DDD DDDD", "5 005"], ["Q Qo", "1 1st"], ["GGGG-[W]WW", "2026-W02"], ["[Week] w", "Week 2"],
    ["[YYYY] YYYY", "YYYY 2026"], ["L", "01/05/2026"], ["LL", "January 5, 2026"], ["LT", "9:07 AM"], ["LLL", "January 5, 2026 9:07 AM"],
    ["YYYY/MM/DD", "2026/01/05"], ["", ""], ["no", "no"],
  ];
  for (const [format, expected] of cases) assert.equal(formatDate(date, format), expected, format);
  assert.equal(formatDate(new Date(2026, 5, 11, 12), "Do h a"), "11th 12 pm");
  assert.equal(formatDate(new Date(2026, 5, 22, 0), "Do h a k"), "22nd 12 am 24");
  assert.equal(formatDate(new Date(2026, 5, 23), "Do"), "23rd");
  assert.match(formatDate(date, "Z ZZ"), /^[+-]\d\d:\d\d [+-]\d{4}$/u);
  assert.equal(formatDate(date, "X x"), `${Math.floor(date.getTime() / 1000)} ${date.getTime()}`);
});

test("weeks of the year follow ISO and the week's first day at a year's end", () => {
  assert.equal(formatDate(new Date(2027, 0, 1), "GGGG-WW"), "2026-53");
  assert.equal(formatDate(new Date(2024, 11, 30), "GGGG-WW"), "2025-01");
  assert.equal(formatDate(new Date(2026, 11, 28), "gggg-ww", 0), "2027-01", "a Sunday week that holds 1 January is week 1");
  assert.equal(formatDate(new Date(2026, 11, 26), "gggg-ww", 0), "2026-52");
});

/** The date and time of a phrase, with a T when it names a time. */
function time(text: string): string | null {
  const parsed = parseNaturalDate(text, { now, weekStart: 0 });
  return parsed && formatDate(parsed.date, "YYYY-MM-DD HH:mm") + (parsed.hasTime ? " T" : "");
}

function dates(cases: Record<string, string | null>, at = now, weekStart = 0): void {
  for (const [text, expected] of Object.entries(cases)) {
    const parsed = parseNaturalDate(text, { now: at, weekStart });
    assert.equal(parsed && iso(parsed.date), expected, text);
  }
}

test("everyday phrases name the date people mean", () => dates({
  today: "2026-12-30", Tomorrow: "2026-12-31", YESTERDAY: "2026-12-29", now: "2026-12-30", " today ": "2026-12-30",
  "in 5 days": "2027-01-04", "5 days ago": "2026-12-25", "in two weeks": "2027-01-13", "3 weeks ago": "2026-12-09",
  "in 2 months": "2027-02-28", "in two months": "2027-02-28", "a month ago": "2026-11-30", "10 months ago": "2026-02-28", "2 months from now": "2027-02-28",
  "in a year": "2027-12-30", "3 years ago": "2023-12-30", "+2 months": "2027-02-28", "3 days after tomorrow": "2027-01-03",
  "may 5": "2027-05-05", "the 5th of may": "2027-05-05", "jan 3rd 2028": "2028-01-03", "5/3/2027": "2027-05-03", "2027-02-28": "2027-02-28",
}));

test("a weekday alone lies ahead; this, next and last count in weeks", () => dates({
  friday: "2027-01-01", fri: "2027-01-01", monday: "2027-01-04", wednesday: "2027-01-06",
  "this friday": "2027-01-01", "next friday": "2027-01-08", "last friday": "2026-12-25", "last monday": "2026-12-28",
}));

test("weeks, months, quarters and years are named by their first day", () => {
  dates({ "this week": "2026-12-27", "next week": "2027-01-03", "last week": "2026-12-20",
    "this month": "2026-12-01", "next month": "2027-01-01", "last month": "2026-11-01",
    "this year": "2026-01-01", "next year": "2027-01-01", "last year": "2025-01-01",
    "this quarter": "2026-10-01", "next quarter": "2027-01-01", "last quarter": "2026-07-01" });
  dates({ "this week": "2026-12-28", "next week": "2027-01-04", "last week": "2026-12-21" }, now, 1);
  dates({ "next month": "2027-02-01" }, new Date(2027, 0, 31, 10), 0);
});

test("the start, middle and end of a period", () => {
  dates({ "mid june": "2027-06-15", "mid-june": "2027-06-15", "mid february 2028": "2028-02-15", "mid month": "2026-12-15", "mid next month": "2027-01-15",
    "end of march": "2027-03-31", "end of february 2028": "2028-02-29", "last day of february 2027": "2027-02-28", "end of month": "2026-12-31",
    "end of the month": "2026-12-31", "end of next month": "2027-01-31", "end of year": "2026-12-31", "end of next year": "2027-12-31",
    "end of week": "2027-01-02", "start of april": "2027-04-01", "beginning of next year": "2027-01-01", "first day of may": "2027-05-01",
    "end of quarter": "2026-12-31" });
  dates({ "end of week": "2027-01-03" }, now, 1);
});

test("Christmas and days of this month", () => {
  dates({ christmas: "2027-12-25", "Christmas Eve": "2027-12-24", "the 5th": "2026-12-05", "21st": "2026-12-21", twentieth: "2026-12-20",
    "thirty-first": "2026-12-31", "twenty first": "2026-12-21", first: "2026-12-01" });
  dates({ christmas: "2026-12-25" }, new Date(2026, 11, 25, 9));
  dates({ "31st": null }, new Date(2026, 10, 3, 9));
});

test("what is not wholly a date is none", () => dates({
  bob: null, mark: null, "": null, " ": null, "5": null, "in 5": null, "meeting tomorrow": null, "tomorrow maybe": null, "next": null,
  "this week we shipped": null, "2026-02-30": null, "31 feb": null, "codemirror/state": null, "next thing": null, "end of the line": null,
}));

test("a time of day is told apart from a day", () => {
  assert.equal(time("now"), "2026-12-30 14:05 T");
  assert.equal(time("in 1 hour"), "2026-12-30 15:05 T");
  assert.equal(time("1 hour ago"), "2026-12-30 13:05 T");
  assert.equal(time("in 15 minutes"), "2026-12-30 14:20 T");
  assert.equal(time("+15 minutes"), "2026-12-30 14:20 T");
  assert.equal(time("-1 hour"), "2026-12-30 13:05 T");
  assert.equal(time("tomorrow at 9"), "2026-12-31 09:00 T");
  assert.equal(time("friday 5pm"), "2027-01-01 17:00 T");
  assert.equal(time("at 5pm"), "2026-12-30 17:00 T");
  assert.ok(!time("today")!.endsWith("T"));
  assert.ok(!time("in 5 days")!.endsWith("T"));
  assert.ok(!time("5 months ago")!.endsWith("T"));
});

test("days stay days across a change to daylight saving time", () => {
  // Whatever the machine's zone, a day phrase never lands on the day before or after.
  for (let month = 0; month < 12; month++) for (const hour of [0, 1, 2, 3, 23]) {
    const at = new Date(2027, month, 1, hour, 30);
    for (let offset = 0; offset < 31; offset += 3) {
      const day = new Date(at.getFullYear(), at.getMonth(), at.getDate() + offset, hour, 30);
      const next = parseNaturalDate("tomorrow", { now: day, weekStart: 0 });
      assert.equal(iso(next!.date), iso(new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, 12)), day.toString());
    }
  }
});

test("a weekday alone lies ahead at any time of the day", () => {
  for (const hour of [0, 9, 12, 14, 23]) dates({ wednesday: "2027-01-06", thursday: "2026-12-31", "on fri": "2027-01-01", tuesday: "2027-01-05" }, new Date(2026, 11, 30, hour, 5));
  assert.equal(time("wednesday at 9am"), "2027-01-06 09:00 T");
});

test("a weekday with a date or a week is that day, past or coming", () => {
  dates({ "Friday, Dec 25": "2026-12-25", "Wednesday, Dec 30": "2026-12-30", "fri jan 1 2027": "2027-01-01",
    "friday last week": "2026-12-25", "friday this week": "2027-01-01", "monday this week": "2026-12-28", "sunday this week": "2026-12-27",
    "monday next week": "2027-01-04", "friday of next week": "2027-01-08" });
  dates({ "sunday this week": "2027-01-03", "monday this week": "2026-12-28", "monday next week": "2027-01-04" }, now, 1);
  assert.equal(time("friday last week at 5pm"), "2026-12-25 17:00 T");
  dates({ "friday last week tomorrow": null, "friday last week bob": null });
});

test("a step of months ends in that month, however it is worded", () => dates({
  "in 2 mos": "2027-02-28", "in a couple of months": "2027-02-28", "a couple months ago": "2026-10-30", "in a few months": "2027-03-30", "2 yrs ago": "2024-12-30",
}));
