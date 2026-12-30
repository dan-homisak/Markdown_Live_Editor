import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_KNOWN_WIKI_TARGETS, MAX_WIKI_STATUS_TARGETS, WikiLinkAnswers } from "../shared/wikiLinkStatus";

const names = (count: number, prefix = "n"): string[] => Array.from({ length: count }, (_, index) => `${prefix}${index}`);
/** Asks as a table does, about all of its links, until it asks no more. */
function settle(answers: WikiLinkAnswers, links: readonly string[]): number {
  for (let rounds = 0; ; rounds++) {
    const batch = answers.room ? links.filter(link => answers.unanswered(link)).slice(0, MAX_WIKI_STATUS_TARGETS) : [];
    if (!batch.length) return rounds;
    assert.ok(rounds < 100, "the questions never end");
    answers.ask(batch);
    answers.apply(batch, batch.map(() => false));
  }
}

test("a table with more links than are kept is asked about once, and keeps its answers", () => {
  const answers = new WikiLinkAnswers(), links = names(MAX_KNOWN_WIKI_TARGETS * 2);
  assert.equal(settle(answers, links), MAX_KNOWN_WIKI_TARGETS / MAX_WIKI_STATUS_TARGETS);
  assert.ok(answers.missing(links[0]));
  assert.equal(settle(answers, links), 0);
});

test("the text still gets its answers then, and only the oldest make room", () => {
  const answers = new WikiLinkAnswers(), links = names(MAX_KNOWN_WIKI_TARGETS * 2), text = names(3, "text");
  settle(answers, links);
  answers.ask(text);
  answers.apply(text, [false, true, null]);
  assert.ok(text.every(link => !answers.unanswered(link)));
  assert.ok(answers.unanswered(links[0]) && !answers.unanswered(links[3]));
  assert.equal(settle(answers, links), 0);
});
