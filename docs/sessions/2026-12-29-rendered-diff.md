# Session 2026-12-29: rendered diff

Status: open · Updated: 2026-12-29

## State now

- Working on: step 3 of [the rendered diff plan](../plans/2026-12-29-rendered-diff.md), bringing changes
  over, on branch `live-diff-changes`. Step 2 is merged (7a27a87). Code, checks and documents are written
- Next step: the last two points of checkpoint 18, write the verification part of
  milestone 17 in PROGRESS, then the pull request, the merge and the install; then step 4 (checkpoint 17)
- Waiting on a decision: nothing
- Uncommitted: nothing after the commit that adds this journal
- Installed: 0.1.258, with steps 1 and 2

## Direction

- 2026-12-29 → A39: a rendered comparison for Markdown, tables included, with changes brought
  over by block or by selection
- 2026-12-29 → A40: comparisons open rendered automatically, with a setting to turn that off
- 2026-12-29 → A41: a comparison that waits for approval in another extension's tab keeps its tab
- 2026-12-29 → A42: `@vscode/diff` 0.0.2-145 ships in the host bundle

## Checkpoints

### 1. Route chosen and tried

- Learned: in VS Code 1.150 a custom editor opened on the changed file replaces a stock diff tab
  that is in preview. A pinned one stays and must be closed, after looking the tab up again: the
  earlier reference throws. Title, Undo, Redo, Save and the unsaved mark work. The swap took 16 to
  23 ms with a trivial page; the real page is not measured.
- Rejected: a custom editor shown by the stock diff (two separate pages, and Undo does not reach
  the document), and the proposed `customEditorDiffs` API (needs a launch flag on every machine).
- Learned, from code and not tried: a view type whose file pattern matches nothing should stay out
  of the list of editors; Claude Code finds its diff by its tab and takes the tab closing as a
  rejection.
- Learned: the engine merges an edited table cell with a row inserted after it, so tables need
  their own row, column and cell matching. Four small cases were correct; 8,000 lines with 83
  changes took 13 ms.

### 2. How the page holds two editors

- Decided (agent): both editors share one page. State kept in maps keyed by `Document` moves to
  the editor's own element, and page-wide listeners act only for the editor that owns the event.
- Rejected: the original in a nested frame. It would isolate all state, but VS Code forwards
  shortcuts and copy only from the outer page, so they would fail in the original's side.
- Learned: the stock diff takes its colors from `diffEditor.*` with fallbacks (gutter to line to
  text color), marks an empty character range with a 3 px bar, and draws filler as 8 px diagonal
  stripes at -45 degrees.

### 3. State per editor, change model, engine

- Done: state per editor (dd47440, 33aff7c), `src/editor/editorScope.ts`; `src/shared/diffModel.ts`,
  `src/host/diffComputer.ts`, `src/shared/comparison.ts` with unit tests.
- Decided (agent): the original's pane scrolls in step with the modified one from one wheel
  handler, as the stock editor scrolls both from script; following scroll events would lag a frame.
- Decided (agent): hidden syntax is revealed where a change touches the hidden part itself. Not in
  a block that exists on one side only, where the whole line is colored.
- Decided (agent): `diffEditor.ignoreTrimWhitespace` is followed, on by default as in stock.

### 5. and 6. The page works in the real window (7c24b6e, a4f06b9)

- The view type is `Markdown Diff Editor`: VS Code 1.150 shows the raw identifier in the
  breadcrumbs for an editor whose selector does not match, and one that matches would be listed in
  "Reopen Editor With...".
- Closing a tab with unsaved changes asks to save unless the group also holds the plain editor of the
  modified file or the document is open in another group (`doHandleCloseConfirmation`). So the way in
  with unsaved changes goes through the plain file, and the way back leaves the rendered tab open.

### 7. Tests and documents of step 1 (cb3f457, 58efebe)

- VS Code keeps a closed document in memory for minutes, so deleting the original's file does not
  make it unreadable until the window reloads.
- Code and quote lines paint their fill on a layer of their own below the selection and clear the
  line's background with `!important`. Anything that colors such a line has to paint there.

### 8. Older checks, measurement, review

- Typing is slow in long documents with many lists because of
  `classifyMarkdownLists`; older than this work and proposed as a task of its own.

### 10. and 11. Review of step 1 fixed (f881331), ready to merge

- Kept: `setOptions` replaces the original editor's state instead of reconfiguring it, because
  CodeMirror keeps the old content of nested compartments on a reconfiguration.
