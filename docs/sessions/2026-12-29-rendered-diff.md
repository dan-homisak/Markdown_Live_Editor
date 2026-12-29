# Session 2026-12-29: rendered diff

Status: open · Updated: 2026-12-29

## State now

- Working on: step 1 of [the rendered diff plan](../plans/2026-12-29-rendered-diff.md), side by
  side for prose, on branch `live-diff-side-by-side`
- Next step: fix the review findings of checkpoint 8, each with a test; run the checks again; then
  push, pull request, merge, install, and step 2
- Waiting on a decision: nothing
- Uncommitted: nothing after the commit that adds this journal
- Installed: nothing from this branch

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

### 4. Host side and revealed source done; design of the page

- Done: 5e5a10c (`openSession` serves both editors, `src/host/comparisonSession.ts`, eye button both
  ways, next and previous commands with Alt+F5), `src/editor/markdown/sourceReveal.ts`.
- The host puts `window.__MLRT_COMPARISON__` (a `ComparisonState` with the original text) in the
  page, then posts `comparison` messages; `comparisonCommand` carries next and previous. A diff
  counts only when `modifiedText` is the fingerprint of the page's current text; until then the
  blocks are mapped through the edits.
- Design (agent): the page mounts `.mlrt-diff` with the original pane, a sash, the modified pane and
  a 30 px overview (15 px per side). `initializeEditor` gets the modified pane instead of `#app`.
  The original is a second `EditorView` from `createLiveEditorExtensions`, read-only, with its own
  code highlighter that never asks the host.
- Design (agent): one state field per editor holds the blocks and provides line, character, gutter
  and filler decorations and `revealedSource`. Fillers are block widgets whose heights are measured
  so that the pairs from `alignedLines` meet. Table rows get a class on the rendered row.
- Stock title bar order: previous 10, next 11, whitespace toggle 20. Both arrows need changes to
  exist to be enabled.

### 5. The page works; alignment is being redone

- Done: 7c24b6e. Page in `src/editor/diff/`, `media/liveDiff.css`, fixture pair
  `comparison-original.md` and `comparison-modified.md`, `scripts/edh-diff-check.mjs` with a driver
  extension that runs VS Code API calls. Rows, colors, text edges and next/previous stops match the
  stock diff on the first screen; reload and wheel sections pass.
- The view type is `Markdown Diff Editor`: VS Code 1.150 shows the raw identifier in the
  breadcrumbs for an editor whose selector does not match, and one that matches would be listed in
  "Reopen Editor With...".
- Stock facts: text starts 14 px after the numbers, 35 px for arrows between the sides, the gutter
  tint shows only when a theme sets `diffEditorGutter.*` (the CSS fallback is invalid), and the
  divider is `surface.border` in the modern interface (class `modern-ui`).
- Finding: equal `scrollTop` with fillers from absolute heights does not settle. CodeMirror estimates
  lines it has not drawn, and every filler changes those estimates. New design: fillers from local
  height differences of lines measured on both sides, an estimate from the text elsewhere, and the
  scroll position of one side derived from the top line of the other.
- Closing a tab with unsaved changes asks to save unless the group also holds the plain editor of the
  modified file or the document is open in another group (`doHandleCloseConfirmation`).

### 6. Step 1 works in the real window

- Done: a4f06b9. All eight sections of `scripts/edh-diff-check.mjs` pass in the default theme (about
  15 s), and `--only=swap` passes in light and high contrast. Screenshots opened in all three.
- Unsaved changes: the way into the rendered diff goes through the plain file and "reopen with", which
  replaces a tab without asking. The way back to raw leaves the rendered tab open in the background,
  because VS Code would ask to save.
- Left of step 1: fixture contract in `src/test/fixtures.test.ts` and the fixtures README, a case in
  `scripts/check-markdown-host-lifecycle.mjs`, `npm test`, `npm run test:agent`,
  `node scripts/record-markdown-bundle-impact.mjs`, the regression host checks one after another,
  README, DESIGN_SPEC, ARCHITECTURE, TESTING, DECISIONS and PROGRESS, `invariant-reviewer`.
- Known limits to document: links open only from the modified side; the original offers no
  wiki-link status.

### 7. Tests and documents of step 1

