# Session 2026-12-30: natural language dates and note title templates

Status: closed · Updated: 2026-12-30

## State now

- Working on: nothing; [the plan](../plans/2026-12-30-dates-and-note-titles.md) is carried out and recorded as milestone 24 in
  [PROGRESS](../PROGRESS.md).
- Next step: the list in PROGRESS, first a real input method, a screen reader and Windows.
- Waiting on a decision: nothing
- Uncommitted: nothing
- Installed: the version of the merge of this branch

## Direction

- 2026-12-30 → A51, A52, A53: everything the plan lists as approved.
- 2026-12-30 → A51, A52: both features work inside table cells as they do in text.
- 2026-12-30 → A51: dates are read and written in English only.
- 2026-12-30 → A52: the lists of titles and notes are both visible while a link is typed, titles above
  the caret and notes below it.
- 2026-12-30 → A52: a note from a template in the Explorer is named in an input box, because VS Code gives
  no way to fill the Explorer's own name box.

## Checkpoints

### 1. The rules, without an editor

- Decided (agent): the first template in the settings is the row nearest the caret. An empty title hides a
  template, because VS Code cannot delete a default row of a settings table.
- Decided (agent): no date list inside a wikilink, so that a note named with `@` can be linked.
- Decided (agent): a month named alone means the nearest one, past or coming.
- Learned: chrono needs help with "last monday" when dates lean forward, with month steps from the end of a
  month, and with "christmas" and "mid june". `src/shared/naturalDates.ts` handles these itself.
- Learned: the wikilink parser reads `\|` as part of the note's name; cells need it as the alias separator.
- Rejected: CodeMirror's own completion for cells. It follows the editor's selection, and a cell is an
  editable element of its own.
- Checks: `npm test`, 256 pass; both bundle checks pass.

### 2. One controller for text and cells

- Decided (agent): the lists are placed by the extension (`src/shared/suggestionLayout.ts`), not by CodeMirror's
  tooltips. Titles stay on top of notes in every arrangement, and a list keeps its side of the caret while it fits.
- Decided (agent): Tab and Shift+Enter also choose a row, as in the stock suggest widget.
- Decided (agent): a cell is written through `src/editor/table/cellEditors.ts`, which each table fills with the function
  its own typing uses. That module exists because the table code imports the rendering code, which imports the
  suggestions: a direct import would be a cycle.
- Learned: a table writes every change of a cell with the same user event, so the controller tells typing from
  other changes by the input event that came before.
- Checks: `npm run test:host:wikilinks`, 18 of 18 with only the controller replaced and no assertion changed;
  its screenshots match the stock widget.

### 3. Cells and note titles

- Fixed: a click on a row of a list did nothing in a cell, because the page takes the focus from a cell on any press
  outside a table. Presses on the lists are now exempt (`src/editor/suggest/suggestEvents.ts`).
- Decided (agent): the titles for a link are asked for once and kept while that link is typed, so that a random part
  or the minute does not change while the list is read. The host writes them, in `src/host/noteTitles.ts`.
- Decided (agent): a title asked for by a shortcut goes in front of what was typed before the host answered.
- Decided (agent): a template's shortcut with Alt also matches by the physical key, because macOS reports the
  character Option types.
- Learned: when the command palette closes, the page gives the focus to the text, never back to a cell. Commands that
  write at the caret return to the cell first (`commandPlace` in `src/editor/suggest/suggestController.ts`).
- Learned: with one note in the list, Down stays on it and Up enters the titles.
- Decided (agent), for the date picker: it is mounted in the editor's shell like the find widget, inserts on Enter or a
  click on a day, starts with the format of `dates.format`, and remembers its format and link switch while the editor is open.
- Decided (agent): the commands for the current date and time write plain text, as the plugin's do.
- Checks: `npm run test:unit`, 272 pass; the wikilink check, 18 of 18; `scripts/edh-titles-dates-check.mjs`, 30 of 30, with
  its screenshots of both lists opened. Not yet covered: the window's edges, light and high contrast, a table
  scrolled sideways, text composition, comparisons.

### 4. Dates, links in cells, and new notes

- Decided (agent): a choice in the list tells the controller what follows: the lists close, they ask again, or the date
  picker opens. The trigger and the words after it stay until the picker writes over them, in one Undo step.
- Decided (agent): the picker counts as part of the suggestions (`isSuggestEvent`), which also keeps the document's
  clipboard, Undo and typing handlers out of its boxes.
- Decided (agent): the page names a cell's link by where the table starts, the row and the column; the host finds the
  link again in its own document (`src/shared/tableCellLinks.ts`). A reference link in a cell takes its definition from the document.
- Decided (agent): a press on a link in a cell gives the cell no focus. The table still sees the press, so a drag from
  a link selects cells. With something selected, the first click only takes the selection away, as in the text.
