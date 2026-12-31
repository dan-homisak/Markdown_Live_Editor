import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DEFAULT_DATE_SETTINGS, normalizeDateSettings } from "../shared/dateSuggestions";
import { DEFAULT_NOTE_TITLE_TEMPLATES } from "../shared/noteTitles";

/** The settings as VS Code lists them, against the code that reads them and the README that explains them. */

interface Setting { default?: unknown; order?: number; enum?: string[]; enumItemLabels?: string[]; description?: string; markdownDescription?: string }
interface Section { title: string; order?: number; properties: Record<string, Setting> }

const read = (name: string): string => fs.readFileSync(path.join(process.cwd(), name), "utf8");
const sections = JSON.parse(read("package.json")).contributes.configuration as Section[];
const prefix = "markdownLiveRenderTables.";
const settings = new Map(sections.flatMap(section => Object.entries(section.properties)));

test("settings stand in named sections, each once and in a stated order", () => {
  assert.deepEqual(sections.map(section => section.order), sections.map((_, index) => index + 1));
  assert.equal(settings.size, sections.reduce((count, section) => count + Object.keys(section.properties).length, 0));
  for (const { title, properties } of sections) {
    assert.deepEqual(Object.values(properties).map(each => each.order), Object.values(properties).map((_, index) => index + 1), title);
  }
});

test("the defaults for dates and titles are the ones the code falls back to", () => {
  const dates = Object.fromEntries([...settings].filter(([name]) => name.startsWith(`${prefix}dates.`)).map(([name, each]) => [name.slice(prefix.length + 6), each.default]));
  assert.deepEqual(Object.keys(dates).sort(), Object.keys(DEFAULT_DATE_SETTINGS).sort());
  assert.deepEqual(normalizeDateSettings(dates), DEFAULT_DATE_SETTINGS);
  assert.deepEqual(settings.get(`${prefix}noteTitles.templates`)?.default, DEFAULT_NOTE_TITLE_TEMPLATES);
});

test("a setting named in a description exists, and a choice has a label for each value", () => {
  for (const [name, each] of settings) {
    for (const [, named] of (each.markdownDescription ?? "").matchAll(/`#([^#`]+)#`/gu)) {
      assert.ok(settings.has(named) || !named.startsWith(prefix), `${name} names ${named}`);
    }
    if (each.enumItemLabels) assert.equal(each.enumItemLabels.length, each.enum?.length, name);
    assert.ok(each.description ?? each.markdownDescription, name);
  }
});

test("the README lists every setting", () => {
  const listed = read("README.md");
  for (const name of settings.keys()) assert.ok(listed.includes(`| \`${name.slice(prefix.length)}\` |`), name);
});
