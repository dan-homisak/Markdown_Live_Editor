import assert from "node:assert/strict";
import test from "node:test";
import {
  applyInlinePlan, dateTriggerContext, InlinePlan, linkContext, planDateInsert, planLinkBackspace, planLinkCloseOvertype, planLinkCompletion,
  planLateTitle, planLinkFinish, planLinkOpen, planTitleInsert,
} from "../shared/inlineSuggestions";

/** `‸` marks the caret; two of them mark a selection. */
const at = (marked: string): { text: string; caret: number; from: number } => {
  const from = marked.indexOf("‸"), text = marked.replaceAll("‸", ""), last = marked.lastIndexOf("‸");
  return { text, from, caret: last === from ? from : last - 1 };
};
const after = (marked: string, plan: (text: string, caret: number, from: number) => InlinePlan | null): string | null => {
  const { text, caret, from } = at(marked), result = plan(text, caret, from);
  if (!result) return null;
  const next = applyInlinePlan(text, result);
  return `${next.slice(0, result.caret)}‸${next.slice(result.caret)}`;
};

test("a wikilink's target is what is typed after [[", () => {
  const context = (marked: string, cell = false) => { const { text, caret } = at(marked); return linkContext(text, caret, cell); };
  assert.deepEqual(context("See [[Pl‸]] now"), { from: 6, to: 8, query: "Pl", closer: 8 });
  assert.deepEqual(context("[[Pl‸an#Heading|Label]]"), { from: 2, to: 6, query: "Pl", closer: 20 });
  assert.deepEqual(context("[[Pl‸ [[x]]"), { from: 2, to: 4, query: "Pl", closer: -1 });
  assert.equal(context("[[Note|Lab‸]]"), null);
  assert.equal(context("\\[[No‸]]"), null);
  assert.deepEqual(context("[[Pl‸an\\|Label]]", true), { from: 2, to: 6, query: "Pl", closer: 13 }, "in a cell the separator is \\|");
  assert.equal(context("[[Note\\|Lab‸]]", true), null);
});

test("[[ brings its closing brackets, ] steps over them and Backspace takes them back", () => {
  assert.equal(after("See [‸", (text, caret) => planLinkOpen(text, caret)), "See [[‸]]");
  assert.equal(after("See [‸word", (text, caret) => planLinkOpen(text, caret)), null);
  assert.equal(after("[[Note‸]]", (text, caret) => planLinkCloseOvertype(text, caret)), "[[Note]‸]");
  assert.equal(after("x [[‸]] y", (text, caret) => planLinkBackspace(text, caret)), "x [‸ y");
});

test("a chosen note is written as its place needs it", () => {
  const choose = (marked: string, insert: string, cell = false) => after(marked, (text, caret) => planLinkCompletion(text, caret, insert, cell));
  assert.equal(choose("See [[Pl‸]] now", "Plan"), "See [[Plan]]‸ now");
  assert.equal(choose("See [[Pl‸", "Plan|Roadmap"), "See [[Plan|Roadmap]]‸");
  assert.equal(choose("[[Pl‸]]", "Plan|Roadmap", true), "[[Plan\\|Roadmap]]‸");
  assert.equal(choose("[[Pl‸an\\|Mine]]", "Plan|Roadmap", true), "[[Plan\\|Mine]]‸", "its own label stays");
  assert.equal(choose("[[Pl‸#Top|Mine]]", "Plan"), "[[Plan#Top|Mine]]‸");
});

test("Enter finishes a link as it was typed", () => {
  const finish = (marked: string) => after(marked, (text, caret) => planLinkFinish(text, caret));
  assert.equal(finish("See [[New note‸]] now"), "See [[New note]]‸ now");
  assert.equal(finish("See [[New note‸"), "See [[New note]]‸");
  assert.equal(finish("See [[New note ‸]]"), "See [[New note]]‸", "a space left by a title is dropped");
  assert.equal(finish("[[‸]]"), null, "an empty link is not finished");
  assert.equal(finish("[[  ‸]]"), null);
});

