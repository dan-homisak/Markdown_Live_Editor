# Session 2026-12-29: rendered diff

Status: open · Updated: 2026-12-29

## State now

- Working on: step 3 of [the rendered diff plan](../plans/2026-12-29-rendered-diff.md), bringing changes
  over, on branch `live-diff-changes`. Step 2 is merged (7a27a87)
- Next step: `src/shared/diffRevert.ts` and its tests hold the logic; then the arrows in the strip between
  the sides (checkpoint 16), the table guard's claim, Undo, a host check section, documents, review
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
- Checks: `npm ci` and `npm test` with the new dependency, exit 0. No host check has run yet.

### 2. How the page holds two editors

- Decided (agent): both editors share one page. State kept in maps keyed by `Document` moves to
  the editor's own element, and page-wide listeners act only for the editor that owns the event.
- Rejected: the original in a nested frame. It would isolate all state, but VS Code forwards
  shortcuts and copy only from the outer page, so they would fail in the original's side.
- Learned: the state is in `documentSelectionState.ts`, `clipboardCutState.ts`,
  `documentClipboard.ts`, `tableNavigation.ts`, `table/tableRangeSelection.ts`,
  `table/tableClipboard.ts` and `table/tableStructureControls.ts`. A table wrapper can be detached
  when its cleanup runs, so the key comes from the view and not from a lookup through the wrapper.
- Learned: the stock diff takes its colors from `diffEditor.*` with fallbacks (gutter to line to
  text color), marks an empty character range with a 3 px bar, and draws filler as 8 px diagonal
  stripes at -45 degrees.

### 3. State per editor, change model, engine

- Done: state per editor (dd47440, 33aff7c), `src/editor/editorScope.ts`; `src/shared/diffModel.ts`,
  `src/host/diffComputer.ts`, `src/shared/comparison.ts` with unit tests.
- Checks after 33aff7c, all exit 0: `npm test` (59 of 59), then the visual, structure, editing
  surface, editor state, find, rendering and release host checks.
- Decided (agent): the original's pane scrolls in step with the modified one from one wheel
  handler, as the stock editor scrolls both from script; following scroll events would lag a frame.
- Decided (agent): hidden syntax is revealed where a change touches the hidden part itself. Not in
  a block that exists on one side only, where the whole line is colored.
- Decided (agent): `diffEditor.ignoreTrimWhitespace` is followed, on by default as in stock.
- Learned: the engine's package is an ES module only, so tests load it through esbuild, as shipped.
- Open, to try in the host check: closing a stock diff tab whose document has unsaved changes may
  ask to save. If so, that tab stays open and the rendered diff opens beside it.

### 4. Host side and revealed source done (5e5a10c)

### 5. The page works; alignment redone

- Done: 7c24b6e. Page in `src/editor/diff/`, fixture pair `comparison-original.md` and
  `comparison-modified.md`, `scripts/edh-diff-check.mjs` with a driver extension that runs API calls.
- The view type is `Markdown Diff Editor`: VS Code 1.150 shows the raw identifier in the
  breadcrumbs for an editor whose selector does not match, and one that matches would be listed in
  "Reopen Editor With...".
- Stock facts: text starts 14 px after the numbers, 35 px for arrows between the sides, the gutter
  tint shows only when a theme sets `diffEditorGutter.*` (the CSS fallback is invalid), and the
  divider is `surface.border` in the modern interface (class `modern-ui`).
- Closing a tab with unsaved changes asks to save unless the group also holds the plain editor of the
  modified file or the document is open in another group (`doHandleCloseConfirmation`).

### 6. Step 1 works in the real window

- Done: a4f06b9. The way into the rendered diff with unsaved changes goes through the plain file and
  "reopen with", which replaces a tab without asking. The way back leaves the rendered tab open.
- Known limits to document: links open only from the modified side; the original offers no
  wiki-link status.

### 7. Tests and documents of step 1

- Done: cb3f457 and 58efebe, with two older defects found and fixed (PROGRESS, milestone 15).
- VS Code keeps a closed document in memory for minutes, so deleting the original's file does not
  make it unreadable until the window reloads.
- Code and quote lines paint their fill on a layer of their own below the selection and clear the
  line's background with `!important`. Anything that colors such a line has to paint there.

### 8. Older checks, measurement, review

- All ten older host checks exit 0; `scripts/edh-diff-check.mjs` 12 of 12, now with a repository
  whose comparisons Source Control opens, working tree and index. Milestone 15 is in PROGRESS.
- 18,338 lines, 416 changes: shown in 2.8 s; typing 248 ms a key, 254 ms in the ordinary live editor
  alone. Cause: `classifyMarkdownLists` compares every node with every table on each edit. Older than
  this work and proposed as a task of its own.
- Row and column matching for step 2 is written and tested outside the tree (`tableMatch.ts`: align
  columns by name and content, then rows by the columns both sides have).
- The review of step 1 found no wrong write to a file and eleven things to fix: lookups that search
  the whole page instead of one side, changes hidden in a folded callout or a row of dashes, an
  original that goes stale, lost code colors, and work that blocks or grows too fast.

### 10. Review findings fixed; tables need to stand out more

- Done: f881331 fixes all eleven findings. The engine runs in a worker (`src/host/diffWorker.ts`).
- Kept: `setOptions` replaces the original editor's state instead of reconfiguring it, because
  CodeMirror keeps the old content of nested compartments on a reconfiguration.
- Direction: changes in tables must be as clear to the eye as in the text, whatever shading the
  table has. This holds for step 2 as well. The host check compares painted colors (OKLab).
- The table parser wants three dashes, so `| :-- |` is no table in this editor.

### 11. Step 1 is ready to merge

- Changed after checkpoint 10: the header of a table has no shading in a comparison, instead of
  stronger colors per theme. A change then has the same color and contrast on any cell.
- Results are in PROGRESS, milestone 15. All 17 sections of `scripts/edh-diff-check.mjs` pass.
- The section `tables:` measures painted colors; `--colors` prints them. Step 2 has to keep it
  passing when characters inside a cell get a layer of their own.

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
- Done: `src/shared/diffRevert.ts` with tests: `revertBlock` and `revertSelection` (characters it meets, added
  lines one by one, a cell without its row; places where characters are gone count at the edge too).
- Design (agent) of the rest: `src/editor/diff/comparisonActions.ts` draws the items into `.mlrt-diff-actions`, only
  for blocks in the viewport. Position from `textTop` and `lineBlockAt`, in tables from `ComparisonTables.rowsOf`.
  With a selection (text, selected cells, or text in a cell) one item that always shows takes the place of the others.
- Applying: only while the diff belongs to the text on the page (`segments` set), nothing is composed and the
  document can be edited; a cell being edited is handed in first. One transaction: with `tableEditIntent` of kind
  `tables` when every edit is inside tables; a block that covers text and a table together has only
  `allowTableSourceChange`, after the same proof that the diff is current. The host validates it as any edit.
- To check in the window: block, characters, added row, selected cells, one Undo each, focus back in the
  modified side, no arrows on a read-only document, `diffEditor.renderGutterMenu` followed.
