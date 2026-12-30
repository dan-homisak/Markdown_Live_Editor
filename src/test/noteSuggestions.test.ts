import assert from "node:assert/strict";
import { extractNoteMetadata, normalizeTag, noteProperties } from "../shared/noteMetadata";
import {
  countTags, isSuggestionRequest, isSuggestionResult, matchSuggestion, replaceNoteTags, suggestNotes, suggestTags, wikiLinkText,
} from "../shared/noteSuggestions";
import { createWikiNoteIndex, resolveWikiLinkPath } from "../shared/wikiLinkResolution";

// What a note declares: front matter tags and aliases, and #tags outside code.
{
  const note = extractNoteMetadata([
    "---", "tags:", "  - project", "  - '#reading'", "  - 2024", "aliases: [Plan B, The Plan]", "---",
    "Body with #inline and #nested/tag, #2024 and #a1.", "",
    "`#code` is not a tag, nor is a heading:", "# Heading", "",
    "```", "#fenced", "```", "",
    "~~~~", "#tilde", "~~~", "still #fenced", "~~~~", "",
    "url http://example.test/#anchor and x#glued and (#paren)", "#Project again",
  ].join("\n"));
  assert.deepEqual(note.tags, ["project", "reading", "inline", "nested/tag", "a1"],
    "front matter first; digits alone, code, headings, anchors and glued text are no tags; case folds to the first spelling");
  assert.deepEqual(note.aliases, ["Plan B", "The Plan"]);
}
assert.deepEqual(extractNoteMetadata("---\ntags: one, two three\nalias: Solo\n---\n").tags, ["one", "two", "three"],
  "a string of tags splits at commas and spaces");
assert.deepEqual(extractNoteMetadata("---\ntags: one, two three\nalias: Solo\n---\n").aliases, ["Solo"]);
assert.deepEqual(extractNoteMetadata("---\naliases: First, Second\n---\n").aliases, ["First", "Second"],
  "a string of aliases splits at commas only");
assert.deepEqual(extractNoteMetadata("﻿---\r\ntags: [crlf]\r\n---\r\nText #body\r\n").tags, ["crlf", "body"], "BOM and CRLF");
assert.deepEqual(extractNoteMetadata("---\ntags: [unclosed\n---\n#body").tags, ["body"], "invalid YAML declares nothing");
assert.deepEqual(extractNoteMetadata("---\ntags: [a]\nno closer\n#body").tags, ["body"], "an unclosed block is not front matter");
assert.deepEqual(extractNoteMetadata("#émigré and #日本 and #🚀launch").tags, ["émigré", "日本", "🚀launch"], "letters of any script, and emoji");
assert.deepEqual(extractNoteMetadata("").tags, []);
assert.deepEqual(extractNoteMetadata("---\ntags: [front]\n---\nBody #inline", { properties: false }).tags, ["inline"],
  "the text's tags alone, without the properties'");
assert.equal(normalizeTag("#a/b/"), "a/b");
assert.equal(normalizeTag("123"), null);
assert.equal(normalizeTag("has space"), null);
assert.equal(normalizeTag("/rooted"), null);

// How a query matches a name.
assert.equal(matchSuggestion("plan", "Plan")?.score, 100);
assert.deepEqual(matchSuggestion("pl", "Plan"), { score: 90, matches: [0, 2] });
assert.deepEqual(matchSuggestion("no", "Deep Note"), { score: 80, matches: [5, 7] }, "a word's start");
assert.deepEqual(matchSuggestion("ee", "Deep Note"), { score: 70, matches: [1, 3] });
assert.deepEqual(matchSuggestion("note deep", "Deep Note"), { score: 60, matches: [0, 4, 5, 9] }, "every word, in any order");
assert.deepEqual(matchSuggestion("dpn", "Deep Note"), { score: 36, matches: [0, 1, 3, 4, 5, 6] }, "letters in order");
assert.equal(matchSuggestion("xyz", "Deep Note"), null);
assert.deepEqual(matchSuggestion("", "Anything"), { score: 0, matches: [] });
assert.deepEqual(matchSuggestion("i", "İstanbul")?.matches, [], "no offsets when lowercasing changes the length");