- Decided (agent): Open Markdown Link at Caret also works from a cell.
- Decided (agent): only a wikilink creates a note. A path in it is taken from the root of the workspace folder, or from
  the note for `./` and `../`. An extension other than `.md` creates nothing. A heading in the link does not stop the note from opening.
- Decided (agent): a new file on disk is written with the flag that fails when the file exists, so a file that appears
  in the meantime is safe (`src/host/noteCreation.ts`). A workspace edit was rejected: Undo in the new note could then remove the file.
- Decided (agent): the Explorer and daily note commands open the live editor. Both take an argument from a keyboard
  shortcut: a template's name, or a day in words.
- Checks: `npm run test:unit`, 285 pass; `scripts/edh-titles-dates-check.mjs`, 42 of 42 for lists, titles and dates and 8 of 8 for
  links and new notes; screenshots of the date list, the picker, a dimmed and a hovered link in a cell, the Explorer's
  menu, the name box and the daily note box opened.

### 5. Two reviews of the branch, before their fixes

- Checks: on a copy of the commit before these fixes, every older host suite passes except `scripts/edh-wikilink-check.mjs`,
  16 of 18: its case for a missing note states the rule that was replaced, and has to be replaced with the new one. The
  lifecycle check fails because its stand-in for a workspace folder has no `uri`.
- Open, in the editor:
  - The way back to a cell (`leave` in `src/editor/suggest/suggestPlace.ts`) goes by row number, so a row inserted from outside
    while the date picker or the palette is open sends the date to another row. It must refuse when the table changed, and say so.
  - More than 2,000 different wikilinks in one table make the page ask the host about them without end
    (`src/editor/markdown/markdownWikiLinkStatus.ts`).
  - The click after a followed cell link still focuses the cell (`src/editor/tableCellFocus.ts`).
  - A drag that starts on a cell link and stays in the cell must select text, as before this branch.
  - A command with the caret at the end of a file that ends in a table does nothing and says nothing.
  - Composition in a cell is marked on the cell (`data-composing`), which the controller does not read.
  - Lists hidden because their caret is out of sight still take keys; a cell drawn anew while a list is open gets no
    attributes; a second date command while the picker is open writes at the text's caret.
- Open, in the rules and the host:
  - `src/shared/naturalDates.ts`: a bare weekday means today before noon and next week after it; "friday last week" and
    "Friday, Dec 25" jump forward; "in 5 days" is off by an hour, or near midnight a day, across a clock change; "in 2 mos" and
    "in a couple of months" overflow at the end of a month; "monday this week" ignores the week's first day.
  - `{{number:00}}` gives a used number again once numbers outgrow the width, and counts from an incomplete listing.
  - A note can be created although one with its name exists where the listing is out of date or leaves files out. Before
    creating, the folder is to be searched for that one name with no excludes.
  - `[[.]]` creates a note named after the folder. A backslash in `dates.linkFolder` writes a link that leads nowhere; a slash in
    `dates.format` makes the Markdown link and the wikilink disagree; `DD.MMM` as a date format reads as a file type.
  - With several templates that all come out empty, the Explorer command offers no way to type a name.

### 6. The findings of checkpoint 5 are fixed

- All of them, with unit tests that failed before, or cases in `scripts/edh-titles-dates-check.mjs`. 299 unit tests pass.
- How: a weekday alone is always one to seven days ahead; a date is built from its parts unless a zone is named; the way back to a
  cell holds only while the text of its table is the same; `WikiLinkAnswers` drops its oldest answers and asks about cells only
  while there is room; `{{number}}` leaves a template out until every note is known.
- Before a note is created the folder is searched for its name, `node_modules` aside, for 5 seconds at most. A file found that way
  is opened, also when `files.exclude` hides it.
- Kept from the parser: from a Sunday, "next friday" and "this friday" are the same day, and "next sunday" is not the first day of
  "next week". The setting for the week's first day promises only the phrases about weeks.
- `!` typed over a selection in a cell wraps it as an image; a check that types over a selection must use a letter.
- A host check must wait for the palette's own prompt before it types a command, or the command goes into the document.

### 7. What the first full run of the new check found

- `scripts/edh-titles-dates-check.mjs` failed 7 of 65 as a whole although its cases passed in parts. The palette sorts by name, so
  "View: Close All Editor Groups" stands above "View: Close Editor", and Enter ran the first. The check now walks to the row it named.
- That uncovered a defect older than the branch: a note opened and closed at once left the host with the wrong active editor, and the
  first note's links and task commands were refused. Fixed in `src/extension.ts`, with a case in `src/test/markdownLinks.test.ts`.
- `scripts/edh-diff-check.mjs`: a section that leaves a comparison open changes what the next one works on, because the next takes any
  rendered comparison that is open. The new section closes its own.

### 8. Every suite passes on the finished tree

- Results: milestone 24 in PROGRESS.
- Learned: a script inside a comparison's page cannot take the focus for a cell when it is elsewhere in the window; the cell is then
  the active element and still shows its preview. A section has to click with the mouse. It passed alone and failed in a full run.
