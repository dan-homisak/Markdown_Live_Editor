# Session 2026-12-29: rendered diff

Status: open · Updated: 2026-12-29

## State now

- Working on: step 5 of [the rendered diff plan](../plans/2026-12-29-rendered-diff.md), automatic opening, on branch
  `live-diff-automatic`. Steps 1 to 4 are merged (4270e08)
- Next step: final runs on the last commit of pull request 11, PROGRESS milestone 20, all checks, pull request, merge, install
- Waiting on a decision: nothing here; pull request 7 (another branch) is green and open
- Uncommitted: nothing
- Installed: 0.1.260, with steps 1 to 4

## Direction

- 2026-12-29 → A39: a rendered comparison for Markdown, tables included, with changes brought
  over by block or by selection
- 2026-12-29 → A40: comparisons open rendered automatically, with a setting to turn that off
- 2026-12-29 → A41: a comparison that waits for approval in another extension's tab keeps its tab
- 2026-12-29 → A42: `@vscode/diff` 0.0.2-145 ships in the host bundle

## Checkpoints

### 1. to 11. Step 1: route, and two editors in one page (merged)

- Learned: a custom editor opened on the changed file replaces a stock diff tab that is in preview. A pinned one
  stays and must be closed, after looking the tab up again: the earlier reference throws.
- Rejected: a custom editor shown by the stock diff (two pages, Undo does not reach the document), the proposed
  `customEditorDiffs` API (needs a launch flag), and the original in a nested frame (no shortcuts, no copy).
- Learned: Claude Code finds its diff by its tab and takes the tab closing as a rejection.
- The view type is `Markdown Diff Editor`: the breadcrumbs show the raw identifier.
- Closing a tab with unsaved changes asks to save unless the group also holds the plain editor of the file. So the
  way in with unsaved changes goes through the plain file, and the way back leaves the rendered tab open.

### 12. to 14. Step 2: tables

- The worker pairs columns, then rows (`tableMatch.ts`, `tableDiff.ts`), and verifies: without the lines in blocks,
  both sides are the same lines. 6,000 random pairs of documents: none fell back to the engine's blocks.
- A natural row height cannot be read while a least height is set, so only the lower row of a pair ever gets one.
- Reading `view.elementAtHeight(0)` after `requestMeasure` has the editor measure at once.
- Undo by key failed whenever the test window had no focus, also in a stock editor: the chat input counted as focused.
  The check starts without that panel and emulates the focus.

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
- Merged as b85c7af. `--measure` had shown 1,006 ms a key in a table of 2,000 rows, because arrows were
  measured for every changed row of a drawn table; now only those in view, 268 ms.
- In high contrast, selected cells are unreadable in the ordinary live editor too. Older; a known gap.

### 19. Design of step 4

- Stock facts, inline: arrows' strip, then the original's numbers, then the modified editor with its own
  numbers. Removed lines stand above their replacement and can be selected. Inner alignments of a block do not
  count. Inline when `renderSideBySide` is off, or `useInlineViewWhenSpaceIsLimited` and the width is at most the
  breakpoint. Widened past it in place, it stays inline until "Automatic" is chosen or another comparison opens.
- Stock facts, menu: "Inline View" and the three view modes write `diffEditor.renderSideBySide` and
  `diffEditor.useInlineViewWhenSpaceIsLimited`; "Toggle Collapse Unchanged Regions" writes
  `diffEditor.hideUnchangedRegions.enabled` and is in the title bar.
- Design, inline (agent): both editors stay, one over the other in the same box with equal text width. Of the
  original only removed lines show, in room the modified side leaves above their replacement.
- Tables with the same columns: the modified table shows the old rows in red above the new ones, drawn as rows of
  their own like the gaps, and the original's table is hidden. With other columns the old table stands above.
- Stock facts, regions: a stretch hides all but `contextLineCount` lines beside changes if at least
  `minimumLineCount` remain. What was visible stays visible with a new diff. A caret that enters shows its line. A
  click on a handle shows `revealLineCount` lines, a drag any number, the icon or a double click all. The bar names the
  headings that begin in it and reach beyond it.
- Design, regions (agent): a block replacement on both sides over whole lines and whole tables. A table that is
  only partly in a region hides rows itself, keeps its header, and shows a bar of its own.
- Measured in the stock window (inline): strip 35 px, the original's numbers 3ch without glyph margin, then the
  modified gutter as ever, so the text starts at 5.5ch more. A removed line has the light color to the edge and the
  dark one only as far as its text. An arrow's item covers the removed and the added lines.
- Design, inline, in detail: a table whose columns all pair is woven: removed and old changed rows go into the modified
  table, each above its replacement, with the original's number beside; the original's wrapper gets no height.
  Any other table a change touches is shown whole above the new one, so a changed piece grows to whole tables.
- Pull request 7: its conflict (only `docs/PROGRESS.md`) is resolved by the session that owns the branch.
- An extension's menu cannot show a check mark, so the view modes are commands with the stock names.

### 20. Inline built, regions designed

- Built: `inlineView.ts` (what each editor shows, what each arrow covers), `wovenTables.ts`, `diffSettings.ts` (the
  view commands write the stock settings), selection of the original kept within lines that show, find always in the
  modified side when inline. Old table rows cannot be selected. A random test shows no removed line is left out.
