import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ProofingService } from "../host/proofingService";
import type { ProofingRules, ProseIssue } from "../shared/proofing";

// The worker and the engine as they ship; `npm test` builds them first.
const DIST = path.join(process.cwd(), "dist"), WORKER = path.join(DIST, "proofingWorker.js"), ENGINE = path.join(DIST, "harper.wasm");
const RULES: ProofingRules = { spelling: true, grammar: true, style: false, dialect: "american", customWords: [], disabledRules: [] };
const service = new ProofingService(WORKER, ENGINE, assert.fail), use = service.use();
test.after(() => use.dispose());

const issuesIn = async (text: string, rules: Partial<ProofingRules> = {}, fragment = false): Promise<readonly ProseIssue[]> => {
  const answer = await service.check({ ...RULES, ...rules }, [{ text, fragment }]);
  assert.ok(answer, "the engine answers");
  return answer[0];
};
/** Each issue as `problem>first suggestion`. */
const brief = async (text: string, rules: Partial<ProofingRules> = {}, fragment = false): Promise<string[]> =>
  (await issuesIn(text, rules, fragment)).map(issue => `${text.slice(issue.from, issue.to)}>${issue.suggestions[0] ?? ""}`);

test("misspelled words, with the word that was meant first", async () => {
  // The common misspellings of English word lists.
  const pairs = ("teh the;recieve receive;seperate separate;definately definitely;occured occurred;wich which;adress address;becuase because;" +
    "beleive believe;calender calendar;goverment government;happend happened;immediatly immediately;knowlege knowledge;libary library;" +
    "neccessary necessary;noticable noticeable;occassion occasion;posession possession;prefered preferred;publically publicly;recomend recommend;" +
    "refered referred;relevent relevant;succesful successful;suprise surprise;tommorow tomorrow;truely truly;untill until;wierd weird;" +
    "accomodate accommodate;acheive achieve;arguement argument;begining beginning;concensus consensus;enviroment environment;existance existence;" +
    "foriegn foreign;independant independent;hte the;thier their;adn and;taht that;freind friend;langauge language").split(";").map(pair => pair.split(" "));
  const wrong: string[] = [];
  for (const [misspelled, meant] of pairs) {
    const issue = (await issuesIn(`We wrote ${misspelled} here.`)).find(issue => issue.from === 9);
    if (issue?.kind !== "spelling" || issue.suggestions[0] !== meant) wrong.push(`${misspelled}: ${issue?.suggestions.join(", ") ?? "not found"}`);
  }
  assert.ok(wrong.length <= 3, `at most three of ${pairs.length} do not have the right word first:\n${wrong.join("\n")}`);
});

test("offsets are the editor's, after characters of two units and stand-in words", async () => {
  const text = "A 😀 smile and `x` and recieve it.", [issue] = await issuesIn(text);
  assert.equal(text.slice(issue.from, issue.to), "recieve");
});

test("grammar, with a reason", async () => {
  assert.deepEqual(await brief("I could of gone."), ["could of>could have"]);
  assert.deepEqual(await brief("He go to the the store."), ["go>goes", "the the>the"]);
  const [issue] = await issuesIn("An book is here.");
  assert.equal(issue.kind, "grammar");
  assert.ok(issue.message.length > 10 && issue.rule === "AnA");
  const [their] = await issuesIn("Their going to be here soon.");
  assert.deepEqual(their.suggestions, ["They're"], "suggestions that differ only in a space are one");
});

test("what is written so on purpose is no mistake", async () => {
  assert.deepEqual(await brief("The XJQZ and the QZX's x86z run on `x` here."), []);
  assert.deepEqual(await brief("words without a sentence", {}, true), []);
  assert.deepEqual(await brief("It moved by 0.5 px and took 0.2 s now."), []);
});