- Direction: changes in tables must be as clear to the eye as in the text, whatever shading the
  table has. The section `tables:` compares painted colors (OKLab); `--colors` prints them.
- The table parser wants three dashes, so `| :-- |` is no table in this editor.

### 12. Design of step 2

- `matchTables` is in `src/shared/tableMatch.ts` with its tests. It pairs columns, then rows.
- Design (agent): the worker does all of it. After the text diff it parses the tables of both texts,
  pairs tables by the lines the diff leaves paired around and in them, runs `matchTables`, and compares
  the characters of each paired cell with the same engine. `DocumentDiff` gets `tables`, each with its
  lines, column and row pairs, and changed cells with their inner changes in offsets.
- Inside a paired table the blocks come from its rows and not from the engine, which merges an
  edited cell with a row inserted after it. Navigation, marks, leveling and later the arrows use
  blocks, so they follow.
- Method (agent), in `src/shared/tableDiff.ts`: only tables that a block touches matter. A table is
  paired with the likeliest table in the lines its own lines map to, in order. For each pair, the
  blocks that overlap it, with the equal lines up to the edges of both tables, form a region;
  overlapping regions merge. In a region the text before, between and after the paired tables is
  compared again on its own, and each paired table gives blocks from its rows, adjacent ones merged.
- Property to test and to verify at run time, with the engine's blocks as the way back: without the
  lines in blocks, both sides are the same lines (by the whitespace rule in force).
- Colors: row with the line color; in it a changed cell; in that the changed characters through
  `setCellHighlight` (`src/editor/cellHighlight.ts`), because a cell's DOM must not change. Changed
  characters have to stand out from their cell as changed words do from their line; the section
  `tables:` measures it. A column only one side has is colored as a whole.
- A row that differs only in padding is tinted without a marked cell; extra cells of a ragged row
  tint the row; a changed alignment marks the header cell of its column.
- Level rows: a hatched `tr` in the table for a row the other side has, and equal heights for paired
  rows. CodeMirror cannot put room inside a table, which is one replaced widget. Only
  `src/editor/table/TableWidget.ts` (twice) and `src/editor/table/tableStructureControls.ts` (once) count
  `tbody tr` by position; they have to skip such rows.

### 13. Step 2 is written, not yet seen in a window

- Host: `src/shared/tableDiff.ts` replaces the engine's blocks around paired tables. 6,000 random pairs
  of documents: 5,147 used it, none fell back. 10,000 rows with 200 edits take 46 ms in all.
- `matchTables` divides a long stretch by equal rows, then by single columns whose values name a row.
- Page: `src/editor/diff/comparisonTables.ts` draws colors, changed characters, gaps and heights into the
  mounted tables; `src/editor/diff/tableLeveling.ts` finds the heights. A natural height cannot be read
  while a least height is set, so only the lower row of a pair ever gets one, and it settles in steps.
- A cell shows its source where rendering would hide a change (`data-shows-source`), by the rule the
  text uses. Rows for gaps have the class `mlrt-table-gap`; code that counts rows uses `tableBodyRows`.
- Reading `view.elementAtHeight(0)` after `requestMeasure` has the editor measure at once.
### 14. Seen in the window: rows, gaps, cells

- New sections `rows:`, `wrap:` and `tall:`; `--only` takes several names with commas. `rows:` and `tables:`
  pass; the picture shows gaps, colors and numbers level on both sides.
- Undo by key failed whenever the test window had no focus, also in a stock editor. Its trace log says why:
  the chat input that VS Code opens at first start still counted as focused after the check had closed
  its panel, and took the command. The check starts without that panel and emulates the focus when the
  window has none. 20 of 20 sections pass so, behind a locked screen. No product failure.
- The caret's guard scrolls as well, so a changed row is centered after the guard has run.

### 15. Review of step 2, fixed

- Done: 9fead9d fixes all five findings and three of the notes, each with a test that failed first; what they
  were is in PROGRESS, milestone 16. Kept: the frame of selected cells runs across hatched rows.
- Decided (agent): a pair of tables there is no time for is compared as text, and the others still
  by cell. Rows are aligned freely up to a million cells, columns up to 50 by 50.
- Learned: 1.1 s a key in a table of 2,000 rows was the ordinary editor's: each cell was searched for in
  the whole table. Fixed by searching its row; 0.2 s now, 0.27 s in a comparison.