- Done: cb3f457 and 58efebe. `npm test` 102 of 102 with both bundle checks; the lifecycle check has
  a comparison section. `scripts/edh-diff-check.mjs` has eleven sections, all passing.
- Two defects found by the new sections and fixed: find, asked for again from the original's find
  box, opened on the other side; a document that an extension only provides the text of was
  editable, though the stock editor shows it read-only. The second also applies to the ordinary
  live editor.
- A test helper with a default parameter replaces an explicit `undefined` by the default. A case that
  meant "unknown file system" tested a writable one until the old rule was run against it.
- VS Code keeps a closed document in memory for minutes, so deleting the original's file does not
  make it unreadable until the window reloads.
- Code and quote lines paint their fill on a layer of their own below the selection and clear the
  line's background with `!important`. Anything that colors such a line has to paint there.
- Bundle sizes since the record before the dependency: webview +46,924 bytes, host +97,033 bytes.

### 8. Older checks, measurement, review

- All ten older host checks exit 0; `scripts/edh-diff-check.mjs` 12 of 12, now with a repository
  whose comparisons Source Control opens, working tree and index. Milestone 15 is in PROGRESS.
- 18,338 lines, 416 changes: shown in 2.8 s; typing 248 ms a key, 254 ms in the ordinary live editor
  alone. Cause: `classifyMarkdownLists` compares every node with every table on each edit. Older than
  this work and proposed as a task of its own.
- Row and column matching for step 2 is written and tested outside the tree (`tableMatch.ts`: align
  columns by name and content, then rows by the columns both sides have).
- Review findings on step 1, none of them a wrong write to a file. To fix, with a test each:
  1. `focusTableCellAfterRender` and two more lookups in `src/webview/liveEditor.ts` search the whole
     page, so Undo of a cell edit can focus the original's cell.
  2. The task and link commands act on the modified side while the original has the focus; so may
     Undo through `beforeinput`.
  3. Next and previous leave the focus in a table cell; the caret guard of
     `src/shared/tableSourceProtection.ts` asks the whole page which element has the focus.
  4. A change inside a folded callout shows no color.
  5. A change of only a table's delimiter row shows no color.
  6. Asking for another original that cannot be read keeps the old one under the new title.
  7. The original is matched by document object, so it goes stale once VS Code releases it.
  8. `OriginalEditor.setOptions` destroys the highlighting engine, so the original loses code colors.
  9. The diff blocks the extension host for up to `diffEditor.maxComputationTime` after each pause.
  10. `comparisonField.ts` scans all inner changes of a block for each of its lines.
  11. The overview and the gaps are recomputed for all changes on each scroll.
  Also: composition is not respected by `align`, `showWaiting` and `goTo`; `reapply` keeps stale
  measurements; the README says what is stored is for an open comparison, but entries stay; the time
  limit in `src/test/diffComputer.test.ts` can fail on a slow computer.

### 9. Failing cases for the review findings are written; fixes follow

- Sections `focus:`, `hidden:` and `settings:` in `scripts/edh-diff-check.mjs`, and two comparison
  cases in `scripts/check-markdown-host-lifecycle.mjs`. Seen to fail on findings 1, 4, 8 and 7; 2, 3,
  5 and 6 come after those in the same sections.
- Chosen fixes: 1 `view.dom.querySelector` and `focusedElementIn(view)`; 2 announce and return when
  the original has the focus, also in `beforeinput`; 3 `goTo` blurs the cell, dispatches, focuses the
  modified side, and `run` starts from the focused cell's line, while `isTableCellFocused` asks its
  own editor only; 4 a callout with a change in its fold opens unless the user folded it; 5 the header
  row takes the line color when a block covers the row of dashes; 6 clear the original when
  `compareWith` cannot read it, and keep the last text when only a refresh fails; 7 match by address
  and read again on `onDidCloseTextDocument`; 8 engine kept across `setState`; 9 measure two very
  different large texts first, then a cap of about a second with a delay that grows with the last
  run, or a worker; 10 an index that advances through `inner`; 11 filler sums once per pass, cached
  estimates, overview painted only when segments, fillers or height changed.
- Also: `showWaiting` waits for the end of a composition; `reapply` clears measured heights; entries
  of closed comparisons are dropped when the extension starts, and the README says so; the time limit
  in `src/test/diffComputer.test.ts` becomes one that a slow computer passes.