test("each kind has its switch", async () => {
  const text = "I could of recieve it.";
  assert.deepEqual(await brief(text, { grammar: false }), ["recieve>receive"]);
  assert.deepEqual(await brief(text, { spelling: false }), ["could of>could have"]);
  assert.deepEqual(await brief(text, { spelling: false, grammar: false }), []);
  assert.deepEqual(await brief(text, { disabledRules: ["ModalOf"] }), ["recieve>receive"]);
  const plain = "We sell apples, pears and plums.";
  assert.deepEqual(await brief(plain), [], "advice is off unless asked for");
  assert.ok((await issuesIn(plain, { style: true })).some(issue => issue.rule === "OxfordComma"));
});

test("dialects", async () => {
  assert.deepEqual(await brief("The colour is nice."), ["colour>color"]);
  assert.deepEqual(await brief("The colour is nice.", { dialect: "british" }), []);
  assert.deepEqual(await brief("The color is nice.", { dialect: "british" }), ["color>colour"]);
  assert.deepEqual(await brief("The colour is nice."), ["colour>color"], "and back");
});

test("custom words", async () => {
  assert.deepEqual((await issuesIn("Use kubectl here.")).length, 1);
  assert.deepEqual(await brief("Use kubectl and Kubectl and kubectl's and kubectl’s here.", { customWords: ["kubectl"] }), []);
  assert.deepEqual((await issuesIn("Brevika and brevika.", { customWords: ["Brevika"] })).map(issue => issue.from), [12], "a name keeps its capital");
  assert.deepEqual((await issuesIn("Use kubectl here.")).length, 1, "a word taken out counts again");
});

test("many texts in one question keep their places, and questions with other rules do not mix", async () => {
  const [first, second] = await Promise.all([
    service.check(RULES, [{ text: "Fine.", fragment: false }, { text: "A recieve.", fragment: false }, { text: "Good.", fragment: false }]),
    service.check({ ...RULES, spelling: false }, [{ text: "A recieve.", fragment: false }]),
  ]);
  assert.deepEqual(first?.map(issues => issues.length), [0, 1, 0]);
  assert.deepEqual(second?.map(issues => issues.length), [0]);
});

test("without an engine nothing is claimed, and it is not tried forever", async () => {
  const errors: string[] = [], broken = new ProofingService(WORKER, path.join(DIST, "no-such-engine.wasm"), error => errors.push(error));
  assert.equal(await broken.check(RULES, [{ text: "A recieve.", fragment: false }]), null, "nobody uses it yet");
  const using = broken.use();
  for (let attempt = 0; attempt < 5; attempt++) assert.equal(await broken.check(RULES, [{ text: "A recieve.", fragment: false }]), null);
  assert.equal(errors.length, 3);
  using.dispose();
});

test("the last editor leaving ends the worker", async () => {
  const other = new ProofingService(WORKER, ENGINE, assert.fail), using = other.use();
  const unanswered = other.check(RULES, [{ text: "A recieve.", fragment: false }]);
  using.dispose();
  assert.equal(await unanswered, null);
});

test("a text that ends the engine is not held against the others", async () => {
  // A worker that fails on one text and never answers for another.
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "mlrt-proofing-")), "worker.js"), errors: string[] = [];
  writeFileSync(file, `require("node:worker_threads").parentPort.on("message", ({ id, queries }) => {
    if (queries[0].text === "fails") throw new Error("engine");
    if (queries[0].text !== "hangs") require("node:worker_threads").parentPort.postMessage({ id, issues: queries.map(() => []) });
  });`);
  const failing = new ProofingService(file, "", error => errors.push(error), 1500), used = failing.use();
  const ask = (text: string): Promise<unknown> => failing.check(RULES, [{ text, fragment: false }]);
  for (let turn = 0; turn < 4; turn++) {
    assert.equal(await ask("fails"), null);
    assert.deepEqual(await ask("fine"), [[]], `an answer after ${turn + 1} failures, none of them in a row`);
  }
  assert.equal(await ask("hangs"), null, "an engine that does not answer is ended");
  assert.deepEqual(await ask("fine"), [[]]);
  for (let turn = 0; turn < 3; turn++) assert.equal(await ask("fails"), null);
  assert.equal(await ask("fine"), null, "three failures in a row end the checking");
  assert.equal(errors.length, 8);
  used.dispose();
});
