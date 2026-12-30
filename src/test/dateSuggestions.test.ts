import assert from "node:assert/strict";
import test from "node:test";
import { DateSettings, dateText, DEFAULT_DATE_SETTINGS, markdownDateLink, normalizeDateSettings, parseDateInput, suggestDates } from "../shared/dateSuggestions";

const now = new Date(2026, 11, 30, 14, 5);
const settings: DateSettings = DEFAULT_DATE_SETTINGS;
const list = (query: string, options = settings): string[] => suggestDates(query, options, now).map(item => `${item.label}=${item.detail}`);
const labels = (query: string, options = settings): string[] => suggestDates(query, options, now).map(item => item.label);

test("an empty query lists the default suggestions and the picker", () => {
  assert.deepEqual(list(""), ["Now=2026-12-30 14:05", "Today=2026-12-30", "Yesterday=2026-12-29", "Tomorrow=2026-12-31",
    "In 1 hour=2026-12-30 15:05", "1 hour ago=2026-12-30 13:05", "Pick a date…="]);
  assert.ok(!labels("", { ...settings, showDatePicker: false }).includes("Pick a date…"));
  assert.deepEqual(labels("", { ...settings, suggestions: ["Next week", "no date at all", "Today"], showDatePicker: false }), ["Next week", "Today"]);
});

test("typing narrows to phrases, whatever their capitals", () => {
  for (const typed of ["next", "Next", "NEXT"]) {
    const found = labels(typed);
    assert.ok(found.includes("Next week") && found.includes("Next month") && found.includes("Next Friday"), `${typed}: ${found}`);
  }
  assert.deepEqual(list("next fr"), ["Next Friday=2027-01-08"]);
  assert.deepEqual(list("last mon"), ["Last month=2026-11-01", "Last Monday=2026-12-28"]);
  assert.deepEqual(list("fri"), ["Friday=2027-01-01"]);
  assert.deepEqual(list("mid ju"), ["Mid June=2027-06-15", "Mid July=2026-07-15"].map(item => item.replace("2026-07-15", "2027-07-15")));
  assert.deepEqual(list("end of mar"), ["End of March=2027-03-31"]);
  assert.deepEqual(labels("pick"), ["Pick a date…"]);
});

test("numbers offer steps ahead and back", () => {
  assert.deepEqual(list("in 5"), ["In 5 minutes=2026-12-30 14:10", "In 5 hours=2026-12-30 19:05", "In 5 days=2027-01-04", "In 5 weeks=2027-02-03",
    "In 5 months=2027-05-30", "In 5 years=2031-12-30"]);
  assert.deepEqual(labels("5 d"), ["In 5 days", "5 days ago"]);
  assert.deepEqual(labels("in 1 d"), ["In 1 day"]);
  assert.deepEqual(list("3 weeks ago"), ["3 weeks ago=2026-12-09"]);
});

test("time: writes a time alone", () => {
  assert.deepEqual(list("time"), ["time:now=14:05", "time:+15 minutes=14:20", "time:+1 hour=15:05", "time:-15 minutes=13:50", "time:-1 hour=13:05"]);
  assert.deepEqual(list("time:9pm"), ["time:9pm=21:00"]);
  assert.equal(suggestDates("time:now", settings, now)[0].kind, "time");
});

test("any other date is offered as typed, and what is no date opens no list", () => {
  assert.deepEqual(list("may 5"), ["may 5=2027-05-05"]);
  assert.deepEqual(list("tomorrow at 9"), ["tomorrow at 9=2026-12-31 09:00"]);
  for (const none of ["bob", "codemirror/state", "mike", "this week we shipped it", "next thing", "zz"]) assert.deepEqual(labels(none), [], none);
});

test("a date is written as the settings say", () => {
  const date = new Date(2026, 11, 31, 9), day = { date, hasTime: false }, time = { date, hasTime: true };
  const text = (value: typeof day, change: Partial<DateSettings> = {}, options: { alias?: string; cell?: boolean; plain?: boolean } = {}): string =>
    dateText(value, { ...settings, ...change }, options);
  assert.equal(text(day), "[[2026-12-31]]");
  assert.equal(text(day, {}, { alias: "tomorrow" }), "[[2026-12-31|tomorrow]]");
  assert.equal(text(day, {}, { alias: "tomorrow", cell: true }), "[[2026-12-31\\|tomorrow]]");
  assert.equal(text(time), "[[2026-12-31|2026-12-31 09:00]]", "a note is named by the day, the time shows");
  assert.equal(text(time, { appendTime: false }), "[[2026-12-31]]");
  assert.equal(text(day, { linkFolder: "/Daily/" }), "[[Daily/2026-12-31]]");
  assert.equal(text(day, { linkAlias: "MMM D" }), "[[2026-12-31|Dec 31]]");
  assert.equal(text(day, { link: false }), "2026-12-31");
  assert.equal(text(time, { link: false }), "2026-12-31 09:00");
  assert.equal(text(day, {}, { plain: true }), "2026-12-31");
  assert.equal(text(day, { format: "DD/MM/YYYY HH:mm" }), "[[31/12/2026 09-00]]", "a link's target cannot hold a colon");
  assert.equal(text(day, {}, { alias: "a]]b[c" }), "[[2026-12-31|ab c]]".replace("ab c", "abc"), "an alias cannot end its link");
});

test("a Markdown link keeps the words and points at the day's file", () => {
  const day = { date: new Date(2026, 11, 31, 12), hasTime: false };
  assert.equal(markdownDateLink(day, "tomorrow", settings, "Home.md"), "[tomorrow](2026-12-31.md)");
  assert.equal(markdownDateLink(day, "to[m]", { ...settings, linkFolder: "My days" }, "a/b/Home.md"), "[to\\[m\\]](../../My%20days/2026-12-31.md)");
});

test("the picker's box reads a date, with | for an alias", () => {
  assert.equal(parseDateInput("", settings, now)?.date.getDate(), 30, "empty is today");
  assert.deepEqual([parseDateInput("next friday | then", settings, now)?.alias, parseDateInput("next friday|", settings, now)?.alias], ["then", "next friday"]);
  assert.equal(parseDateInput("nonsense", settings, now), null);
});

test("settings that make no sense fall back", () => {
  const read = normalizeDateSettings({ enabled: "yes", trigger: "", format: "  ", weekStart: "monday", suggestions: ["Today", 5, " "], separator: "", timeFormat: 5 });
  assert.equal(read.enabled, true);
  assert.equal(read.trigger, "", "an empty trigger turns the list off");
  assert.equal(read.format, "YYYY-MM-DD");
  assert.equal(read.weekStart, 1);
  assert.deepEqual(read.suggestions, ["Today"]);
  assert.equal(read.separator, " ");
  assert.equal(read.timeFormat, "HH:mm");
  assert.equal(normalizeDateSettings(null).weekStart, 0);
});
