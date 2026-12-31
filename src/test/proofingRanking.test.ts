import assert from "node:assert/strict";
import { letterSwaps, misspellingDistance, rankSpellings } from "../host/proofingRanking";

// The words are what the engine offers for each misspelling, in its order.
assert.deepEqual(rankSpellings("wich", ["wish", "which", "wick"])[0], "which", "a left out letter beats another letter");
assert.deepEqual(rankSpellings("recieve", ["relieve", "receive", "recipe"])[0], "receive", "letters that changed places");
assert.deepEqual(rankSpellings("adress", ["dress", "address"])[0], "address", "a letter not doubled");
assert.deepEqual(rankSpellings("seperate", ["serrate", "separate"])[0], "separate", "one vowel for another");
assert.deepEqual(rankSpellings("hte", ["hate", "the", "he"])[0], "the", "the first two letters may change places as well");
assert.deepEqual(rankSpellings("happend", ["happen", "happened"])[0], "happened", "the last letter is rarely the wrong one");
assert.deepEqual(rankSpellings("workd", ["word", "work", "world", "worked"])[0], "worked", "the e of a past tense left out");
assert.deepEqual(rankSpellings("wether", ["wither", "weather", "whether"])[0], "whether", "a silent h left out");
assert.deepEqual(rankSpellings("teh", ["the", "ten", "the"]), ["the", "ten"], "each word once");
assert.ok(misspellingDistance("dont", "don't") < misspellingDistance("dont", "dent"), "an apostrophe is easily left out");
assert.equal(misspellingDistance("Word", "word"), 0, "capitals are no difference");

assert.deepEqual(letterSwaps("teh"), ["eth", "the"]);
assert.deepEqual(letterSwaps("Teh"), ["Eth", "The"], "the capital stays in front");
assert.deepEqual(letterSwaps("oo"), []);
assert.deepEqual(letterSwaps("iPhnoe"), [], "a word with capitals of its own is left alone");
assert.deepEqual(letterSwaps("dno't"), ["ndo't", "don't"], "an apostrophe does not change places");

console.log("Proofing ranking checks passed.");
