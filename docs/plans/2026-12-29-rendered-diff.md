# Rendered comparisons for Markdown that look and work like the stock diff

Status: complete. Owner approval: A39, A40, A41, A42.

## Outcome and acceptance

- A comparison of two versions of a Markdown file opens as a rendered diff in the same tab
  position, with the stock diff's colors, layout, icons and shortcuts. The eye button switches
  between rendered and raw.
- Table changes show cell by cell. Rows and columns are matched before cells are compared.
- Arrows bring over a whole change or only the selected characters, rows or cells. Each is one
  edit through the existing checked path and one Undo step.
- Nothing that changed is hidden: a change that touches hidden syntax shows the source on both
  sides, and a row where only the padding changed is tinted with no cell marked.
- Documented in the README and the design spec as each step lands.

## Decisions and open questions

- A05 and A06 (stock geometry), A11 (page security) and A35 to A37 (branches) apply unchanged.
- No open question blocks the work.
- Not in this plan: staging single blocks and the Git buttons of the stock diff, the view of many
  files at once, three-way merges, and two comparisons of one file in one editor group (the second
  reuses the first's tab).

## Affected surfaces

- Host: the per-document session moves out of `resolveCustomTextEditor` so that both editors share
  one edit path. New `src/host/comparisonSession.ts` and `src/host/diffComputer.ts`, and a second
  custom editor that opens on the changed file. Its view type is `Markdown Diff Editor`, because VS
  Code shows it in the breadcrumbs.
- Pure logic: new `src/shared/diffModel.ts` (blocks and reverts) and `src/shared/tableDiff.ts`.
- Webview: new `src/editor/diff/`, a mount point in `src/webview/liveEditor.ts`, and selection and
  clipboard state kept per editor instead of per page.
- Settings: `markdownLiveRenderTables.diff.openAutomatically`, on by default, in step 5.
- Package: `media/liveDiff.css`, and `@vscode/diff` in a worker bundle of the host.

## Test cases

- Unit tests first: two editors on one page, the change model, which tabs may be swapped, table
  matching, and reverts with LF and CRLF. A new frozen fixture pair.
- New host check `edh-diff-check.mjs`: the same pair in the stock and the rendered diff in one
  window; change blocks, line positions and colors compared; then reverts, Undo, Save, reload and
  the switch to raw. Screenshots opened in light, dark and high contrast.
- Measure the swap time and any flash of the stock diff with the real page.

## Steps

Each step is a branch and a pull request, merged and installed when its checks pass.

1. Side by side, for prose: the eye button on a stock Markdown diff, tab replacement, both
   editors, line and character colors, alignment, scrolling, next and previous, back to raw,
   restore after a window reload. Tables show only changed rows. Done (4d499c9).
2. Tables: row, column and cell matching, cell colors, filler rows, equal row heights. Done
   (milestone 16).
3. Bringing changes over: arrows for blocks, selected characters, table rows and selected cells.
   Try the approval flow of the Claude Code extension: accept, reject, edit then save. Done
   (milestone 17).
4. The inline view and collapsed unchanged regions, with the automatic switch to inline when the
   window is narrow. Done (milestone 19).
5. Automatic opening through the new setting. Done (milestone 20).

Only `file`, `vscode-remote`, `untitled`, `git` and `gitlens` documents have their tab replaced.
Any other comparison keeps its tab, and the eye button opens the rendered diff beside it. Going
back to raw must not start another swap.

## Risks

- Two editors on one page could read each other's selection or cut. Unit tests cover each map.
- Filler and equal row heights could disturb the 0.5 px match with stock. Ordinary live editors
  must not change; the existing geometry checks show it.
- `@vscode/diff` calls itself experimental. It is pinned, wrapped in one file, and every result is
  checked by applying it to the original; if that fails, the whole file is shown as changed.

## Evidence so far

- 2026-12-29, VS Code 1.150, throwaway extension: replacing the stock diff tab works for preview
  and pinned tabs with title, Undo, Redo, Save and the unsaved mark intact.
- 2026-12-29: the engine was correct on four small cases and took 13 ms for 8,000 lines.