- Learned: the rendering check failed behind a locked screen on `main` as well. Its page has no focus there,
  and source at the caret needs it. It emulates the focus now, as the comparison check does.

### 16. Step 3: what the stock arrows do

- Stock facts: an item per change in the 35 px strip, 34 px wide, as high as the change on the modified side. A
  2 px line in `menu.separatorBackground` runs through it at half the width. The button is in the middle, kept
  inside the visible part, on `editorGutter.itemBackground` with radius 4 px and `editorGutter.itemGlyphForeground`;
  label padding 1 by 2 px. Items fade in over 0.1 s while the pointer is over the strip and out over 0.7 s.
- With text selected on the modified side that meets changed characters, one item that always shows takes the
  place of all others and covers the selected changes only.
- Done: `diffRevert.ts` (`Reverts`), `tableRevert.ts`, `comparisonActions.ts`, and the arrows in the controller.
- Rules in tables: a cell comes back with its padding, and with the last change of a row the row is the
  original's again. An added row or column goes when all of it is selected; one that is gone returns when what is
  on both sides of its place is selected as a whole. A table that is not compared by cell comes over whole or not at all.
  Reason: by the cell's own ranges, "one" beside a removed column became "one1".
- A table drops its selection on any press outside it, before the click: the arrow takes the selection at the press
  (window, capture) and stays until the release.
- Arrows stay up to 500 ms after an edit, without effect until the new diff is in; `aria-busy` on the strip says so.
- The line beside a change covers its hatched room too, as in stock. No strip for a read-only side, or with
  `diffEditor.renderGutterMenu` off.
- Tried with the proposals of the Claude Code extension 2.1.346 in an isolated window: its tab stays, its accept and
  reject work after going back to it, edits and arrows in the rendered tab reach the proposal, closing the rendered
  tab answers nothing, and the rendered tab closes with the proposal. A save counts as an answer only while the
  extension's own tab is in front; so it does not from the rendered one.
- Fixed on the way: the line with the caret lost the color of its change while text or cells were selected.
- A rendered tab beside another extension's comparison now closes with it, unless there is something to save.

### 17. Stock facts for step 4

- Settings: `diffEditor.renderSideBySide`, `useInlineViewWhenSpaceIsLimited` (on),
  `renderSideBySideInlineBreakpoint` (900 px), `hideUnchangedRegions.enabled` (off), `.contextLineCount` 3,
  `.minimumLineCount` 3, `.revealLineCount` 20. Commands: `toggle.diff.renderSideBySide`,
  `diffEditor.setViewMode.inline`, `.sideBySide`, `.automatic`; `diffEditor.toggleCollapseUnchangedRegions` (icon `map`).
- A collapsed region is a bar of 24 px in `diffEditor.unchangedRegionBackground` and `...Foreground`, 13 px text, with
  4 px handles above and below that turn `focusBorder` under the pointer and can be dragged.
- In the inline view the arrows have the `discard` icon in place of the arrow.

### 18. The review of step 3

- Fixed, each with a test that failed first: arrows stayed behind after a short wheel scroll; a drag
  between text and table counted cells not shown as selected (`selectedSource`); a row could lose its
  columns when an empty first cell, deep padding or a backslash came over (every row written is read
  back, `readsAs`); returning columns without dashes; compact empty cells; a companion tab of another
  original closed. 60 seeds of 4,000 random tables show no text in a wrong column or row.
- Left as in stock: an engine change that spans text and a new table comes over whole.
- Fixed as well, older and in the ordinary live editor too: a drag from a cell into the text below leaves a
  focused editor without a native selection, as `edh-visual-check.mjs` demands. Chromium puts a caret at
  its start on the next mouse move, and CodeMirror reads it. That caret is now dropped before anyone hears
  of it (`keepNativeSelectionEmpty`). Rejected: writing the range back, which that check refuses.
- On 91bf7fa all window checks pass, in the default theme and the arrow, table and tab sections in light and
  high contrast; GitHub's three pass on pull request 9. `--measure` then showed 1,006 ms a key in a table of
  2,000 rows: arrows were measured for every changed row of a drawn table. Now only those in view
  (268 ms, 267 in step 2). After that change `npm test`, the full `edh-diff-check.mjs` and GitHub run again.
- To find out: in high contrast, text selected by a drag from a table into text is unreadable (white on
  white, black on navy). Is that so in the ordinary live editor and before this branch?
