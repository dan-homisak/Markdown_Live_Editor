import assert from "node:assert/strict";
import { test } from "node:test";
import { Choice, comparisonChoices, NO_VERSIONS, readRememberedChoice, readSavedEntries, relativeTime, rememberedChoice, savedAt,
  savedVersionsFolder, Version, Versions, versionTitle } from "../shared/comparisonChoices";

const now = new Date(2026, 5, 15, 14, 30).getTime(), minute = 60_000, hour = 60 * minute, day = 24 * hour;
const save = (index: number): Version => ({ kind: "save", ref: `a${100 + index}.md`, name: "File Saved", time: now - (index + 1) * hour });
const commit = (index: number): Version => ({ kind: "commit", ref: `${index}`.repeat(40), hash: `${index}`.repeat(7), name: `Change ${index}`, time: now - index * day });
const branch = (name: string, kind: "branch" | "remote" = "branch"): Version => ({ kind, ref: name, name, hash: "abcdef0", time: now - day });
const full: Versions = {
  disk: { kind: "disk", name: "Last Save" }, index: { kind: "index", name: "Staged" },
  head: { kind: "head", ref: "HEAD", name: "The last change", hash: "1234567", time: now - 2 * hour },
  base: { kind: "base", ref: "f".repeat(40), name: "base", hash: "fffffff", from: "main" },
  saves: Array.from({ length: 9 }, (_, index) => save(index)), commits: [1, 2, 3].map(commit),
  branches: ["main", "topic", "one", "two", "three", "four", "last"].map(name => branch(name)), tags: [{ kind: "tag", ref: "v1", name: "v1" }],
};
const list = (versions: Versions, options: Partial<Parameters<typeof comparisonChoices>[1]> = {}): Choice[] =>
  comparisonChoices(versions, { typed: "", opened: new Set(), now, locale: "en-US", ...options });
const labels = (choices: Choice[]): string[] => choices.map(choice => choice.type === "separator" ? `-- ${choice.label}` : choice.label);

test("each section shows its newest rows and says how many more there are", () => {
  assert.deepEqual(labels(list(full)), [
    "-- this file", "Last Save", "Staged Changes", "Last Commit", "Start of This Branch",
    "-- saved versions", "Today, 1:30 PM", "Today, 12:30 PM", "Today, 11:30 AM", "Today, 10:30 AM", "Today, 9:30 AM", "Show 4 More Saved Versions...",
    "-- commits of this file", "Change 1", "Change 2", "Change 3",
    "-- branches", "main", "topic", "one", "two", "three", "Show 2 More Branches...",
    "-- tags", "v1", "-- something else", "Another File..."]);
});

test("typing searches every row, and an opened section shows all of its own", () => {
  assert.ok(labels(list(full, { typed: "la" })).includes("last"));
  const opened = labels(list(full, { opened: new Set(["branches"]) }));
  assert.ok(opened.includes("last") && opened.includes("Show 4 More Saved Versions...") && !opened.includes("Show 2 More Branches..."));
});

test("one row more is shown instead of a row that says so", () => {
  const six = labels(list({ ...NO_VERSIONS, saves: full.saves.slice(0, 6) }));
  assert.equal(six.filter(label => label.startsWith("Today")).length, 6);
  assert.ok(!six.some(label => label.startsWith("Show")));
});

test("the last choice stands first and only there", () => {
  for (const remembered of [{ kind: "branch", ref: "last" }, { kind: "head" }, { kind: "base" }] as const) {
    const choices = labels(list(full, { remembered })), label = remembered.kind === "branch" ? "last" : remembered.kind === "head" ? "Last Commit" : "Start of This Branch";
    assert.deepEqual(choices.slice(0, 3), ["-- recently used", label, "-- this file"]);
    assert.equal(choices.filter(other => other === label).length, 1);
  }
  assert.equal(labels(list(full, { remembered: { kind: "branch", ref: "gone" } }))[0], "-- this file");
});

test("only a choice that means something for another file is remembered", () => {
  assert.equal(rememberedChoice(save(0)), undefined);
  assert.equal(rememberedChoice(commit(1)), undefined);
  assert.deepEqual(rememberedChoice(full.head!), { kind: "head" });
  assert.deepEqual(rememberedChoice(full.base!), { kind: "base" });
  assert.deepEqual(rememberedChoice(branch("origin/main", "remote")), { kind: "remote", ref: "origin/main" });
  for (const damaged of [undefined, null, "head", {}, { kind: "save", ref: "x" }, { kind: "branch", ref: 3 }]) assert.equal(readRememberedChoice(damaged), undefined);
  assert.deepEqual(readRememberedChoice({ kind: "tag", ref: "v1" }), { kind: "tag", ref: "v1" });
});