test("a title goes in at the caret of a link, and brings a link elsewhere", () => {
  const title = (marked: string, text = "2026-12-30 ") => after(marked, (line, caret, from) => planTitleInsert(line, from, caret, text));
  assert.equal(title("[[‸]]"), "[[2026-12-30 ‸]]");
  assert.equal(title("[[Standup ‸]]"), "[[Standup 2026-12-30 ‸]]");
  assert.equal(title("Met ‸ today"), "Met [[2026-12-30 ‸]] today");
  assert.equal(title("‸"), "[[2026-12-30 ‸]]");
  assert.equal(title("Met ‸Bob‸ today"), "Met [[2026-12-30 ‸]] today", "a selection is replaced, as typing does");
  assert.equal(title("[[Note|la‸bel]]"), null, "not in a link's label");
  assert.equal(title("[[Note]]‸"), "[[Note]][[2026-12-30 ‸]]");
});

test("a title that arrives late goes where it was asked for, before what was typed since", () => {
  const late = (asked: string, now: string): string | null => {
    const first = at(asked), next = at(now);
    const plan = planLateTitle({ text: first.text, from: first.from, to: first.caret }, { text: next.text, from: next.from, to: next.caret }, "2026-12-30 ");
    if (!plan) return null;
    const text = applyInlinePlan(next.text, plan);
    return `${text.slice(0, plan.caret)}‸${text.slice(plan.caret)}`;
  };
  assert.equal(late("Met ‸ today", "Met ‸ today"), "Met [[2026-12-30 ‸]] today");
  assert.equal(late("[[‸]]", "[[Stand‸]]"), "[[2026-12-30 Stand‸]]");
  assert.equal(late("Met ‸ today", "Met Bo‸ today"), "Met [[2026-12-30 Bo‸]] today");
  assert.equal(late("Met ‸Bob‸ today", "Met ‸Bob‸ today"), "Met [[2026-12-30 ‸]] today");
  assert.equal(late("Met ‸ today", "‸Met  today"), "[[2026-12-30 ‸]]Met  today", "a caret that moved away takes it along");
  assert.equal(late("Met ‸", "Now [[a|b‸]]"), null);
});

test("the trigger starts a date only where one can begin", () => {
  const context = (marked: string, trigger = "@") => { const { text, caret } = at(marked); return dateTriggerContext(text, caret, trigger); };
  assert.deepEqual(context("Due @‸"), { from: 4, to: 5, query: "" });
  assert.deepEqual(context("Due @next fri‸ and"), { from: 4, to: 13, query: "next fri" });
  assert.deepEqual(context("(@today‸)"), { from: 1, to: 7, query: "today" });
  for (const none of ["me@‸", "me@exa‸mple.com", "`@‸", "a.@x‸", "medium.com/@x‸", "@ ‸", "@  today‸", "[[@to‸]]", "[[Note|@to‸]]", "@today‸".replace("@", "@@"), "today‸"]) {
    assert.equal(context(none), null, none);
  }
  assert.deepEqual(context("[[Note]] @to‸"), { from: 9, to: 12, query: "to" });
  assert.deepEqual(context("Due ;;to‸", ";;"), { from: 4, to: 8, query: "to" }, "a trigger of two characters");
  assert.equal(context("Due to‸", ""), null, "no trigger, no list");
  assert.equal(context(`@${"x".repeat(80)}‸`), null);
});

test("a date replaces its trigger and leaves the caret after it", () => {
  assert.equal(after("Due @tomo‸ ok", (text, caret) => planDateInsert(text, caret, "@", "[[2026-12-31]]")), "Due [[2026-12-31]]‸ ok");
  assert.equal(after("Due ‸ ok", (text, caret) => planDateInsert(text, caret, "@", "x")), null);
});
