# Session 2026-12-30: keeping the preview of untouched blocks

Status: open · Updated: 2026-12-30

## State now

- Working on: branch `numbered-list-preview`. A numbered list, a footnote or a contents list no
  longer makes every key project the preview of the whole document again.
- Next step: merge the pull request and install; the installed version loses text typed after a
  code fence on the last line.
- Waiting on a decision: nothing
- Uncommitted: see git
- Installed: 0.1.263, without this change

## Direction

- 2026-12-30 → PROGRESS, milestone 21: the preview an edit keeps must equal a whole projection of the same syntax
  tree, exactly. Differences found on the way are fixed, not tolerated.

## Checkpoints

### 1. Cause, fix and what else it uncovered

- Learned: a list's numbers depend only on its own top-level block. Contents and footnotes need
  their positions, numbers and targets read again, not a new projection.
- Learned: the path that keeps untouched blocks had faults that documents with numbered lists were
  shielded from: a fence indented by spaces lost its further rows when the row above was deleted; a
  row that left or entered a table kept its old preview; an empty code block in a quote vanished.
- Learned: an opening fence on the last line made every later edit throw. Fixed by itself.
- Learned: the parser sometimes keeps a tree unlike a fresh parse, when part of the indentation
  before the first indented code row is deleted. It is not the preview's doing and stays as it was.
- Checks: 1.2 million random edits against a whole projection of the same tree, no difference. Each
  part of the fix removed in turn makes `src/test/markdownPreviewUpdates.test.ts` fail.

### 2. Measured and checked in a real window

- Results are in PROGRESS, milestone 21: about 32 ms a key with a numbered list instead of 58.
- Checks: all host checks named there; the preview-only run ends on the warning of Q10 as before.