// Which text a suggestion writes: the shortest that names the file from this note.
const paths = ["Home.md", "Alpha.md", "projects/Alpha.md", "projects/Plan.md", "projects/Beta.md", "archive/Beta.md",
  "notes/Deep Note.md", "attachments/diagram.png", "data.txt", ".hidden/Secret.md", "odd/Bad#Name.md", "Café.md"];
const index = createWikiNoteIndex(paths);
assert.equal(wikiLinkText("Alpha.md", "Home.md", index), "Alpha");
assert.equal(wikiLinkText("projects/Alpha.md", "Home.md", index), "projects/Alpha", "the root note takes the bare name");
assert.equal(wikiLinkText("projects/Plan.md", "Home.md", index), "Plan");
assert.equal(wikiLinkText("archive/Beta.md", "Home.md", index), "Beta", "the one a bare name already opens");
assert.equal(wikiLinkText("projects/Beta.md", "Home.md", index), "projects/Beta");
assert.equal(wikiLinkText("projects/Beta.md", "projects/Plan.md", index), "Beta", "beside the linking note");
assert.equal(wikiLinkText("attachments/diagram.png", "Home.md", index), "diagram.png", "another file keeps its extension");
for (const path of paths) {
  assert.equal(resolveWikiLinkPath(wikiLinkText(path, "projects/Plan.md", index), "projects/Plan.md", index), path,
    `the written text opens ${path} again`);
}

// Notes for a wikilink being typed.
const labels = (query: string, metadata?: Map<string, { tags: string[]; aliases: string[] }>) =>
  suggestNotes(query, "Home.md", index, metadata).map(item => `${item.label}:${item.detail}:${item.insert}:${item.type}`);
assert.deepEqual(labels(""), [
  "Alpha::Alpha:note", "Alpha:projects:projects/Alpha:note", "Beta:archive:Beta:note", "Beta:projects:projects/Beta:note",
  "Café::Café:note", "Deep Note:notes:Deep Note:note", "Home::Home:note", "Plan:projects:Plan:note",
  "diagram.png:attachments:diagram.png:file",
], "every note by name, then attachments; hidden folders, names a link cannot hold and other files are left out");
assert.deepEqual(labels("pl").slice(0, 1), ["Plan:projects:Plan:note"]);
assert.deepEqual(labels("note"), ["Deep Note:notes:Deep Note:note"]);
assert.deepEqual(labels("projects/"), ["Beta:projects:projects/Beta:note", "Plan:projects:Plan:note", "Alpha:projects:projects/Alpha:note"],
  "a folder in the query matches the path; among equals the shorter name first");
assert.deepEqual(labels("cafe"), [], "accents are not folded away");
assert.deepEqual(labels("CAFÉ"), ["Café::Café:note"]);
const metadata = new Map([["projects/Plan.md", { tags: [], aliases: ["Roadmap", "Master plan"] }]]);
assert.deepEqual(labels("road", metadata), ["Roadmap:Plan:Plan|Roadmap:alias"], "an alias writes [[Note|Alias]]");
assert.deepEqual(labels("plan", metadata), ["Plan:projects:Plan:note", "Master plan:Plan:Plan|Master plan:alias"]);
assert.deepEqual(suggestNotes("de no", "Home.md", index)[0].matches, [0, 2, 5, 7]);
assert.deepEqual(labels("road", new Map([["projects/Plan.md", { tags: [], aliases: ["Road [draft]", "Road]]x", "Roadmap"] }]])),
  ["Roadmap:Plan:Plan|Roadmap:alias"], "an alias a wikilink cannot hold is not offered");
