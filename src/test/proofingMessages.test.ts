import assert from "node:assert/strict";
import { ignoreAllKey, ignoreOnceKey, isCheckProseMessage, isProofingActionMessage, MAX_QUERIES, ProseIssue, removalRange, selectionAsksFor } from "../shared/proofing";

const query = { text: "Some text.", fragment: false };
const check = { type: "checkProse", sessionToken: "t", requestId: 1, queries: [query] };
assert.equal(isCheckProseMessage(check), true);
for (const wrong of [null, { ...check, type: "x" }, { ...check, requestId: 1.5 }, { ...check, sessionToken: 1 }, { ...check, queries: [] }, { ...check, queries: [{ text: 1, fragment: false }] },
  { ...check, queries: [{ text: "a" }] }, { ...check, queries: Array(MAX_QUERIES + 1).fill(query) }, { ...check, queries: Array(5).fill({ text: "a".repeat(50_000), fragment: false }) }]) {
  assert.equal(isCheckProseMessage(wrong), false, JSON.stringify(wrong)?.slice(0, 80));
}

const act = (rest: object): boolean => isProofingActionMessage({ type: "proofingAction", sessionToken: "t", ...rest });
assert.equal(act({ action: "addWord", word: "kubectl" }), true);
assert.equal(act({ action: "addWord", word: "a\nb" }), false, "a word is on one row");
assert.equal(act({ action: "addWord", word: "" }), false);
assert.equal(act({ action: "addWord", word: "a".repeat(101) }), false);
assert.equal(act({ action: "disableRule", rule: "AnA" }), true);
assert.equal(act({ action: "disableRule", rule: "../x" }), false);
assert.equal(act({ action: "toggle", setting: "underlines", value: false }), true);
assert.equal(act({ action: "toggle", setting: "customWords", value: false }), false, "only the two switches of the menu");
assert.equal(act({ action: "ignore", key: "all:spelling:teh" }), true);
assert.equal(act({ action: "ignore", key: "x".repeat(401) }), false);
assert.equal(act({ action: "openSettings" }), true);
assert.equal(act({ action: "run" }), false);

const issue = (text: string, problem: string, kind: ProseIssue["kind"] = "spelling"): ProseIssue =>
  ({ from: text.indexOf(problem), to: text.indexOf(problem) + problem.length, kind, rule: "Rule", message: "", suggestions: [] });
const text = "One teh in a row that is quite long, and more of it.";
assert.equal(ignoreAllKey(text, issue(text, "teh")), ignoreAllKey("Another teh.", issue("Another teh.", "teh")), "the same word anywhere");
assert.notEqual(ignoreOnceKey(text, issue(text, "teh")), ignoreOnceKey("Another teh.", issue("Another teh.", "teh")), "one place alone");
assert.equal(ignoreOnceKey(text, issue(text, "teh")), ignoreOnceKey(`${text} And a new sentence.`, issue(text, "teh")), "a change elsewhere keeps it");
assert.notEqual(ignoreAllKey(text, issue(text, "teh")), ignoreAllKey(text, issue(text, "teh", "grammar")));

const asks = (selected: string, problem: string, within = "I could of recieve it."): boolean =>
  selectionAsksFor(within, { from: within.indexOf(selected), to: within.indexOf(selected) + selected.length }, issue(within, problem));
assert.equal(asks("recieve", "recieve"), true, "the word");
assert.equal(asks("recieve ", "recieve"), true, "a double click on Windows takes the space as well");
assert.equal(asks("of", "could of"), true, "one word of a phrase");
assert.equal(asks("could of", "could of"), true);
assert.equal(asks("reci", "recieve"), false, "part of a word");
assert.equal(asks("of recieve", "recieve"), false, "more than the issue");
assert.equal(selectionAsksFor("a b", { from: 1, to: 2 }, { from: 0, to: 3 }), false, "nothing but space");

const without = (source: string, word: string): string => {
  const at = source.indexOf(word), range = removalRange(source, at, at + word.length);
  return source.slice(0, range.from) + source.slice(range.to);
};
assert.equal(without("It is very good.", "very"), "It is good.");
assert.equal(without("Very good.", "Very"), "good.");
assert.equal(without("So good very.", "very"), "So good.");
assert.equal(without("a(very)b", "very"), "a()b");

console.log("Proofing message checks passed.");