test("a commit can be named that is not in the list", () => {
  const named = (typed: string, versions = full): string | undefined => {
    const last = list(versions, { typed }).at(-1)!;
    return last.type === "revision" ? last.ref : undefined;
  };
  for (const typed of ["1a2b", "HEAD~3", "@^", "main~2", " deadbeef "]) assert.equal(named(typed), typed.trim());
  for (const typed of ["main", "last commit", "abc", "", "--output=x~1"]) assert.equal(named(typed), undefined);
  assert.equal(named("1a2b", NO_VERSIONS), undefined, "without a repository");
});

test("a file without versions can still be compared with another one", () => {
  assert.deepEqual(labels(list(NO_VERSIONS)), ["-- something else", "Another File..."]);
});

test("rows and titles say which version it is", () => {
  const description = (version: Version): string => {
    const found = list({ ...NO_VERSIONS, saves: version.kind === "save" ? [version] : [], branches: version.kind === "branch" ? [version] : [],
      head: version.kind === "head" ? version : undefined, base: version.kind === "base" ? version : undefined }).find(choice => choice.type === "version");
    return found?.type === "version" ? found.description : "";
  };
  assert.equal(description(full.head!), "1234567 • The last change • 2 hours ago");
  assert.equal(description(full.base!), "where it left main • fffffff");
  assert.equal(description(save(2)), "3 hours ago • File Saved");
  assert.equal(description(branch("main")), "abcdef0 • 1 day ago");
  assert.deepEqual([full.disk!, full.index!, full.head!, full.base!, save(0), commit(1), branch("main")].map(version => versionTitle(version, now, "en-US")),
    ["Last Save", "Staged Changes", "Last Commit, 1234567", "Start from main", "Saved Today, 1:30 PM", "1111111", "main"]);
});

test("times read as a clock today and as a date before", () => {
  assert.equal(savedAt(new Date(2026, 5, 14, 23, 5).getTime(), now, "en-US"), "Yesterday, 11:05 PM");
  assert.equal(savedAt(new Date(2026, 4, 3, 9, 0).getTime(), now, "en-US"), "May 3, 9:00 AM");
  assert.equal(savedAt(new Date(2025, 4, 3, 9, 0).getTime(), now, "en-US"), "May 3, 2025, 9:00 AM");
  assert.deepEqual([0, 59_000, minute, 90 * minute, day, 8 * day, 40 * day, 800 * day].map(age => relativeTime(now - age, now, "en-US")),
    ["now", "now", "1 minute ago", "1 hour ago", "1 day ago", "1 week ago", "1 month ago", "2 years ago"]);
});

test("the listing of saved versions is read with care", () => {
  const address = "file:///notes/a.md";
  const listing = (value: object): string => JSON.stringify({ version: 1, resource: address, entries: [], ...value });
  assert.deepEqual(readSavedEntries(listing({ entries: [{ id: "aB3d.md", timestamp: 1 }, { id: "Zz9y.md", timestamp: 5, source: "Undo" }] }), address),
    [{ id: "Zz9y.md", time: 5, source: "Undo" }, { id: "aB3d.md", time: 1, source: undefined }]);
  assert.deepEqual(readSavedEntries(listing({ entries: [{ id: "../../x", timestamp: 1 }, { id: "aB3d.md" }, null, 3] }), address), []);
  assert.deepEqual(readSavedEntries(listing({ version: 2, entries: [{ id: "aB3d.md", timestamp: 1 }] }), address), []);
  assert.deepEqual(readSavedEntries(listing({ resource: "file:///notes/b.md", entries: [{ id: "aB3d.md", timestamp: 1 }] }), address), []);
  for (const damaged of ["", "null", "[]", "{"]) assert.deepEqual(readSavedEntries(damaged, address), []);
});

test("the folder of a file's saves is named as VS Code names it", () => {
  // Worked out by hand: 149417, then one character.
  assert.equal(savedVersionsFolder(""), "247a9");
  assert.equal(savedVersionsFolder("a"), ((149_417 * 31 + 97) | 0).toString(16));
  assert.match(savedVersionsFolder("file:///notes/a longer address.md"), /^-?[0-9a-f]+$/u);
});
