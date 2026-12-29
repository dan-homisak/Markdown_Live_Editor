# Session 2026-12-29: rendered diff

Status: open · Updated: 2026-12-29

## State now

- Working on: step 1 of [the rendered diff plan](../plans/2026-12-29-rendered-diff.md), side by
  side for prose, on branch `live-diff-side-by-side`
- Next step: the host side. `resolveCustomTextEditor` takes a view type and an optional comparison
  instead of being split up; a comparison session loads the original and posts diffs. Then the
  page: two shells in `src/editor/diff/`, then `scripts/edh-diff-check.mjs`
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
