import assert from "node:assert/strict";
import test from "node:test";
import {
  DateCommand, dateCommandText, DateSettings, dateText, DEFAULT_DATE_SETTINGS, keptWords, markdownDateLink, monthDays, normalizeDateSettings,
  parseDateInput, pickedDateText, suggestDates, wordRange,
} from "../shared/dateSuggestions";

const now = new Date(2026, 11, 30, 14, 5);
const settings: DateSettings = { ...DEFAULT_DATE_SETTINGS, link: true };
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
  assert.deepEqual(list("mid ju"), ["Mid June=2027-06-15", "Mid July=2026-07-15"], "a month alone is the nearest one");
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
  assert.equal(text(time), "[[2026-12-31 09-00|2026-12-31 09:00]]", "a time has a note of its own, whose name cannot hold a colon");
  assert.equal(text(time, {}, { alias: "at nine", cell: true }), "[[2026-12-31 09-00\\|at nine]]");
  assert.equal(text(time, { timeNoteFormat: "YYYYMMDDHHmm", linkFolder: "log" }), "[[log/202612310900|2026-12-31 09:00]]");
  assert.equal(text(time, { timeFormat: "HHmm", timeNoteFormat: "YYYY-MM-DD HHmm" }), "[[2026-12-31 0900]]", "no label that says the same");
  assert.equal(text(time, { timeNote: "day" }), "[[2026-12-31|2026-12-31 09:00]]", "or it links to the day's note");
  assert.equal(text(time, { appendTime: false }), "[[2026-12-31]]");
  assert.equal(text(day, { linkFolder: "/Daily/" }), "[[Daily/2026-12-31]]");
  assert.equal(text(day, { linkFolder: "journal\\days\\" }), "[[journal/days/2026-12-31]]");
  assert.equal(text(day, { linkAlias: "MMM D" }), "[[2026-12-31|Dec 31]]");
  assert.equal(text(day, { link: false }), "2026-12-31");
  assert.equal(text(time, { link: false }), "2026-12-31 09:00");
  assert.equal(text(day, {}, { plain: true }), "2026-12-31");
  assert.equal(text(day, { format: "DD/MM/YYYY HH:mm" }), "[[31/12/2026 09-00]]", "a link's target cannot hold a colon");
  assert.equal(text(day, {}, { alias: "a]]b[c" }), "[[2026-12-31|ab c]]".replace("ab c", "abc"), "an alias cannot end its link");
});

test("a date is plain text unless the settings ask for links", () => {
  const plain = DEFAULT_DATE_SETTINGS, value = suggestDates("now", plain, now)[0].value!;
  assert.equal(dateText(value, plain), "2026-12-30 14:05");
  assert.equal(dateText(value, plain, { alias: "now" }), "2026-12-30 14:05");
  assert.equal(dateText({ date: now, hasTime: false }, plain), "2026-12-30");
  assert.equal(dateCommandText("wikilink", "today", plain, now, { cell: false, notePath: "" }), "[[2026-12-30]]", "a command that says link writes one");
});