- Stock facts, regions: each has a full extent and a hidden rest, with rows shown above and below. On a new diff a
  region is split around what was visible; if all of it was, it stays and can be folded again (glyph in the margin).
  Its lines have `diffEditor.unchangedCodeBackground`. "Collapse/Show All Unchanged Regions" are commands too.
- Design, regions (agent): `regions.ts` holds that by line. A region that covers part of a table is cut there: text
  gets a block bar, rows of a table that both sides have get a bar as a row, with the hidden rows without height so that
  the focus can still reach them and show them. Where one side has no table, those lines stay shown.
- The bar: 24 px, `diffEditor.unchangedRegionBackground`, `...Foreground`, `...Shadow`; "N hidden lines", then headings
  that begin in it and reach beyond; a click on an edge shows `revealLineCount` lines, a drag any number.

### 21. Regions: how they are drawn

- Stock, measured: bar 24 px, icon centered above the numbers, text where the text starts, no fold icon in the margin.
  Handles 10 px of which 4 show. Lines of a region keep `diffEditor.unchangedCodeBackground` when they show.
- Design (agent): the controller holds the regions; each side's field draws them as block replacements of highest
  precedence and maps them through edits to whole lines. Not atomic: deleting a word there must not take the region.
  Hidden table rows keep their elements without height, the first one 24 px for the bar, which lies over the table.
- A caret that gets into hidden lines shows them; collapsing moves a caret out. Find says where it goes
  with an effect, because a match in a cell changes no selection.
- Fixed in the check: it took random ports and could drive the window of an earlier run. Now free ports, and the
  window ends with the run. Another worktree's old window was left alone.

### 22. Regions in the window

- Passes against stock: bars, lines and shading at the same places, side by side and inline, also after switching back.
  New section `regions at work:` opens bars by click, drag, icon, double click, caret, keys and find, also in a table.
- A region is cut at a table for good, not only while it is drawn, and the header belongs to no region: otherwise
  Collapse All after showing some lines gave other bars than at first. A drag counts from the regions at the press.
- Opening from the stock diff starts at the bar when the first visible line stands right below one.
- Stock always shows the arrow beside the caret, not only under the pointer; so does the comparison now.
- An edited row becomes a change, so the context lines beside it show and stay on show after Undo, as in stock.
- Stock, measured: arrow keys, also left and right, pass over a bar, and Backspace below one joins the two lines
  there. In the text and in tables the same now; only jumps, Undo and Find open hidden lines.
- Defect found, also in 0.1.259: Backspace at the start of a line below a hatched gap joined the wrong lines, because
  the browser deletes in ordinary text. Below a bar it would have deleted all hidden lines. `hiddenLines.ts` now joins
  by the text and refuses typed edits over hidden lines nobody selected.
- Collapse All and Show All right after an edit wait for the diff of the new text; before, they did nothing.

### 23. The review of step 4

- Fixed, each with a test that failed first: the inline view threw, or paired wrong lines, when only one side has a
  table with several changes (`inlinePieces` now grows a piece only to the next change and takes that in); a changed
  `[toc]` had no line to carry a color, so its source shows; every caret and both ends of selections leave hidden
  lines, not only the main one (`endsInHidden`, `selectionOutside`).
- Collapse All while text is composed waits. A selection that ends right above a bar opens nothing.
- Kept: a paste or Replace All can write into hidden rows, which then show as changes; A44 has to say so.
- Old rows that did not change stay while typing. A key in a table of 2,000 rows, inline: median 628 to 49 ms, worst 1,057 to 802.
- All checks passed on the final code (milestone 19). One arrow click inline did nothing once in 53 tries; not explained.

### 24. Step 5: opening by itself

- `onStartupFinished` is needed: without an activation event the first comparison opens before the extension runs.
  Rules in `AutomaticComparisons`: only the active tab, only `replace` placements; one switched to raw, or open when
  the extension starts, stays raw until its tab closes.
- Measured: `openWith` with `preserveFocus` leaves the focus in a list that had it, but nowhere (the body) when the
  stock diff had it. Without it, a click in the Source Control list would move the keyboard into the document.
- No API tells which it was. `diffEditor.switchSide` with `{ dryRun: true }` answers only when a diff has the focus;
  right in all four cases tried. VS Code moves the focus once both texts are in the diff, so the swap waits for that.
- A diff that was just opened stands at the top, so its scroll position is not taken over: the first change shows.
- Measured: the stock diff shows 45 ms, its colors two frames; the rendered changes are there 508 ms after the
  request (median of nine, worst 656). Between them the pane is empty while the page loads.
- Tried with GitLens 19.7.0 in an isolated window: its command to compare with a branch, and with the previous
  revision, open rendered with its own title; the keyboard is in the comparison; the eye button gives the raw one.
- Loading the extension takes 20 ms, now once in every window. A45 records the decision; documents are written.

### 25. The review of step 5: no way to lose text; fixed

- Focus in another diff counted as focus in this one; a `git difftool` comparison is left alone (it waits for its
  tab); stored originals of open tabs stay; the eye pressed during a swap does nothing more; a diff read raw while the
  setting was off, or of a file rendered in another group, stays raw. Going back was tried and does not get stuck.
- A timeout of the section `automatic` in the full run was the check's: after `git reset` the list still offered the
  staged version for a moment, which had no changes left. The check waits for the list now.
- `code --wait --diff` cannot be told from other comparisons: in the README as a limitation, not tried.
