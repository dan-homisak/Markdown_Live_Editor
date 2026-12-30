# Natural language dates and note title templates, in text and in table cells

Status: active. Owner approval: 2026-12-30, for everything under "Approved"; to be recorded in DECISIONS when it lands.

## Outcome and acceptance

- `@` followed by an English phrase lists dates and writes the chosen one; a date picker, parse
  commands and daily notes go with it.
- `[[` shows two lists: title templates above the caret, notes below it. A title fills in the link and
  leaves the caret after it; Enter ends the link. A template can have a shortcut, and a note can be
  created from one in the File Explorer.
- All of it works the same in text and in table cells, and each choice is one Undo step.

## Approved

- `chrono-node` 2.10.3 ships (MIT, no dependencies). English only.
- Following a link to a missing note creates it: `.md` only, inside the workspace folder, never over a
  file, and only when the folder's listing is complete enough to know. Replaces "creates nothing" in A31.
- Links in cells open on a plain click, as in text. Primary-modifier click stays cell selection.
- The `@` list is on by default.
- New settings: `noteTitles.templates`, `noteTitles.shortcuts`, `newNotes.folder`, `dates.*`,
  `dailyNotes.*`. New commands: parse date, parse time, insert date, time or both, date picker, daily
  note, insert note title, new note from a template.
- Not included: a URI handler, the stock editor, templates for a note's body.

## Design

- One controller in `src/editor/suggest/` serves both places through a small adapter each. The rules work
  on one line of text and a caret offset (`src/shared/inlineSuggestions.ts`).
- A cell is written only through the path its own typing takes, so the claim check and the refusals hold.
- An alias in a cell is written `[[Note\|Alias]]`.
- The tag and property lists stay on CodeMirror's completion.

## Steps

1. Pure logic, tests first. Done.
2. The controller in text, with the behavior of the `[[` list unchanged.
3. The controller in cells.
4. Titles, the row that makes a new note, shortcuts.
5. Dates, the picker and the commands.
6. Links in cells, note creation, the Explorer command, daily notes.
7. Documents, review, all gates, merge, install.

## Risks

- A key taken by an open list must not reach the table's own handling, and the other way round.
- A list open while its cell is redrawn, changed from outside or scrolled away.
- Two bundles grow by the date parser; the size is recorded.