test("now and today are two notes, and as many as there are times", () => {
  const target = (words: string, at: Date): string => /^\[\[([^|\]]+)/u.exec(dateText(suggestDates(words, settings, at)[0].value!, settings))![1];
  const later = new Date(2026, 11, 30, 15, 49);
  assert.deepEqual([target("today", now), target("now", now), target("now", later)], ["2026-12-30", "2026-12-30 14-05", "2026-12-30 15-49"]);
});

test("a Markdown link keeps the words and points at the day's file", () => {
  const day = { date: new Date(2026, 11, 31, 12), hasTime: false };
  assert.equal(markdownDateLink(day, "tomorrow", settings, "Home.md"), "[tomorrow](2026-12-31.md)");
  assert.equal(markdownDateLink(day, "to[m]", { ...settings, linkFolder: "My days" }, "a/b/Home.md"), "[to\\[m\\]](../../My%20days/2026-12-31.md)");
  assert.equal(markdownDateLink(day, "tomorrow", { ...settings, format: "YYYY/MM-DD" }, "a/Home.md"), "[tomorrow](../2026/12-31.md)", "the same file as the wikilink's");
  assert.equal(markdownDateLink({ ...day, hasTime: true }, "at noon", settings, "Home.md"), "[at noon](2026-12-31%2012-00.md)", "for a time as well");
});

test("the picker's box reads a date, with | for an alias", () => {
  assert.equal(parseDateInput("", settings, now)?.date.getDate(), 30, "empty is today");
  assert.deepEqual([parseDateInput("next friday | then", settings, now)?.alias, parseDateInput("next friday|", settings, now)?.alias], ["then", "next friday"]);
  assert.equal(parseDateInput("nonsense", settings, now), null);
});

test("settings that make no sense fall back", () => {
  const read = normalizeDateSettings({ enabled: "yes", trigger: "", format: "  ", weekStart: "monday", suggestions: ["Today", 5, " "], separator: "", timeFormat: 5, timeNote: "week", timeNoteFormat: " " });
  assert.equal(read.enabled, true);
  assert.equal(read.trigger, "", "an empty trigger turns the list off");
  assert.equal(read.format, "YYYY-MM-DD");
  assert.equal(read.weekStart, 1);
  assert.deepEqual(read.suggestions, ["Today"]);
  assert.equal(read.separator, " ");
  assert.equal(read.timeFormat, "HH:mm");
  assert.deepEqual([read.timeNote, read.timeNoteFormat], ["own", "YYYY-MM-DD HH-mm"]);
  assert.equal(normalizeDateSettings({ timeNote: "day" }).timeNote, "day");
  assert.equal(normalizeDateSettings(null).weekStart, 0);
});

test("the picker writes its own format, once with a time", () => {
  const at = (hasTime: boolean, alias?: string) => ({ date: now, hasTime, alias }), choice = (format: string, link = true) => ({ format, link });
  assert.equal(pickedDateText(at(false), settings, choice("YYYY-MM-DD"), false), "[[2026-12-30]]");
  assert.equal(pickedDateText(at(true), settings, choice("YYYY-MM-DD", false), false), "2026-12-30 14:05");
  assert.equal(pickedDateText(at(true), settings, choice("D MMM HH:mm", false), false), "30 Dec 14:05", "not a second time");
  assert.equal(pickedDateText(at(true), settings, choice("[Homework] DDDD", false), false), "Homework 364 14:05", "letters in brackets are no time");
  assert.equal(pickedDateText(at(true), settings, choice("D MMM HH:mm"), false), "[[2026-12-30 14-05|30 Dec 14:05]]", "the note that @now links to");
  assert.equal(pickedDateText(at(true), { ...settings, timeNote: "day" }, choice("D MMM HH:mm"), true), "[[2026-12-30\\|30 Dec 14:05]]");
  assert.equal(pickedDateText(at(false, "then"), settings, choice("YYYY-MM-DD"), true), "[[2026-12-30\\|then]]");
  assert.equal(pickedDateText(at(false), settings, choice("  "), false), "[[2026-12-30]]", "an empty format is the usual one");
});

test("Shift keeps the words that stand for the date", () => {
  assert.equal(keptWords("Next Friday", "next  friday "), "next friday");
  assert.equal(keptWords("Tomorrow", "tom"), "Tomorrow");
});

test("a month is shown in whole weeks", () => {
  const shown = (weekStart: number): string[] => [monthDays(2026, 11, weekStart)[0], monthDays(2026, 11, weekStart)[41]].map(date => dateText({ date, hasTime: false }, settings, { plain: true }));
  assert.deepEqual(shown(0), ["2026-11-29", "2027-01-09"]);
  assert.deepEqual(shown(1), ["2026-11-30", "2027-01-10"]);
  assert.equal(monthDays(2026, 1, 0)[0].getDate(), 1, "February 2026 starts on a Sunday");
});

test("commands write the selected words as a date", () => {
  const run = (command: Exclude<DateCommand, "pick">, words = "", cell = false) => dateCommandText(command, words, settings, now, { cell, notePath: "projects/Plan.md" });
  assert.equal(run("wikilink", "tomorrow"), "[[2026-12-31]]");
  assert.equal(run("wikilink", "today at 5pm", true), "[[2026-12-30 17-00\\|2026-12-30 17:00]]");
  assert.equal(run("markdownLink", "Tomorrow"), "[Tomorrow](2026-12-31.md)");
  assert.equal(run("plain", "today at 5pm"), "2026-12-30 17:00");
  assert.equal(run("parsedTime", "in 15 minutes"), "14:20");
  assert.equal(run("parsedTime", "tomorrow"), null, "a day has no time");
  assert.equal(run("wikilink", "meeting"), null);
  assert.deepEqual([run("now"), run("today"), run("time")], ["2026-12-30 14:05", "2026-12-30", "14:05"]);
});

test("without a selection a command takes the word at the caret", () => {
  const word = (text: string, offset: number): string => { const { from, to } = wordRange(text, offset); return text.slice(from, to); };
  assert.equal(word("Due tomorrow.", 6), "tomorrow");
  assert.equal(word("Due 2026-12-30, ok", 4), "2026-12-30");
  assert.equal(word("Due  ok", 4), "");
});
