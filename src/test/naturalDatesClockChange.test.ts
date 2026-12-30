// The zone is set before any date is made: the clocks change on 2026-11-01 and 2027-03-14.
process.env.TZ = "America/New_York";
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDate } from "../shared/dateFormat";
import { parseNaturalDate } from "../shared/naturalDates";

const read = (phrase: string, now: Date): string => formatDate(parseNaturalDate(phrase, { now, weekStart: 0 })!.date, "YYYY-MM-DD HH:mm");

test("the zone of this file changes its clocks", () => {
  assert.notEqual(new Date(2027, 2, 13).getTimezoneOffset(), new Date(2027, 2, 15).getTimezoneOffset());
});

test("days and hours stay as named across a change of the clocks", () => {
  assert.equal(read("in 5 days at 9am", new Date(2027, 2, 10, 12)), "2027-03-15 09:00");
  assert.equal(read("in 5 days", new Date(2027, 2, 10, 23, 30)).slice(0, 10), "2027-03-15");
  assert.equal(read("in 5 days", new Date(2026, 9, 30, 0, 30)).slice(0, 10), "2026-11-04");
  assert.equal(read("next monday at 8:15", new Date(2027, 2, 10, 12)), "2027-03-15 08:15");
  assert.equal(read("in 24 hours", new Date(2027, 2, 13, 12)), "2027-03-14 13:00", "hours are counted, not read off the clock");
});

test("a named zone is still respected", () => {
  assert.equal(read("tomorrow at 5pm PST", new Date(2026, 11, 30, 12)), "2026-12-31 20:00");
});