assert.equal(suggestNotes("", "Home.md", createWikiNoteIndex(Array.from({ length: 80 }, (_, n) => `n${n}.md`))).length, 50, "at most fifty");

// Tags for a tag being typed.
const tags = countTags([
  { tags: ["project", "reading"], aliases: [] }, { tags: ["Project", "work/project-x"], aliases: [] },
  { tags: ["project"], aliases: [] }, { tags: ["zzz"], aliases: [] },
]);
assert.deepEqual(tags.find(tag => tag.name.toLowerCase() === "project"), { name: "project", count: 3 }, "once per note, in its most used spelling");
const tagLabels = (query: string, exclude: string[] = []) => suggestTags(query, tags, exclude).map(item => item.label);
assert.deepEqual(tagLabels(""), ["project", "reading", "work/project-x", "zzz"], "most used first, then by name");
assert.deepEqual(tagLabels("pro"), ["project", "work/project-x"], "a part after / starts a word");
assert.deepEqual(tagLabels("#pro"), ["project", "work/project-x"], "a typed # is not part of the tag");
assert.deepEqual(tagLabels("", ["#Project", "zzz"]), ["reading", "work/project-x"], "tags the note lists are not offered");
assert.deepEqual(suggestTags("pro", tags)[0], { label: "project", detail: "", insert: "project", type: "tag", matches: [0, 3] });
// The note being edited counts by its text now, and its properties not at all: they are listed or being typed.
const adjusted = replaceNoteTags(tags, ["project", "pro"], ["inline"]);
assert.deepEqual(adjusted.map(tag => `${tag.name}:${tag.count}`).sort(),
  ["inline:1", "project:2", "reading:1", "work/project-x:1", "zzz:1"]);
assert.deepEqual(replaceNoteTags(tags, ["zzz"], []).map(tag => tag.name).includes("zzz"), false, "a tag only that note had is gone");

// Messages are checked before they are used.
const request = { type: "requestSuggestions", sessionToken: "t", requestId: 1, kind: "note", query: "a", exclude: [] };
assert.ok(isSuggestionRequest(request));
assert.equal(isSuggestionRequest({ ...request, kind: "heading" }), false);
assert.equal(isSuggestionRequest({ ...request, requestId: 0 }), false);
assert.equal(isSuggestionRequest({ ...request, query: "x".repeat(201) }), false);
assert.equal(isSuggestionRequest({ ...request, exclude: [1] }), false);
assert.ok(isSuggestionRequest({ ...request, kind: "title", title: { line: 4, selection: "", template: "Date" } }));
assert.equal(isSuggestionRequest({ ...request, kind: "title" }), false, "a title needs its place");
assert.equal(isSuggestionRequest({ ...request, kind: "title", title: { line: -1, selection: "" } }), false);
assert.equal(isSuggestionRequest({ ...request, title: { line: 4, selection: "" } }), false, "and nothing else does");
const result = { type: "suggestions", requestId: 1, items: [{ label: "ab", detail: "", insert: "ab", type: "note", matches: [0, 1] }] };
assert.ok(isSuggestionResult(result));
assert.equal(isSuggestionResult({ ...result, items: [{ ...result.items[0], matches: [0, 3] }] }), false, "offsets stay in the label");
assert.equal(isSuggestionResult({ ...result, items: [{ ...result.items[0], matches: [1, 1] }] }), false);
assert.equal(isSuggestionResult({ ...result, items: [{ ...result.items[0], type: "heading" }] }), false);

console.log("Note suggestion checks passed: metadata, matching, link text, notes, aliases, tags and messages.");

// A property is what was written, not the number it can be read as.
assert.deepEqual(noteProperties("---\nversion: 1.10\nid: 0012\nlist: [1.0, two]\nyes: true\nday: 2026-12-30\n---\n"),
  { version: "1.10", id: "0012", list: ["1.0", "two"], yes: true, day: "2026-12-30" });
